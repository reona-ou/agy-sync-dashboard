import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  LocalUsageCollector,
  parseContextBreakdown,
  parseGenContextSnapshot,
  parseGenMetadataBlob,
  parseStepMetadata,
  resolveModelMeta,
  scaleContextBreakdown,
  toLocalDateKey,
} from '../sidecars/dashboard/collector.mjs';
import { MINUTE_MS } from '../sidecars/dashboard/forecast.mjs';

function encodeVarint(num) {
  let v = BigInt(num);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeFieldVarint(fieldNo, value) {
  return Buffer.concat([encodeVarint((fieldNo << 3) | 0), encodeVarint(value)]);
}

function encodeFieldBytes(fieldNo, buf) {
  return Buffer.concat([encodeVarint((fieldNo << 3) | 2), encodeVarint(buf.length), buf]);
}

function encodeFieldString(fieldNo, str) {
  return encodeFieldBytes(fieldNo, Buffer.from(str, 'utf8'));
}

function makeTimestampBlob(ms) {
  const sec = Math.floor(ms / 1000);
  const nanos = (ms % 1000) * 1_000_000;
  return Buffer.concat([encodeFieldVarint(1, sec), encodeFieldVarint(2, nanos)]);
}

function makeDurationBlob(ms) {
  const sec = Math.floor(ms / 1000);
  const nanos = (ms % 1000) * 1_000_000;
  return Buffer.concat([encodeFieldVarint(1, sec), encodeFieldVarint(2, nanos)]);
}

function makeGenBlob({
  stepIndices = [0],
  modelEnum = 1001,
  modelId = 'gemini-4-hydrogen',
  displayName = 'Gemini 4 Flash',
  inputTokens = 1000,
  outputTokens = 300,
  cacheWriteTokens = 0,
  cacheReadTokens = 4000,
  thinkingTokens = 50,
  responseTokens = 250,
  messageId = 'bot-1',
  responseId = 'resp-1',
  ttftMs = 250,
  streamingMs = 1250,
  estimatedTokensUsed = 0,
  maxContextTokens = 0,
  contextBreakdownBuf = null,
  omitUsage = false,
}) {
  const usage = Buffer.concat([
    encodeFieldVarint(2, inputTokens),
    encodeFieldVarint(3, outputTokens),
    ...(cacheWriteTokens ? [encodeFieldVarint(4, cacheWriteTokens)] : []),
    encodeFieldVarint(5, cacheReadTokens),
    encodeFieldVarint(6, 1),
    encodeFieldString(7, messageId),
    encodeFieldVarint(9, thinkingTokens),
    encodeFieldVarint(10, responseTokens),
    encodeFieldString(11, responseId),
  ]);

  const ctxParts = [];
  if (estimatedTokensUsed > 0) ctxParts.push(encodeFieldVarint(1, estimatedTokensUsed));
  if (contextBreakdownBuf?.length) ctxParts.push(encodeFieldBytes(3, contextBreakdownBuf));
  if (maxContextTokens > 0) ctxParts.push(encodeFieldVarint(4, maxContextTokens));
  const chatStart = ctxParts.length ? encodeFieldBytes(10, Buffer.concat(ctxParts)) : null;

  const g1 = Buffer.concat([
    encodeFieldVarint(3, modelEnum),
    ...(omitUsage ? [] : [encodeFieldBytes(4, usage)]),
    ...(chatStart ? [encodeFieldBytes(9, chatStart)] : []),
    encodeFieldBytes(11, makeDurationBlob(ttftMs)),
    encodeFieldBytes(12, makeDurationBlob(streamingMs)),
    encodeFieldString(19, modelId),
    encodeFieldString(21, displayName),
  ]);

  const packedSteps = Buffer.concat(stepIndices.map((idx) => encodeVarint(idx)));
  return Buffer.concat([encodeFieldBytes(1, g1), encodeFieldBytes(2, packedSteps)]);
}

function createConvDb(dbPath, title, entries) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER);
  `);

  const insStep = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
  const insGen = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)');

  entries.forEach((entry, i) => {
    const stepMeta = Buffer.concat([
      encodeFieldBytes(1, makeTimestampBlob(entry.timestampMs)),
      encodeFieldBytes(6, makeTimestampBlob(entry.timestampMs + 100)),
      encodeFieldBytes(7, makeTimestampBlob(entry.timestampMs + 1100)),
    ]);
    insStep.run(i, 15, stepMeta);
    const blob = makeGenBlob({ ...entry, stepIndices: [i] });
    insGen.run(i, blob, blob.length);
  });
  db.close();
}

test('parseGenMetadataBlob and parseStepMetadata decode protobuf usage accurately', () => {
  const ts = Date.UTC(2026, 10, 18, 8, 30, 0);
  const stepBlob = Buffer.concat([
    encodeFieldBytes(1, makeTimestampBlob(ts)),
    encodeFieldBytes(7, makeTimestampBlob(ts + 2500)),
  ]);
  const parsedStep = parseStepMetadata(stepBlob);
  assert.equal(parsedStep.createdAtMs, ts);
  assert.equal(parsedStep.completedAtMs, ts + 2500);

  const blob = makeGenBlob({
    inputTokens: 500,
    outputTokens: 395,
    cacheReadTokens: 2000,
    thinkingTokens: 47,
    responseTokens: 348,
    responseId: 'resp-abc',
  });
  const parsed = parseGenMetadataBlob(blob);
  assert.ok(parsed);
  assert.equal(parsed.inputTokens, 500);
  assert.equal(parsed.outputTokens, 395);
  assert.equal(parsed.cacheReadTokens, 2000);
  // Must not double-count thinkingTokens when outputTokens (field 3) is already present.
  assert.equal(parsed.totalTokens, 500 + 2000 + 395);
  assert.equal(parsed.modelId, 'gemini-4-hydrogen');
  assert.equal(parsed.responseId, 'resp-abc');
});

test('LocalUsageCollector scans SQLite DBs and deduplicates shared responseId across conversations', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-coll-'));
  try {
    const convDir = path.join(tmpRoot, 'conversations');
    const summariesDb = path.join(tmpRoot, 'conversation_summaries.db');
    await fs.mkdir(convDir, { recursive: true });

    // Anchor inside a minute + 10s so ts1, ts1+1100, ts1+5000, and ts1+6100 stay in the same minute/day.
    const ts1 = Math.floor((Date.now() - 120_000) / MINUTE_MS) * MINUTE_MS + 10_000;
    const ts2 = ts1 + 60_000;

    const sumDb = new DatabaseSync(summariesDb);
    sumDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        step_count INTEGER,
        last_modified_time TEXT
      );
    `);
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)')
      .run('conv-a', 'Main Session', 2, new Date(ts1).toISOString());
    sumDb
      .prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)')
      .run('conv-b', 'Subagent Duplicate Check', 1, new Date(ts2).toISOString());
    sumDb.close();

    createConvDb(path.join(convDir, 'conv-a.db'), 'Main Session', [
      {
        timestampMs: ts1,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Flash',
        inputTokens: 1000,
        outputTokens: 400,
        cacheReadTokens: 4000,
        responseId: 'shared-resp-1',
        messageId: 'bot-a1',
        ttftMs: 200,
        streamingMs: 2200,
      },
      {
        timestampMs: ts1 + 5000,
        modelId: 'claude-sonnet-4-6',
        displayName: 'Claude Sonnet 4.6',
        inputTokens: 500,
        outputTokens: 200,
        cacheReadTokens: 1500,
        responseId: 'unique-resp-2',
        messageId: 'bot-a2',
      },
    ]);

    // Same responseId appearing in a second DB must be deduplicated cleanly.
    createConvDb(path.join(convDir, 'conv-b.db'), 'Dup Check', [
      {
        timestampMs: ts2,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Flash',
        inputTokens: 1000,
        outputTokens: 400,
        cacheReadTokens: 4000,
        responseId: 'shared-resp-1',
        messageId: 'bot-a1',
      },
    ]);

    const collector = new LocalUsageCollector({ conversationsDir: convDir, summariesDb });
    const snap = await collector.collect();

    assert.equal(snap.totals.generations, 2);
    assert.equal(snap.totals.inputTokens, 1500);
    assert.equal(snap.totals.cacheReadTokens, 5500);
    assert.equal(snap.totals.outputTokens, 600);
    assert.equal(snap.totals.totalTokens, 7600);
    assert.equal(Object.keys(snap.byModel).length, 2);

    const todayKey = toLocalDateKey(ts1);
    assert.equal(snap.byDate[todayKey].totalTokens, 7600);
    assert.equal(snap.byDateModel[todayKey]['gemini-4-hydrogen'].totalTokens, 5400);
    assert.equal(snap.byDateModel[todayKey]['claude-sonnet-4-6'].totalTokens, 2200);

    // Verify per-model 15-minute slot aggregation (bySlotModel) and 1-minute family timeline (byMinute)
    assert.ok(snap.bySlotModel);
    assert.ok(snap.byMinute);
    assert.equal(
      snap.byMinute[String(Math.floor(ts1 / MINUTE_MS))]?.['gemini']?.totalTokens,
      5400
    );
    assert.equal(
      snap.byMinute[String(Math.floor((ts1 + 5000) / MINUTE_MS))]?.['claude_gpt']?.totalTokens,
      2200
    );
    const slotModelTotals = {};
    for (const modelMap of Object.values(snap.bySlotModel)) {
      for (const [mId, bucket] of Object.entries(modelMap)) {
        slotModelTotals[mId] = (slotModelTotals[mId] || 0) + bucket.totalTokens;
      }
    }
    assert.equal(slotModelTotals['gemini-4-hydrogen'], 5400);
    assert.equal(slotModelTotals['claude-sonnet-4-6'], 2200);

    // Second pass hits incremental file cache cleanly.
    const snap2 = await collector.collect();
    assert.equal(snap2.totals.totalTokens, 7600);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('parseGenContextSnapshot and LocalUsageCollector extract current context usage and maxContextTokens', async () => {
  const estOnlyBlob = makeGenBlob({
    omitUsage: true,
    estimatedTokensUsed: 96163,
    maxContextTokens: 512000,
    modelId: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen (High)',
  });
  assert.equal(parseGenMetadataBlob(estOnlyBlob), null);
  const estSnap = parseGenContextSnapshot(estOnlyBlob);
  assert.ok(estSnap);
  assert.equal(estSnap.estimatedTokensUsed, 96163);
  assert.equal(estSnap.maxContextTokens, 512000);
  assert.equal(estSnap.promptTokens, 0);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-ctx-'));
  try {
    const convDir = path.join(tmpRoot, 'conversations');
    const summariesDb = path.join(tmpRoot, 'conversation_summaries.db');
    await fs.mkdir(convDir, { recursive: true });

    const ts = Date.now() - 10_000;
    createConvDb(path.join(convDir, 'conv-usage.db'), 'Usage Session', [
      {
        timestampMs: ts,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (High)',
        inputTokens: 5000,
        cacheReadTokens: 150000,
        cacheWriteTokens: 0,
        outputTokens: 1400,
        thinkingTokens: 400,
        responseTokens: 1000,
        estimatedTokensUsed: 148000,
        maxContextTokens: 512000,
        responseId: 'resp-u1',
      },
    ]);

    createConvDb(path.join(convDir, 'conv-est.db'), 'Estimate Session', [
      {
        timestampMs: ts + 1000,
        modelId: 'gemini-3.8-flash-n',
        displayName: 'Gemini 3.8 Flash (High)',
        omitUsage: true,
        estimatedTokensUsed: 64200,
        maxContextTokens: 256000,
      },
    ]);

    const collector = new LocalUsageCollector({ conversationsDir: convDir, summariesDb });
    const snap = await collector.collect();

    const uCtx = await collector.getConversationContext('conv-usage');
    assert.ok(uCtx?.contextInfo);
    assert.equal(uCtx.contextInfo.source, 'usage');
    assert.equal(uCtx.contextInfo.promptTokens, 155000);
    assert.equal(uCtx.contextInfo.responseTokens, 1000);
    assert.equal(uCtx.contextInfo.usedTokens, 156000);
    assert.equal(uCtx.contextInfo.maxContextTokens, 512000);
    assert.equal(uCtx.contextInfo.estimatedTokensUsed, 148000);
    assert.ok(uCtx.contextInfo.latestGeneration);
    assert.equal(uCtx.contextInfo.latestGeneration.totalTokens, 156400);
    assert.ok(uCtx.contextInfo.latestGeneration.tps > 0);

    assert.equal(snap.recentConversations.length, 1);
    assert.equal(snap.recentConversations[0].contextUsedTokens, 156000);
    assert.equal(snap.recentConversations[0].maxContextTokens, 512000);
    assert.equal(snap.recentConversations[0].displayName, 'Gemini 4 Hydrogen (High)');
    assert.equal(snap.recentConversations[0].latestGeneration.totalTokens, 156400);

    const eCtx = await collector.getConversationContext('conv-est');
    assert.ok(eCtx?.contextInfo);
    assert.equal(eCtx.contextInfo.source, 'estimate');
    assert.equal(eCtx.contextInfo.usedTokens, 64200);
    assert.equal(eCtx.contextInfo.maxContextTokens, 256000);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('resolveModelMeta and LocalUsageCollector distinguish reasoning tiers (High vs XHigh) sharing base modelId', async () => {
  assert.deepEqual(
    resolveModelMeta('gemini-4-hydrogen', 'Gemini 4 Hydrogen (High)', 1525),
    { modelId: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)' }
  );
  assert.deepEqual(
    resolveModelMeta('gemini-4-hydrogen', 'Gemini 4 Hydrogen (XHigh)', 1528),
    { modelId: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini 4 Hydrogen (XHigh)' }
  );
  assert.deepEqual(
    resolveModelMeta('', 'Gemini 4 Hydrogen (XHigh)', 1528),
    { modelId: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini 4 Hydrogen (XHigh)' }
  );
  assert.deepEqual(
    resolveModelMeta('gemini-4-hydrogen', '', 1528),
    { modelId: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini 4 Hydrogen (XHigh)' }
  );
  assert.deepEqual(
    resolveModelMeta('gemini-4-hydrogen', 'Gemini 4 Hydrogen (Extra High)', 0),
    { modelId: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini 4 Hydrogen (Extra High)' }
  );
  assert.deepEqual(
    resolveModelMeta('gemini-4-hydrogen-tiered-high', 'Gemini 4 Hydrogen (High)', 1530),
    { modelId: 'gemini-4-hydrogen-tiered-high', displayName: 'Gemini 4 Hydrogen (Tiered High)' }
  );
  assert.deepEqual(
    resolveModelMeta('', '', 1318),
    { modelId: 'gemini-3.8-flash-n-high', displayName: 'Gemini 3.8 Flash (High)' }
  );

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-tiers-'));
  try {
    const convDir = path.join(tmpRoot, 'conversations');
    const summariesDb = path.join(tmpRoot, 'conversation_summaries.db');
    await fs.mkdir(convDir, { recursive: true });
    // Anchor inside a 15-minute slot + 60s so ts+1100 and ts+6100 stay in the same slot.
    const slotMs = 15 * MINUTE_MS;
    const ts = Math.floor((Date.now() - slotMs) / slotMs) * slotMs + 60_000;

    createConvDb(path.join(convDir, 'conv-tiers.db'), 'High vs XHigh', [
      {
        timestampMs: ts,
        modelEnum: 1525,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (High)',
        inputTokens: 1000,
        outputTokens: 300,
        cacheReadTokens: 4000,
        responseId: 'r-high-1',
        messageId: 'm-high-1',
      },
      {
        timestampMs: ts + 5000,
        modelEnum: 1528,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (XHigh)',
        inputTokens: 2000,
        outputTokens: 700,
        cacheReadTokens: 8000,
        responseId: 'r-xhigh-1',
        messageId: 'm-xhigh-1',
      },
    ]);

    const collector = new LocalUsageCollector({ conversationsDir: convDir, summariesDb });
    const snap = await collector.collect();

    assert.equal(snap.byModel['gemini-4-hydrogen-high']?.totalTokens, 5300);
    assert.equal(snap.byModel['gemini-4-hydrogen-high']?.displayName, 'Gemini 4 Hydrogen (High)');
    assert.equal(snap.byModel['gemini-4-hydrogen-xhigh']?.totalTokens, 10700);
    assert.equal(snap.byModel['gemini-4-hydrogen-xhigh']?.displayName, 'Gemini 4 Hydrogen (XHigh)');
    assert.equal(snap.byModel['gemini-4-hydrogen'], undefined);

    const slotVals = Object.values(snap.bySlotModel || {});
    assert.equal(slotVals.length, 1);
    assert.equal(slotVals[0]['gemini-4-hydrogen-high']?.totalTokens, 5300);
    assert.equal(slotVals[0]['gemini-4-hydrogen-xhigh']?.totalTokens, 10700);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

function encodeBreakdownItem(name, tokens) {
  return Buffer.concat([
    encodeFieldString(1, name),
    encodeFieldVarint(3, tokens),
  ]);
}

function encodeBreakdownGroup({ name, categoryId, isOverhead, tokens, items = [] }) {
  return Buffer.concat([
    encodeFieldString(1, name),
    encodeFieldVarint(2, categoryId),
    encodeFieldVarint(3, isOverhead ? 1 : 0),
    encodeFieldVarint(4, tokens),
    ...items.map((it) => encodeFieldBytes(5, encodeBreakdownItem(it.name, it.tokens))),
  ]);
}

test('parseContextBreakdown and LocalUsageCollector extract detailed category & item breakdowns locally', async () => {
  const toolItems = Array.from({ length: 18 }, (_, i) => ({
    name: `tool_${String(i + 1).padStart(2, '0')}`,
    tokens: (20 - i) * 100,
  }));
  const toolTotal = toolItems.reduce((s, it) => s + it.tokens, 0);
  const msgItems = [
    { name: '0: USER_INPUT', tokens: 1200 },
    { name: '1: PLANNER_RESPONSE', tokens: 800 },
    { name: '2: GENERIC', tokens: 4500 },
    { name: '3: GENERIC', tokens: 300 },
    { name: '4: USER_INPUT', tokens: 600 },
    { name: '5: GENERIC', tokens: 2100 },
    { name: '6: PLANNER_RESPONSE', tokens: 950 },
    { name: '7: SYSTEM_MESSAGE', tokens: 400 },
  ];
  const msgTotal = msgItems.reduce((s, it) => s + it.tokens, 0);
  const grandTotal = 5000 + toolTotal + 3200 + 1800 + 900 + msgTotal;

  const bdBuf = Buffer.concat([
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'System Prompt',
        categoryId: 1,
        isOverhead: true,
        tokens: 5000,
        items: [
          { name: 'identity', tokens: 1000 },
          { name: 'guidelines', tokens: 4000 },
        ],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Tools',
        categoryId: 2,
        isOverhead: true,
        tokens: toolTotal,
        items: toolItems,
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Rules',
        categoryId: 3,
        isOverhead: true,
        tokens: 3200,
        items: [{ name: 'user_rules', tokens: 3200 }],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Skills',
        categoryId: 5,
        isOverhead: true,
        tokens: 1800,
        items: [{ name: 'skills', tokens: 1800 }],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Memories',
        categoryId: 8,
        isOverhead: true,
        tokens: 900,
        items: [{ name: 'repo_notes', tokens: 900 }],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Chat Messages',
        categoryId: 7,
        isOverhead: false,
        tokens: msgTotal,
        items: msgItems,
      })
    ),
    encodeFieldVarint(2, grandTotal),
  ]);

  const parsed = parseContextBreakdown(bdBuf);
  assert.ok(parsed);
  assert.equal(parsed.totalTokens, grandTotal);
  assert.equal(parsed.instructionsTokens, 5000 + toolTotal + 3200 + 1800 + 900);
  assert.equal(parsed.conversationTokens, msgTotal);
  assert.equal(parsed.groups.length, 6);
  // Canonical ordering keeps System Prompt, Tools, Rules, Skills, unknown overhead, Chat Messages.
  assert.deepEqual(
    parsed.groups.map((g) => g.key),
    ['system_prompt', 'tools', 'rules', 'skills', 'memories', 'messages']
  );

  const sysGroup = parsed.groups[0];
  assert.equal(sysGroup.items[0].name, 'guidelines');

  const toolGroup = parsed.groups[1];
  assert.equal(toolGroup.itemCount, 18);
  assert.equal(toolGroup.items.length, 16);
  assert.equal(toolGroup.omittedCount, 2);
  assert.equal(toolGroup.omittedTokens, 700);

  const msgGroup = parsed.groups[5];
  assert.equal(msgGroup.itemCount, 8);
  assert.equal(msgGroup.items.length, 6);
  assert.equal(msgGroup.omittedCount, 2);
  assert.equal(msgGroup.items[0].name, '2: GENERIC');
  assert.equal(msgGroup.typeGroups[0].name, 'GENERIC');
  assert.equal(msgGroup.typeGroups[0].count, 3);
  assert.equal(msgGroup.typeGroups[0].tokens, 6900);

  // Verify fallback to earlier row breakdown + keeping breakdown out of synced recentConversations.
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-bd-'));
  try {
    const convDir = path.join(tmpRoot, 'conversations');
    const summariesDb = path.join(tmpRoot, 'conversation_summaries.db');
    await fs.mkdir(convDir, { recursive: true });
    const ts = Date.now() - 5_000;

    createConvDb(path.join(convDir, 'conv-bd.db'), 'Breakdown Session', [
      {
        timestampMs: ts,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (High)',
        inputTokens: 4000,
        cacheReadTokens: 30000,
        outputTokens: 600,
        thinkingTokens: 200,
        responseTokens: 400,
        estimatedTokensUsed: grandTotal,
        maxContextTokens: 512000,
        contextBreakdownBuf: bdBuf,
        responseId: 'resp-bd-1',
      },
      {
        timestampMs: ts + 2000,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (High)',
        inputTokens: 4500,
        cacheReadTokens: 32000,
        outputTokens: 700,
        thinkingTokens: 250,
        responseTokens: 450,
        estimatedTokensUsed: grandTotal + 1000,
        maxContextTokens: 512000,
        responseId: 'resp-bd-2',
      },
    ]);

    const collector = new LocalUsageCollector({ conversationsDir: convDir, summariesDb });
    const snap = await collector.collect();
    const ctx = await collector.getConversationContext('conv-bd');
    assert.ok(ctx?.contextInfo?.contextBreakdown);
    assert.equal(ctx.contextInfo.contextBreakdown.totalTokens, ctx.contextInfo.usedTokens);
    assert.equal(ctx.contextInfo.contextBreakdown.rawTotalTokens, grandTotal);
    const scaledSum = ctx.contextInfo.contextBreakdown.groups.reduce((s, g) => s + g.tokens, 0);
    assert.equal(scaledSum, ctx.contextInfo.usedTokens);
    assert.equal(
      ctx.contextInfo.contextBreakdown.instructionsTokens +
        ctx.contextInfo.contextBreakdown.conversationTokens,
      ctx.contextInfo.usedTokens
    );
    assert.equal(ctx.contextInfo.thinkingTokens, 250);
    assert.equal('contextBreakdown' in snap.recentConversations[0], false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('parseContextBreakdown aggregates typeGroups for duplicate category 7 and label-only Chat Messages', () => {
  const bdBuf = Buffer.concat([
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Chat Messages',
        categoryId: 7,
        isOverhead: false,
        tokens: 1200,
        items: [{ name: '0: USER_INPUT', tokens: 1200 }],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Chat Messages',
        categoryId: 7,
        isOverhead: false,
        tokens: 900,
        items: [
          { name: '1: GENERIC', tokens: 400 },
          { name: '2: GENERIC', tokens: 500 },
        ],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Chat Messages',
        categoryId: 0,
        isOverhead: false,
        tokens: 700,
        items: [
          { name: '3: PLANNER_RESPONSE', tokens: 300 },
          { name: '4: PLANNER_RESPONSE', tokens: 400 },
        ],
      })
    ),
  ]);

  const parsed = parseContextBreakdown(bdBuf);
  assert.ok(parsed);
  assert.equal(parsed.groups.length, 3);
  const dupMsg = parsed.groups.find((g) => g.key === 'messages-2');
  const labelOnly = parsed.groups.find((g) => g.key === 'chat-messages');
  assert.ok(dupMsg?.typeGroups?.length);
  assert.equal(dupMsg.typeGroups[0].name, 'GENERIC');
  assert.equal(dupMsg.typeGroups[0].count, 2);
  assert.ok(labelOnly?.typeGroups?.length);
  assert.equal(labelOnly.typeGroups[0].name, 'PLANNER_RESPONSE');
  assert.equal(labelOnly.typeGroups[0].count, 2);
});

test('LocalUsageCollector scales estimate-mode breakdown and invalidates stale unscaled cache entries', async () => {
  const bdBuf = Buffer.concat([
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'System Prompt',
        categoryId: 1,
        isOverhead: true,
        tokens: 10000,
        items: [{ name: 'identity', tokens: 10000 }],
      })
    ),
    encodeFieldBytes(
      1,
      encodeBreakdownGroup({
        name: 'Chat Messages',
        categoryId: 7,
        isOverhead: false,
        tokens: 40000,
        items: [{ name: '0: USER_INPUT', tokens: 40000 }],
      })
    ),
    encodeFieldVarint(2, 50000),
  ]);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-bd-scale-'));
  try {
    const convDir = path.join(tmpRoot, 'conversations');
    const summariesDb = path.join(tmpRoot, 'conversation_summaries.db');
    await fs.mkdir(convDir, { recursive: true });
    const dbPath = path.join(convDir, 'conv-est-bd.db');
    const ts = Date.now() - 5_000;

    createConvDb(dbPath, 'Estimate Breakdown', [
      {
        timestampMs: ts,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (High)',
        omitUsage: true,
        estimatedTokensUsed: 50000,
        maxContextTokens: 512000,
        contextBreakdownBuf: bdBuf,
      },
      {
        timestampMs: ts + 1000,
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (High)',
        omitUsage: true,
        estimatedTokensUsed: 62500,
        maxContextTokens: 512000,
      },
    ]);

    const collector = new LocalUsageCollector({ conversationsDir: convDir, summariesDb });
    const ctx = await collector.getConversationContext('conv-est-bd');
    assert.equal(ctx.contextInfo.source, 'estimate');
    assert.equal(ctx.contextInfo.usedTokens, 62500);
    assert.equal(ctx.contextInfo.contextBreakdown.totalTokens, 62500);
    assert.equal(ctx.contextInfo.contextBreakdown.rawTotalTokens, 50000);
    assert.equal(
      ctx.contextInfo.contextBreakdown.instructionsTokens +
        ctx.contextInfo.contextBreakdown.conversationTokens,
      62500
    );

    // Re-scaling an already scaled breakdown must preserve the original rawTotalTokens.
    const rescaled = scaleContextBreakdown(ctx.contextInfo.contextBreakdown, 75000);
    assert.equal(rescaled.totalTokens, 75000);
    assert.equal(rescaled.rawTotalTokens, 50000);
    assert.equal(rescaled.instructionsTokens + rescaled.conversationTokens, 75000);

    // Inject a stale unscaled cache entry with matching file signature and verify re-scan.
    const cached = collector.fileCache.get(dbPath);
    assert.ok(cached);
    cached.data.contextInfo.contextBreakdown = parseContextBreakdown(bdBuf);
    const refreshed = await collector.getConversationContext('conv-est-bd');
    assert.equal(refreshed.contextInfo.contextBreakdown.totalTokens, 62500);
    assert.equal(refreshed.contextInfo.contextBreakdown.rawTotalTokens, 50000);

    // Inject a corrupted bucket sum in cache and verify cache invalidation.
    const cached2 = collector.fileCache.get(dbPath);
    cached2.data.contextInfo.contextBreakdown = {
      ...cached2.data.contextInfo.contextBreakdown,
      instructionsTokens: 1,
      conversationTokens: 1,
    };
    const refreshed2 = await collector.getConversationContext('conv-est-bd');
    assert.equal(
      refreshed2.contextInfo.contextBreakdown.instructionsTokens +
        refreshed2.contextInfo.contextBreakdown.conversationTokens,
      62500
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
