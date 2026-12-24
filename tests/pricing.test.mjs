import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addCostToBucket, computeGenerationCost, pickPrice } from '../sidecars/dashboard/cost.mjs';
import { SLOT_MS, buildQuotaForecasts } from '../sidecars/dashboard/forecast.mjs';
import {
  BUILTIN_PRICING,
  GOOGLE_PRICING_URL,
  PRICING_SOURCE_URL,
  PriceBook,
  extractGooglePricing,
  extractOpenRouterPricing,
  extractOpenRouterTiers,
  extractPricing,
  extractPricingTiers,
  fetchPriceTable,
  normalizeModelId,
} from '../sidecars/dashboard/pricing.mjs';
import { sanitizePeerSnapshot } from '../sidecars/dashboard/snapshot-sanitizer.mjs';
import { mergeDeviceSnapshots } from '../sidecars/dashboard/sync.mjs';

const openRouterV1 = {
  data: [
    {
      id: 'anthropic/claude-opus-4.5',
      pricing: {
        prompt: '0.000005',
        completion: '0.000025',
        input_cache_read: '0.0000005',
        input_cache_write: '0.00000625',
      },
    },
    { id: 'anthropic/claude-opus-4.5:batch', pricing: { prompt: '0.0000025', completion: '0.0000125' } },
    {
      id: 'anthropic/claude-haiku-5.5',
      pricing: {
        prompt: '0.0000001',
        completion: '0.0000005',
        input_cache_read: '0.00000001',
        input_cache_write: '0.000000125',
        overrides: [
          {
            min_prompt_tokens: 128000,
            prompt: '0.0000005',
            completion: '0.0000025',
            input_cache_read: '0.00000005',
            input_cache_write: '0.000000625',
          },
        ],
      },
    },
    {
      id: 'google/gemini-3.8-flash',
      pricing: { prompt: '0.000000825', completion: '0.000004125', input_cache_read: '0.0000000825' },
    },
    { id: 'openai/gpt-4o', pricing: { prompt: '0.000001', completion: '0.000002' } },
  ],
};

const openRouterV2 = {
  data: [
    ...openRouterV1.data.filter((m) => m.id !== 'anthropic/claude-opus-4.5'),
    {
      id: 'anthropic/claude-opus-4.5',
      pricing: {
        prompt: '0.000010',
        completion: '0.000050',
        input_cache_read: '0.000001',
        input_cache_write: '0.0000125',
      },
    },
  ],
};

test('extractOpenRouterPricing and extractOpenRouterTiers parse per-token prices, fallback missing cache, and skip :batch', () => {
  const m = extractOpenRouterPricing(openRouterV1);
  assert.deepEqual(m['claude-opus-4-5'], [5, 0.5, 6.25, 25]);
  // Missing cacheWrite falls back to input price instead of 0.
  assert.deepEqual(m['gemini-3-8-flash'], [0.825, 0.0825, 0.825, 4.125]);
  assert.equal(m['gpt-4o'], undefined);

  const tiers = extractOpenRouterTiers(openRouterV1);
  assert.deepEqual(tiers['claude-haiku-5-5'], [{ min: 128000, price: [0.5, 0.05, 0.625, 2.5] }]);
});

test('extractPricing and extractPricingTiers parse LiteLLM fallback including *_above_*k_tokens', () => {
  const sample = {
    'claude-opus-4-5-20251101': {
      litellm_provider: 'anthropic',
      input_cost_per_token: 5e-6,
      output_cost_per_token: 25e-6,
      cache_read_input_token_cost: 5e-7,
      cache_creation_input_token_cost: 6.25e-6,
    },
    'gemini/gemini-2.5-pro': {
      litellm_provider: 'gemini',
      input_cost_per_token: 1.25e-6,
      output_cost_per_token: 1e-5,
      input_cost_per_token_above_200k_tokens: 2.5e-6,
      output_cost_per_token_above_200k_tokens: 1.5e-5,
    },
  };
  const m = extractPricing(sample);
  assert.deepEqual(m['claude-opus-4-5-20251101'], [5, 0.5, 6.25, 25]);
  assert.deepEqual(m['gemini-2-5-pro'], [1.25, 1.25, 1.25, 10]);

  const tiers = extractPricingTiers(sample);
  assert.equal(tiers['gemini-2-5-pro'].length, 1);
  assert.equal(tiers['gemini-2-5-pro'][0].min, 200001);
  assert.deepEqual(tiers['gemini-2-5-pro'][0].price, [2.5, 2.5, 2.5, 15]);
});

test('computeGenerationCost applies cliff pricing to arbitrary thresholds on the whole request', () => {
  const price = {
    base: [1, 0.1, 1.25, 5],
    tiers: [{ min: 272000, price: [2, 0.2, 2.5, 10] }],
  };
  assert.deepEqual(pickPrice(price, 271999), [1, 0.1, 1.25, 5]);
  assert.deepEqual(pickPrice(price, 272000), [2, 0.2, 2.5, 10]);

  // 200k input + 72k cacheRead = 272k prompt -> entire request repriced at tier.
  const cost = computeGenerationCost(price, {
    inputTokens: 200_000,
    cacheReadTokens: 72_000,
    cacheWriteTokens: 0,
    outputTokens: 10_000,
  });
  const expected = (200_000 * 2 + 72_000 * 0.2 + 10_000 * 10) / 1e6;
  assert.ok(Math.abs(cost - expected) < 1e-9);
  assert.equal(computeGenerationCost(null, { inputTokens: 1000 }), null);

  const bucket = { costUsd: 0, costTokens: 0 };
  addCostToBucket(bucket, { totalTokens: 282_000 }, cost);
  addCostToBucket(bucket, { totalTokens: 5000 }, null);
  assert.ok(Math.abs(bucket.costUsd - expected) < 1e-9);
  assert.equal(bucket.costTokens, 282_000);
});

test('PriceBook preserves historical prices across vendor price changes and persists snapshots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pricing-'));
  const file = path.join(tmpDir, 'pricing-history.json');
  try {
    let clock = 1_700_000_000_000;
    let payload = openRouterV1;
    const book = new PriceBook({
      file,
      now: () => clock,
      fetchImpl: async () => ({ ok: true, json: async () => payload }),
    });

    await book.refresh();
    assert.equal(book.meta().snapshotCount, 1);
    assert.equal(normalizeModelId('gemini-3.8-flash-n-high'), 'gemini-3-8-flash');
    assert.ok(book.priceFor('gemini-3.8-flash-n-high', clock));

    const genBefore = {
      modelId: 'claude-opus-4.5',
      timestampMs: clock - 10_000,
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    };
    assert.equal(book.costFor(genBefore), 5);

    // Vendor doubles Opus 4.5 price a week later.
    clock += 7 * 24 * 60 * 60 * 1000;
    payload = openRouterV2;
    await book.refresh();
    assert.equal(book.meta().snapshotCount, 2);

    // Reload from disk to verify persistence.
    const reloaded = new PriceBook({ file, now: () => clock, enabled: false });
    // Old generation keeps old price ($5); new generation gets new price ($10).
    assert.equal(reloaded.costFor(genBefore), 5);
    assert.equal(reloaded.costFor({ ...genBefore, timestampMs: clock + 1000 }), 10);

    // Haiku 5.5 128k cliff threshold works directly without fixed 100k/200k buckets.
    const haikuShort = reloaded.costFor({
      modelId: 'claude-haiku-5.5',
      timestampMs: clock,
      inputTokens: 100_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    });
    const haikuLong = reloaded.costFor({
      modelId: 'claude-haiku-5.5',
      timestampMs: clock,
      inputTokens: 100_000,
      cacheReadTokens: 28_000,
      cacheWriteTokens: 0,
      outputTokens: 0,
    });
    assert.ok(Math.abs(haikuShort - 0.01) < 1e-9);
    assert.ok(Math.abs(haikuLong - (100_000 * 0.5 + 28_000 * 0.05) / 1e6) < 1e-9);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sanitizer, mergeDeviceSnapshots, and buildQuotaForecasts carry costUsd/costTokens and tolerate legacy peers', () => {
  const now = Date.now();
  const minKey = String(Math.floor((now - 60_000) / 60_000));
  const upgraded = sanitizePeerSnapshot({
    schemaVersion: 1,
    deviceId: 'dev-new',
    deviceName: 'NewDev',
    updatedAt: now,
    local: {
      collectedAt: now,
      totals: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500, generations: 1, costUsd: 0.25, costTokens: 1500 },
      byModel: {
        'claude-opus-4.5': {
          displayName: 'Claude Opus 4.5',
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
          generations: 1,
          costUsd: 0.25,
          costTokens: 1500,
        },
      },
      byMinute: {
        [minKey]: {
          claude_gpt: { totalTokens: 1500, nonCacheTokens: 1500, inputTokens: 1000, cacheReadTokens: 0, generations: 1, costUsd: 0.25, costTokens: 1500 },
        },
      },
    },
  });
  // Legacy peer has no costUsd / costTokens fields.
  const legacy = sanitizePeerSnapshot({
    schemaVersion: 1,
    deviceId: 'dev-old',
    deviceName: 'OldDev',
    updatedAt: now,
    local: {
      collectedAt: now,
      totals: { inputTokens: 2000, outputTokens: 1000, totalTokens: 3000, generations: 2 },
      byModel: {
        'claude-opus-4.5': {
          displayName: 'Claude Opus 4.5',
          inputTokens: 2000,
          outputTokens: 1000,
          totalTokens: 3000,
          generations: 2,
        },
      },
    },
  });

  assert.equal(upgraded?.local?.totals?.costUsd, 0.25);
  assert.equal(upgraded?.local?.totals?.costTokens, 1500);
  assert.equal(legacy?.local?.totals?.costUsd, undefined);

  const merged = mergeDeviceSnapshots([upgraded, legacy], 'dev-new', now);
  assert.ok(Math.abs(merged.totals.costUsd - 0.25) < 1e-9);
  assert.equal(merged.totals.costTokens, 1500);
  assert.equal(merged.totals.totalTokens, 4500);

  const { quota } = buildQuotaForecasts({
    quota: {
      connected: true,
      groups: [
        {
          id: 'claude_gpt',
          family: 'claude_gpt',
          title: 'Claude / GPT',
          windows: [{ kind: '5h', remainingFraction: 0.9, resetTime: new Date(now + 4 * 3600_000).toISOString() }],
        },
      ],
    },
    merged,
    calibration: {},
    nowMs: now,
  });
  const fc = quota.groups[0].windows[0].forecast;
  assert.ok(Math.abs(fc.currUsedCostUsd - 0.25) < 1e-9);
  assert.equal(fc.currCostTokens, 1500);
});

const sampleGoogleMd = `
# Gemini Developer API pricing

## Gemini 4 Neon  {% id="gemini-4-neon" %}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD
  ---
  * Input price
  * Not available
  * $3.00
  ---
  * Output price (including thinking tokens)
  * Not available
  * $15.00
  ---
  * Context caching price
  * Not available
  * $0.15
  Implicit caching only.
  {% /table %}
  {% /tab %}
{% /tabs %}

## Gemini 3.8 Flash  {% id="gemini-3.8-flash" %}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD
  ---
  * Input price
  * Free of charge
  * $0.75 through December 31, 2026.
  $1.50 starting January 1, 2027.
  ---
  * Output price (including thinking tokens)
  * Free of charge
  * $3.75 through December 31, 2026.
  $7.50 starting January 1, 2027.
  ---
  * Context caching price
  * Free of charge
  * $0.075 through December 31, 2026.
  $0.15 starting January 1, 2027.
  $0.50 / 1,000,000 tokens per hour (storage price) through December 31, 2026.
  {% /table %}
  {% /tab %}
{% /tabs %}

## Gemini 3.1 Pro Preview  {% id="gemini-3.1-pro-preview" %}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD
  ---
  * Input price
  * Not available
  * $2.00, prompts <= 200k tokens
  $4.00, prompts > 200k tokens
  ---
  * Output price (including thinking tokens)
  * Not available
  * $12.00, prompts <= 200k tokens
  $18.00, prompts > 200k
  ---
  * Context caching price
  * Not available
  * $0.20, prompts <= 200k tokens
  $0.40, prompts > 200k
  $4.50 / 1,000,000 tokens per hour (storage price)
  {% /table %}
  {% /tab %}
{% /tabs %}
`;

test('extractGooglePricing parses Standard tables, date-bounded promo rates, and >200k tiers', () => {
  const in2026 = extractGooglePricing(sampleGoogleMd, Date.parse('2026-12-12T10:00:00Z'));
  assert.deepEqual(in2026.models['gemini-4-neon'], [3, 0.15, 3, 15]);
  assert.deepEqual(in2026.models['gemini-3-8-flash'], [0.75, 0.075, 0.75, 3.75]);
  assert.deepEqual(in2026.models['gemini-3-1-pro-preview'], [2, 0.2, 2, 12]);
  assert.deepEqual(in2026.tiers['gemini-3-1-pro-preview'], [{ min: 200001, price: [4, 0.4, 4, 18] }]);

  const in2027 = extractGooglePricing(sampleGoogleMd, Date.parse('2027-01-02T00:00:00Z'));
  assert.deepEqual(in2027.models['gemini-3-8-flash'], [1.5, 0.15, 1.5, 7.5]);
});

test('fetchPriceTable merges Google official Gemini prices over LiteLLM and aligns Gemini/Claude model ids', async () => {
  const liteLlmMock = {
    'gemini/gemini-3.8-flash': {
      litellm_provider: 'gemini',
      input_cost_per_token: 8.25e-7,
      cache_read_input_token_cost: 8.25e-8,
      output_cost_per_token: 4.125e-6,
    },
    'claude-opus-5-5': {
      litellm_provider: 'anthropic',
      input_cost_per_token: 4e-6,
      cache_read_input_token_cost: 2e-7,
      cache_creation_input_token_cost: 5e-6,
      output_cost_per_token: 2e-5,
    },
    'claude-sonnet-4-5': {
      litellm_provider: 'anthropic',
      input_cost_per_token: 3e-6,
      cache_read_input_token_cost: 3e-7,
      cache_creation_input_token_cost: 3.75e-6,
      output_cost_per_token: 1.5e-5,
    },
  };
  const fetchImpl = async (url) => {
    if (url === GOOGLE_PRICING_URL) return { ok: true, text: async () => sampleGoogleMd };
    if (url === PRICING_SOURCE_URL) return { ok: true, json: async () => liteLlmMock };
    return { ok: false, status: 404 };
  };

  const table = await fetchPriceTable(fetchImpl, Date.parse('2026-12-12T10:00:00Z'));
  // Google official rate ($0.75) overrides LiteLLM ($0.825).
  assert.deepEqual(table.models['gemini-3-8-flash'], [0.75, 0.075, 0.75, 3.75]);
  assert.deepEqual(table.models['gemini-4-neon'], [3, 0.15, 3, 15]);
  assert.deepEqual(table.models['claude-opus-5-5'], [4, 0.2, 5, 20]);

  assert.equal(normalizeModelId('gemini-4-hydrogen-tiered-high'), 'gemini-4-hydrogen');
  assert.equal(normalizeModelId('gemini-4-neon-s-low'), 'gemini-4-neon');
  assert.equal(normalizeModelId('claude-4-5-sonnet-thinking-high'), 'claude-sonnet-4-5');

  // Offline PriceBook falls back to BUILTIN_PRICING for known Gemini 4 / Claude models, null for unknown.
  const offline = new PriceBook({ enabled: false });
  assert.deepEqual(offline.priceFor('gemini-4-hydrogen-tiered-high', 0)?.base, BUILTIN_PRICING['gemini-4-hydrogen']);
  assert.deepEqual(offline.priceFor('gemini-4-neon-medium', 0)?.base, BUILTIN_PRICING['gemini-4-neon']);
  assert.deepEqual(offline.priceFor('gemini-4-neon-s-low', 0)?.base, BUILTIN_PRICING['gemini-4-neon']);
  assert.deepEqual(offline.priceFor('claude-4-5-sonnet', 0)?.base, BUILTIN_PRICING['claude-sonnet-4-5']);
  assert.equal(offline.priceFor('totally-unknown-model', 0), null);
});

test('extractPricingTiers skips batch keys and keeps tiers aligned with selected first-party entry', () => {
  const sample = {
    'vertex/gemini-2.5-pro': {
      litellm_provider: 'vertex_ai',
      input_cost_per_token: 9e-6,
      output_cost_per_token: 9e-5,
      input_cost_per_token_above_200k_tokens: 18e-6,
      output_cost_per_token_above_200k_tokens: 18e-5,
    },
    'gemini/gemini-2.5-pro': {
      litellm_provider: 'gemini',
      input_cost_per_token: 1.25e-6,
      output_cost_per_token: 1e-5,
      input_cost_per_token_above_200k_tokens: 2.5e-6,
      output_cost_per_token_above_200k_tokens: 1.5e-5,
    },
    'gemini/gemini-2.5-pro-batch': {
      litellm_provider: 'gemini',
      input_cost_per_token: 0.625e-6,
      output_cost_per_token: 5e-6,
      input_cost_per_token_above_200k_tokens: 1.25e-6,
      output_cost_per_token_above_200k_tokens: 7.5e-6,
    },
    'gemini-2.5-pro': {
      litellm_provider: 'gemini',
      input_cost_per_token: 5e-6,
      output_cost_per_token: 20e-6,
      input_cost_per_token_above_200k_tokens: 10e-6,
      output_cost_per_token_above_200k_tokens: 40e-6,
    },
  };
  const models = extractPricing(sample);
  const tiers = extractPricingTiers(sample);
  // First first-party entry wins for both models and tiers; later duplicate and vertex/batch are ignored.
  assert.deepEqual(models['gemini-2-5-pro'], [1.25, 1.25, 1.25, 10]);
  assert.deepEqual(tiers['gemini-2-5-pro'], [{ min: 200001, price: [2.5, 2.5, 2.5, 15] }]);
  assert.equal(tiers['gemini-2-5-pro-batch'], undefined);
});

test('extractGooglePricing respects dates on prompts > 200k tiers', () => {
  const md = `
## Gemini 4 Promo  {% id="gemini-4-promo" %}
{% tabs %}
  {% tab title="Standard" %}
  {% table %}
  * Feature
  * Free Tier
  * Paid Tier, per 1M tokens in USD
  ---
  * Input price
  * Not available
  * $2.00, prompts <= 200k tokens through December 31, 2026.
  $3.00, prompts <= 200k tokens starting January 1, 2027.
  $4.00, prompts > 200k tokens through December 31, 2026.
  $6.00, prompts > 200k tokens starting January 1, 2027.
  ---
  * Output price (including thinking tokens)
  * Not available
  * $10.00, prompts <= 200k tokens
  $15.00, prompts > 200k tokens through December 31, 2026.
  $22.50, prompts > 200k tokens starting January 1, 2027.
  ---
  * Context caching price
  * Not available
  * $0.20, prompts <= 200k tokens
  $0.40, prompts > 200k tokens through December 31, 2026.
  $0.60, prompts > 200k tokens starting January 1, 2027.
  {% /table %}
  {% /tab %}
{% /tabs %}
`;
  const in2026 = extractGooglePricing(md, Date.parse('2026-12-24T00:00:00Z'));
  assert.deepEqual(in2026.models['gemini-4-promo'], [2, 0.2, 2, 10]);
  assert.deepEqual(in2026.tiers['gemini-4-promo'], [{ min: 200001, price: [4, 0.4, 4, 15] }]);

  const in2027 = extractGooglePricing(md, Date.parse('2027-01-02T00:00:00Z'));
  assert.deepEqual(in2027.models['gemini-4-promo'], [3, 0.2, 3, 10]);
  assert.deepEqual(in2027.tiers['gemini-4-promo'], [{ min: 200001, price: [6, 0.6, 6, 22.5] }]);
});

test('PriceBook.reloadIfChanged picks up updates written by another process', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pricing-reload-'));
  const file = path.join(tmpDir, 'pricing-history.json');
  try {
    const t1 = 1_700_000_000_000;
    const writer = new PriceBook({
      file,
      now: () => t1,
      fetchImpl: async () => ({ ok: true, json: async () => openRouterV1 }),
    });
    const reader = new PriceBook({ file, now: () => t1, enabled: false });
    assert.equal(reader.meta().snapshotCount, 0);

    await writer.refresh();
    assert.equal(reader.reloadIfChanged(), true);
    assert.equal(reader.meta().snapshotCount, 1);
    assert.equal(
      reader.costFor({ modelId: 'claude-opus-4.5', timestampMs: t1, inputTokens: 1_000_000, outputTokens: 0 }),
      5
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('mergeDeviceSnapshots preserves costUsd/costTokens on bySlot-only snapshots', () => {
  const now = Date.now();
  const slotKey = String(Math.floor((now - 60_000) / SLOT_MS));
  const peer = sanitizePeerSnapshot({
    schemaVersion: 1,
    deviceId: 'dev-slot-only',
    deviceName: 'SlotPeer',
    updatedAt: now,
    local: {
      collectedAt: now,
      totals: { inputTokens: 100_000, outputTokens: 50_000, totalTokens: 150_000, generations: 2, costUsd: 1.75, costTokens: 150_000 },
      byModel: {
        'claude-opus-4.5': {
          displayName: 'Claude Opus 4.5',
          inputTokens: 100_000,
          outputTokens: 50_000,
          totalTokens: 150_000,
          generations: 2,
          costUsd: 1.75,
          costTokens: 150_000,
        },
      },
      bySlot: {
        [slotKey]: {
          claude_gpt: {
            totalTokens: 150_000,
            nonCacheTokens: 150_000,
            inputTokens: 100_000,
            cacheReadTokens: 0,
            generations: 2,
            costUsd: 1.75,
            costTokens: 150_000,
          },
        },
      },
    },
  });

  const merged = mergeDeviceSnapshots([peer], 'other-dev', now);
  assert.ok(Math.abs(merged.devices[0].periods['5h'].costUsd - 1.75) < 1e-6);
  assert.equal(merged.devices[0].periods['5h'].costTokens, 150_000);
  assert.ok(Math.abs(merged.devices[0].periods['7d'].costUsd - 1.75) < 1e-6);
  assert.equal(merged.devices[0].periods['7d'].costTokens, 150_000);
});

test('app.js fallback MODEL_PRICING and REASONING_SUFFIX_RE match expected rules', () => {
  const src = fs.readFileSync(path.resolve('sidecars/dashboard/app.js'), 'utf8');
  const tableMatch = /const MODEL_PRICING = \[([\s\S]*?)\n  \];/.exec(src);
  assert.ok(tableMatch, 'MODEL_PRICING table found');
  const table = new Function(`return [${tableMatch[1]}];`)();
  const pick = (id, displayName = '') => {
    const key = `${id} ${displayName}`.toLowerCase();
    for (const [re, price] of table) if (re.test(key)) return price;
    return null;
  };
  assert.deepEqual(pick('claude-sonnet-4-5'), [3, 0.3, 3.75, 15]);
  assert.deepEqual(pick('claude-sonnet-4.5', 'Claude Sonnet 4.5'), [3, 0.3, 3.75, 15]);
  assert.deepEqual(pick('claude-4-5-sonnet'), [3, 0.3, 3.75, 15]);
  assert.deepEqual(pick('claude-sonnet-5', 'Claude Sonnet 5'), [2, 0.2, 2.5, 10]);
  assert.deepEqual(pick('claude-sonnet-5-20260601'), [2, 0.2, 2.5, 10]);
  assert.deepEqual(pick('claude-sonnet-5-5', 'Claude Sonnet 5.5'), [2, 0.1, 2.5, 10]);
  assert.deepEqual(pick('claude-sonnet-3.5'), [3, 0.3, 3.75, 15]);

  const reMatch = /const REASONING_SUFFIX_RE = (\/.*\/);/.exec(src);
  assert.ok(reMatch, 'REASONING_SUFFIX_RE found');
  const suffixRe = new Function(`return ${reMatch[1]};`)();
  assert.equal('gemini-4-neon-s-low'.replace(suffixRe, ''), 'gemini-4-neon');
  assert.equal('gemini-4-hydrogen-tiered-high'.replace(suffixRe, ''), 'gemini-4-hydrogen');
  assert.equal('gemini-3-8-flash-n-high'.replace(suffixRe, ''), 'gemini-3-8-flash');

  // Ensure deviceBucketCost does not double-count recorded costUsd on mixed devices.
  const devCostMatch = /(function deviceBucketCost\([\s\S]*?\n  \})/.exec(src);
  assert.ok(devCostMatch, 'deviceBucketCost found');
  const deviceBucketCost = new Function(
    'estimateCost',
    `${devCostMatch[1]}; return deviceBucketCost;`
  )((models) => ({ usd: models.reduce((s, m) => s + Number(m.expectedUsd || 0), 0), unpriced: 0, unpricedNames: [] }));
  const dev = {
    models: {
      a: { expectedUsd: 10 },
      b: { expectedUsd: 1 },
    },
  };
  const partialBucket = { totalTokens: 2000, costTokens: 1000, costUsd: 10 };
  assert.equal(deviceBucketCost(dev, partialBucket, 'all'), 11);
  assert.equal(deviceBucketCost(dev, { totalTokens: 2000, costTokens: 2000, costUsd: 11 }, 'all'), 11);
});
