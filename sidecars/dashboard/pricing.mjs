import fs from 'node:fs';
import path from 'node:path';
import { computeGenerationCost } from './cost.mjs';

// Primary sources:
// 1. Google Gemini API official pricing markdown (authoritative for gemini-* models).
// 2. LiteLLM model price list (first-party anthropic / gemini / gpt-oss prices & tiers).
// 3. OpenRouter public model list (fallback when LiteLLM is unreachable or missing a model).
export const GOOGLE_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing.md.txt';
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';
export const PRICING_SOURCE_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETRY_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const MAX_SNAPSHOTS = 40;
const HISTORY_VERSION = 1;
// "claude-opus-4-5" may resolve to a dated release "claude-opus-4-5-20251101", never to "claude-opus-4-5-5".
const VARIANT_SUFFIX_RE = /^-(\d{6,8}|latest|preview[a-z0-9-]*)$/;
const REASONING_SUFFIX_RE = /-(n-|s-|tiered-)?(extra-high|very-high|xhigh|minimal|low|medium|med|high|min|max|thinking|tiered)$/;
// Reorder version-first Claude ids like "claude-4-5-sonnet" -> "claude-sonnet-4-5" to match LiteLLM.
const CLAUDE_REORDER_RE = /^claude-(\d+(?:-\d+)?)-(opus|sonnet|haiku|fable|mythos)(.*)$/;

// Built-in reference prices (USD per 1M tokens: [input, cacheRead, cacheWrite, output]).
// Used only as fallback when online sources have not been fetched or do not list a model.
export const BUILTIN_PRICING = {
  'gemini-4-carbon': [4, 0.2, 4, 20],
  'gemini-4-argon': [4, 0.2, 4, 20],
  'gemini-4-neon': [3, 0.15, 3, 15],
  'gemini-4-hydrogen': [1.5, 0.075, 1.5, 7.5],
  'gemini-3-8-flash': [0.75, 0.075, 0.75, 3.75],
  'gemini-3-7-flash': [0.75, 0.075, 0.75, 3.75],
  'gemini-3-6-flash': [0.75, 0.075, 0.75, 3.75],
  'gemini-3-5-flash': [1.5, 0.15, 1.5, 9],
  'gemini-3-5-flash-lite': [0.3, 0.03, 0.3, 2.5],
  'gemini-3-1-pro-preview': [2, 0.2, 2, 12],
  'gemini-3-1-flash-lite': [0.25, 0.025, 0.25, 1.5],
  'gemini-3-pro': [2, 0.2, 2, 12],
  'gemini-3-flash': [0.5, 0.05, 0.5, 3],
  'gemini-2-5-pro': [1.25, 0.125, 1.25, 10],
  'gemini-2-5-flash': [0.3, 0.03, 0.3, 2.5],
  'gemini-2-5-flash-lite': [0.1, 0.01, 0.1, 0.4],
  'claude-opus-5-5': [4, 0.2, 5, 20],
  'claude-opus-5': [5, 0.5, 6.25, 25],
  'claude-opus-4-8': [5, 0.5, 6.25, 25],
  'claude-opus-4-7': [5, 0.5, 6.25, 25],
  'claude-opus-4-6': [5, 0.5, 6.25, 25],
  'claude-opus-4-5': [5, 0.5, 6.25, 25],
  'claude-sonnet-5-5': [2, 0.1, 2.5, 10],
  'claude-sonnet-5': [2, 0.2, 2.5, 10],
  'claude-sonnet-4-6': [3, 0.3, 3.75, 15],
  'claude-sonnet-4-5': [3, 0.3, 3.75, 15],
  'claude-haiku-5-5': [0.1, 0.01, 0.125, 0.5],
  'claude-haiku-4-5': [1, 0.1, 1.25, 5],
  'claude-fable-5-2': [8, 0.2, 10, 40],
  'claude-fable-5-1': [10, 0.25, 12.5, 50],
  'claude-fable-5': [10, 1, 12.5, 50],
  'claude-mythos-5-2': [8, 0.2, 10, 40],
  'claude-mythos-5-1': [10, 0.25, 12.5, 50],
  'claude-mythos-5': [10, 1, 12.5, 50],
  'gpt-oss-120b': [0.1, 0.1, 0.1, 0.5],
};

// Direct aliases from collector ids to canonical LiteLLM / Google model keys.
const MODEL_ALIASES = {
  'gemini-3-pro': ['gemini-3-pro-preview', 'gemini-3-1-pro-preview'],
  'gemini-3-flash': ['gemini-3-flash-preview'],
};

function normalizeKey(raw) {
  let id = String(raw || '')
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const reordered = CLAUDE_REORDER_RE.exec(id);
  if (reordered) id = `claude-${reordered[2]}-${reordered[1]}${reordered[3]}`;
  return id;
}

/** Collector model ids carry reasoning-tier suffixes that vendors do not price separately. */
export function normalizeModelId(raw) {
  let id = normalizeKey(raw);
  for (let i = 0; i < 3; i += 1) id = id.replace(REASONING_SUFFIX_RE, '');
  return id;
}

const toM = (x) => (Number(x) > 0 ? Number((Number(x) * 1e6).toPrecision(6)) : 0);
const relevantId = (id) => /^(claude|gemini|gpt-oss)/.test(id);

// --------------------------------------------------------------------------------------
// Source parsers. Prices are USD per 1M tokens as [input, cacheRead, cacheWrite, output].
// A missing cache price falls back to the full input price (never silently free).
// --------------------------------------------------------------------------------------

/** OpenRouter /models: pricing strings are USD per token. Skips :batch/:free style variants. */
export function extractOpenRouterPricing(raw) {
  const models = {};
  for (const m of Array.isArray(raw?.data) ? raw.data : []) {
    const rawId = String(m?.id || '');
    if (rawId.includes(':')) continue;
    if (!/^(anthropic|google)\//.test(rawId) && !/^openai\/gpt-oss/.test(rawId)) continue;
    const p = m.pricing || {};
    const inp = toM(p.prompt);
    const out = toM(p.completion);
    if (!(inp > 0) || !(out > 0)) continue;
    models[normalizeKey(rawId)] = [inp, toM(p.input_cache_read) || inp, toM(p.input_cache_write) || inp, out];
  }
  return models;
}

/** OpenRouter long-context overrides ({min_prompt_tokens,...}); cliff pricing on the whole request. */
export function extractOpenRouterTiers(raw) {
  const tiers = {};
  for (const m of Array.isArray(raw?.data) ? raw.data : []) {
    const rawId = String(m?.id || '');
    if (rawId.includes(':')) continue;
    const list = m?.pricing?.overrides;
    if (!Array.isArray(list) || !list.length) continue;
    const base = extractOpenRouterPricing({ data: [m] })[normalizeKey(rawId)];
    if (!base) continue;
    const out = list
      .filter((o) => Number(o?.min_prompt_tokens) > 0 && Number(o?.prompt) > 0)
      .map((o) => {
        const prompt = toM(o.prompt);
        // Unspecified fields keep their base ratio to the prompt price.
        const scaled = (field, idx) => toM(o[field]) || Number((base[idx] * (prompt / base[0])).toPrecision(6));
        return {
          min: Number(o.min_prompt_tokens),
          price: [prompt, scaled('input_cache_read', 1), scaled('input_cache_write', 2), toM(o.completion) || Number((base[3] * (prompt / base[0])).toPrecision(6))],
        };
      })
      .sort((a, b) => a.min - b.min);
    if (out.length) tiers[normalizeKey(rawId)] = out;
  }
  return tiers;
}

/**
 * Shared LiteLLM extractor so models[id] and tiers[id] always come from the same provider entry.
 * Skips batch variants and prefers first-party (anthropic / gemini) rows over third-party resellers.
 */
function extractLiteLlmCatalog(raw) {
  const models = {};
  const tiers = {};
  const isFirstParty = Object.create(null);
  if (!raw || typeof raw !== 'object') return { models, tiers };
  for (const [key, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object') continue;
    if (/batch/i.test(key)) continue;
    const id = normalizeKey(key);
    if (!relevantId(id)) continue;
    const inp = toM(v.input_cost_per_token);
    const out = toM(v.output_cost_per_token);
    if (!(inp > 0) || !(out > 0)) continue;
    const firstParty = v.litellm_provider === 'anthropic' || v.litellm_provider === 'gemini';
    if (models[id] && !(firstParty && !isFirstParty[id])) continue;

    const base = [inp, toM(v.cache_read_input_token_cost) || inp, toM(v.cache_creation_input_token_cost) || inp, out];
    models[id] = base;
    if (firstParty) isFirstParty[id] = true;

    const thresholds = new Set();
    for (const field of Object.keys(v)) {
      const m = /_above_(\d+)k_tokens$/.exec(field);
      if (m) thresholds.add(Number(m[1]));
    }
    const list = [];
    for (const k of [...thresholds].sort((a, b) => a - b)) {
      const f = (name) => toM(v[`${name}_above_${k}k_tokens`]);
      const tInp = f('input_cost_per_token') || base[0];
      const ratio = tInp / base[0];
      list.push({
        min: k * 1000 + 1,
        price: [
          tInp,
          f('cache_read_input_token_cost') || Number((base[1] * ratio).toPrecision(6)),
          f('cache_creation_input_token_cost') || Number((base[2] * ratio).toPrecision(6)),
          f('output_cost_per_token') || Number((base[3] * ratio).toPrecision(6)),
        ],
      });
    }
    if (list.length) tiers[id] = list;
    else delete tiers[id];
  }
  return { models, tiers };
}

/** LiteLLM price list (first-party anthropic / gemini / gpt-oss). */
export function extractPricing(raw) {
  return extractLiteLlmCatalog(raw).models;
}

/** LiteLLM `*_above_<N>k_tokens` fields: prompts above N*1000 tokens are billed at the higher rate. */
export function extractPricingTiers(raw) {
  return extractLiteLlmCatalog(raw).tiers;
}

const GOOGLE_SKIP_RE = /(tts|image|live|transcribe|embedding|robotics|decision|nano-banana|native-audio)/i;

function parseGoogleDateMs(text, endOfDay = false) {
  const ms = Date.parse(`${text.trim()} UTC`);
  if (!Number.isFinite(ms)) return null;
  return endOfDay ? ms + 24 * 60 * 60 * 1000 - 1 : ms;
}

/**
 * Parse a Google Paid-Tier pricing cell into `{ base, tiersByK }`.
 * Handles date-bounded introductory rates ("through December 31, 2026" / "starting January 1, 2027")
 * and prompt-length tiers ("prompts <= 200k tokens" / "prompts > 200k tokens").
 */
function parseGooglePriceCell(cellText, nowMs) {
  const lines = String(cellText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && /\$\d/.test(l) && !/storage price|per hour/i.test(l));

  const createSlot = () => ({ base: null, datedMatch: null, datedFallback: null });
  const record = (slot, val, dateInfo) => {
    if (dateInfo.kind === 'none') {
      if (slot.base === null) slot.base = val;
      return;
    }
    if (slot.datedFallback === null) slot.datedFallback = val;
    if (dateInfo.kind === 'through') {
      if (dateInfo.ms !== null && nowMs <= dateInfo.ms && slot.datedMatch === null) slot.datedMatch = val;
    } else if (dateInfo.ms !== null && nowMs >= dateInfo.ms) {
      slot.datedMatch = val;
    }
  };
  const resolve = (slot) =>
    (slot.base !== null ? slot.base : slot.datedMatch !== null ? slot.datedMatch : slot.datedFallback) || 0;

  const baseSlot = createSlot();
  const tierSlots = new Map();

  for (const line of lines) {
    // Skip audio-only or video-only secondary rates when a text/default rate exists.
    if (/^\$[\d.]+\s*\((?:audio|video)\)/i.test(line)) continue;
    const dollar = /\$(\d+(?:\.\d+)?)/.exec(line);
    if (!dollar) continue;
    const val = Number(dollar[1]);
    if (!(val > 0)) continue;

    const throughMatch = /through\s+([A-Za-z]+\s+\d{1,2},\s*\d{4})/i.exec(line);
    const startingMatch = /starting\s+([A-Za-z]+\s+\d{1,2},\s*\d{4})/i.exec(line);
    const dateInfo = throughMatch
      ? { kind: 'through', ms: parseGoogleDateMs(throughMatch[1], true) }
      : startingMatch
        ? { kind: 'starting', ms: parseGoogleDateMs(startingMatch[1], false) }
        : { kind: 'none', ms: null };

    const gtMatch = /prompts?\s*>\s*(\d+)k/i.exec(line);
    if (gtMatch) {
      const k = Number(gtMatch[1]);
      if (!tierSlots.has(k)) tierSlots.set(k, createSlot());
      record(tierSlots.get(k), val, dateInfo);
      continue;
    }
    record(baseSlot, val, dateInfo);
  }

  const tiersByK = new Map();
  for (const [k, slot] of tierSlots.entries()) {
    const resolved = resolve(slot);
    if (resolved > 0) tiersByK.set(k, resolved);
  }
  return { base: resolve(baseSlot), tiersByK };
}

/**
 * Extract official Gemini pricing from https://ai.google.dev/gemini-api/docs/pricing.md.txt.
 * Returns `{ models, tiers }` in the same schema as OpenRouter / LiteLLM extractors.
 */
export function extractGooglePricing(markdown, nowMs = Date.now()) {
  const models = {};
  const tiers = {};
  if (typeof markdown !== 'string' || !markdown.trim()) return { models, tiers };

  const sections = markdown.split(/\r?\n(?=## )/);
  for (const sec of sections) {
    const head = /^## [^\n]+?\{%\s*id="([^"]+)"\s*%\}/.exec(sec);
    if (!head) continue;
    const rawId = head[1].trim();
    if (!/^gemini-/i.test(rawId) || GOOGLE_SKIP_RE.test(rawId)) continue;
    const id = normalizeKey(rawId);
    if (!id) continue;

    const stdTab = /\{%\s*tab\s+title="Standard"\s*%\}([\s\S]*?)\{%\s*\/tab\s*%\}/i.exec(sec);
    const scope = stdTab ? stdTab[1] : sec;
    const tbl = /\{%\s*table\s*%\}([\s\S]*?)\{%\s*\/table\s*%\}/i.exec(scope);
    if (!tbl) continue;

    let inpParsed = null;
    let outParsed = null;
    let cacheParsed = null;

    const rows = tbl[1].split(/\r?\n\s*---\s*\r?\n/);
    for (const row of rows) {
      const cells = row
        .trim()
        .split(/\r?\n(?=\s*\*\s)/)
        .map((c) => c.replace(/^\s*\*\s*/, '').trim());
      if (cells.length < 2) continue;
      const feature = cells[0].toLowerCase();
      const paidCell = cells[cells.length - 1];
      if (/^input price/.test(feature)) inpParsed = parseGooglePriceCell(paidCell, nowMs);
      else if (/^output price/.test(feature)) outParsed = parseGooglePriceCell(paidCell, nowMs);
      else if (/^context caching/.test(feature)) cacheParsed = parseGooglePriceCell(paidCell, nowMs);
    }

    const inp = inpParsed?.base || 0;
    const out = outParsed?.base || 0;
    if (!(inp > 0) || !(out > 0)) continue;
    const cr = cacheParsed?.base || inp;
    const cw = inp;
    models[id] = [inp, cr, cw, out];

    const thresholds = new Set([
      ...(inpParsed?.tiersByK?.keys() || []),
      ...(outParsed?.tiersByK?.keys() || []),
      ...(cacheParsed?.tiersByK?.keys() || []),
    ]);
    if (thresholds.size) {
      const list = [];
      for (const k of [...thresholds].sort((a, b) => a - b)) {
        const tInp = inpParsed?.tiersByK?.get(k) || inp;
        const ratio = tInp / inp;
        const tCr = cacheParsed?.tiersByK?.get(k) || Number((cr * ratio).toPrecision(6));
        const tCw = Number((cw * ratio).toPrecision(6));
        const tOut = outParsed?.tiersByK?.get(k) || Number((out * ratio).toPrecision(6));
        list.push({ min: k * 1000 + 1, price: [tInp, tCr, tCw, tOut] });
      }
      tiers[id] = list;
    }
  }
  return { models, tiers };
}

async function fetchAs(fetchImpl, url, kind) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (typeof res[kind] !== 'function') throw new Error(`response has no ${kind}()`);
  return res[kind]();
}

function applyOpenRouterCatalog(body, mergedModels, mergedTiers, sources) {
  const models = extractOpenRouterPricing(body);
  if (!Object.keys(models).length) return false;
  Object.assign(mergedModels, models);
  Object.assign(mergedTiers, extractOpenRouterTiers(body));
  sources.push(OPENROUTER_URL);
  return true;
}

/**
 * Fetch a fresh merged price table:
 * - Google official pricing markdown (authoritative for gemini-* models)
 * - LiteLLM JSON (authoritative for claude-* / gpt-oss and older gemini-* models)
 * - OpenRouter JSON (fallback when LiteLLM is unavailable or empty)
 */
export async function fetchPriceTable(fetchImpl = fetch, nowMs = Date.now()) {
  const errors = [];
  const sources = [];
  const mergedModels = {};
  const mergedTiers = {};

  // 1. Base catalog: LiteLLM first (aligns Gemini & Claude model ids), OpenRouter as fallback.
  let hasCatalog = false;
  try {
    const body = await fetchAs(fetchImpl, PRICING_SOURCE_URL, 'json');
    // Support mock fetchImpl returning OpenRouter shape `{ data: [...] }` in tests.
    if (Array.isArray(body?.data)) {
      hasCatalog = applyOpenRouterCatalog(body, mergedModels, mergedTiers, sources);
    } else {
      const catalog = extractLiteLlmCatalog(body);
      if (Object.keys(catalog.models).length) {
        Object.assign(mergedModels, catalog.models);
        Object.assign(mergedTiers, catalog.tiers);
        sources.push(PRICING_SOURCE_URL);
        hasCatalog = true;
      } else {
        errors.push('empty LiteLLM price list');
      }
    }
  } catch (err) {
    errors.push(`LiteLLM: ${err?.message || err}`);
  }

  if (!hasCatalog) {
    try {
      const body = await fetchAs(fetchImpl, OPENROUTER_URL, 'json');
      hasCatalog = applyOpenRouterCatalog(body, mergedModels, mergedTiers, sources);
      if (!hasCatalog) errors.push('empty OpenRouter price list');
    } catch (err) {
      errors.push(`OpenRouter: ${err?.message || err}`);
    }
  }

  // 2. Google official Gemini pricing page overrides gemini-* entries with latest Global Standard rates.
  try {
    const md = await fetchAs(fetchImpl, GOOGLE_PRICING_URL, 'text');
    const google = extractGooglePricing(md, nowMs);
    if (Object.keys(google.models).length) {
      for (const [k, v] of Object.entries(google.models)) {
        mergedModels[k] = v;
        if (google.tiers[k]) mergedTiers[k] = google.tiers[k];
        else delete mergedTiers[k];
      }
      sources.unshift(GOOGLE_PRICING_URL);
    }
  } catch (err) {
    errors.push(`Google: ${err?.message || err}`);
  }

  if (!Object.keys(mergedModels).length) {
    throw new Error(errors.join('; ') || 'price fetch failed');
  }
  return { source: sources.join(' + '), models: mergedModels, tiers: mergedTiers };
}

// --------------------------------------------------------------------------------------
// PriceBook: dated price snapshots so historical generations keep the price in force when
// they happened. A new snapshot is appended only when the vendor table actually changed;
// the first snapshot starts at 0 so pre-existing history is priced once it is known.
// --------------------------------------------------------------------------------------

export class PriceBook {
  constructor({
    file = '',
    fetchImpl = (...args) => fetch(...args),
    ttlMs = DEFAULT_TTL_MS,
    retryMs = DEFAULT_RETRY_MS,
    enabled = true,
    now = () => Date.now(),
  } = {}) {
    this.file = file;
    this.fetchImpl = fetchImpl;
    this.ttlMs = ttlMs;
    this.retryMs = retryMs;
    this.enabled = enabled;
    this.now = now;
    this.state = { version: HISTORY_VERSION, fetchedAt: 0, lastAttemptAt: 0, source: '', lastError: '', snapshots: [] };
    this.memo = new Map();
    this.inFlight = null;
    this.fileMtimeMs = 0;
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const stat = fs.statSync(this.file);
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && parsed.version === HISTORY_VERSION && Array.isArray(parsed.snapshots)) {
        this.state = { ...this.state, ...parsed };
        this.memo.clear();
        this.fileMtimeMs = stat.mtimeMs;
      }
    } catch {
      // missing or corrupt: start empty, the next refresh rebuilds it
    }
  }

  /** Reload from disk if another process (hook/CLI) updated the history file. */
  reloadIfChanged() {
    if (!this.file) return false;
    try {
      const stat = fs.statSync(this.file);
      if (stat.mtimeMs !== this.fileMtimeMs) {
        this.load();
        return true;
      }
    } catch {
      // file missing or unreadable
    }
    return false;
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state));
      fs.renameSync(tmp, this.file);
      this.fileMtimeMs = fs.statSync(this.file).mtimeMs;
    } catch {
      // read-only data dir: keep the in-memory state for this process
    }
  }

  meta() {
    const last = this.state.snapshots[this.state.snapshots.length - 1];
    return {
      enabled: this.enabled,
      source: this.state.source || '',
      fetchedAt: this.state.fetchedAt || 0,
      lastAttemptAt: this.state.lastAttemptAt || 0,
      error: this.state.lastError || '',
      snapshotCount: this.state.snapshots.length,
      modelCount: last ? Object.keys(last.models).length : 0,
    };
  }

  /** Refresh when the table is older than the TTL and the last failed attempt is not too recent. */
  async ensureFresh() {
    if (!this.enabled) return;
    const t = this.now();
    if (this.state.fetchedAt && t - this.state.fetchedAt < this.ttlMs) return;
    if (this.state.lastError && this.state.lastAttemptAt && t - this.state.lastAttemptAt < this.retryMs) return;
    await this.refresh().catch(() => {});
  }

  refresh() {
    if (!this.inFlight) {
      this.inFlight = this.doRefresh().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  async doRefresh() {
    const t = this.now();
    this.load(); // another process (hook/CLI) may have refreshed meanwhile
    this.state.lastAttemptAt = t;
    try {
      const fresh = await fetchPriceTable(this.fetchImpl, t);
      const prev = this.state.snapshots[this.state.snapshots.length - 1];
      // Models a vendor stops listing keep their last known price; listed models are authoritative.
      const models = { ...(prev?.models || {}), ...fresh.models };
      const tiers = {};
      for (const [k, v] of Object.entries(prev?.tiers || {})) if (!(k in fresh.models)) tiers[k] = v;
      Object.assign(tiers, fresh.tiers);
      const changed = !prev || JSON.stringify(prev.models) !== JSON.stringify(models) || JSON.stringify(prev.tiers) !== JSON.stringify(tiers);
      if (changed) {
        this.state.snapshots.push({ from: prev ? t : 0, models, tiers });
        if (this.state.snapshots.length > MAX_SNAPSHOTS) this.state.snapshots.splice(0, this.state.snapshots.length - MAX_SNAPSHOTS);
        this.state.snapshots[0].from = 0;
        this.memo.clear();
      }
      this.state.fetchedAt = t;
      this.state.source = fresh.source;
      this.state.lastError = '';
      this.save();
      return { changed, ...this.meta() };
    } catch (err) {
      this.state.lastError = err?.message || String(err);
      this.save();
      throw err;
    }
  }

  snapshotIndexAt(tsMs) {
    const snaps = this.state.snapshots;
    let idx = -1;
    for (let i = 0; i < snaps.length; i += 1) {
      if (snaps[i].from <= tsMs || i === 0) idx = i;
      else break;
    }
    return idx;
  }

  /** Resolve a normalized model id against a models map (exact, alias, or variant suffix). */
  resolveKey(models, id) {
    if (!models || !id) return null;
    if (Object.hasOwn(models, id)) return id;
    for (const alias of MODEL_ALIASES[id] || []) {
      if (Object.hasOwn(models, alias)) return alias;
    }
    return (
      Object.keys(models)
        .filter((k) => k.startsWith(`${id}-`) && VARIANT_SUFFIX_RE.test(k.slice(id.length)))
        .sort((a, b) => a.length - b.length)[0] || null
    );
  }

  /** Price in force at `tsMs` for a collector model id, or null when unknown. */
  priceFor(modelId, tsMs) {
    const id = normalizeModelId(modelId);
    if (!id) return null;
    const idx = this.snapshotIndexAt(Number(tsMs) || 0);
    const memoKey = `${idx}|${id}`;
    if (this.memo.has(memoKey)) return this.memo.get(memoKey);

    let price = null;
    if (idx >= 0) {
      const snap = this.state.snapshots[idx];
      const key = this.resolveKey(snap.models, id);
      if (key) {
        price = { base: snap.models[key], tiers: Object.hasOwn(snap.tiers, key) ? snap.tiers[key] : [] };
      }
    }
    if (!price) {
      const builtinKey = this.resolveKey(BUILTIN_PRICING, id);
      if (builtinKey) {
        price = { base: BUILTIN_PRICING[builtinKey], tiers: [] };
      }
    }
    this.memo.set(memoKey, price);
    return price;
  }

  /** USD cost of one generation using the price in force when it happened (null = unpriced). */
  costFor(gen) {
    return computeGenerationCost(this.priceFor(gen.modelId, gen.timestampMs), gen);
  }
}
