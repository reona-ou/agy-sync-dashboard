import crypto from 'node:crypto';

export const MAX_PEER_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_DATE_KEYS = 5000;
const MAX_MODEL_KEYS = 500;
const MAX_TIME_KEYS = 200_000;
const MAX_FAMILY_KEYS = 64;
const MAX_RECENT_CONVERSATIONS = 50;
const MAX_STRING = 240;
const MAX_TOKENS = 1e15;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeKey(key) {
  return typeof key === 'string' && key.length > 0 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function clampString(value, max = MAX_STRING) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max);
}

function safeNumber(value, max = MAX_TOKENS) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) return 0;
  return n;
}

function safeInt(value, max = MAX_TOKENS) {
  return Math.round(safeNumber(value, max));
}

function sanitizeBucket(raw) {
  if (!isPlainObject(raw)) return null;
  return {
    inputTokens: safeInt(raw.inputTokens),
    outputTokens: safeInt(raw.outputTokens),
    cacheReadTokens: safeInt(raw.cacheReadTokens),
    cacheWriteTokens: safeInt(raw.cacheWriteTokens),
    thinkingTokens: safeInt(raw.thinkingTokens),
    totalTokens: safeInt(raw.totalTokens),
    generations: safeInt(raw.generations),
    ...(raw.costUsd != null ? { costUsd: Number(safeNumber(raw.costUsd, 1e9).toFixed(6)) } : {}),
    ...(raw.costTokens != null ? { costTokens: safeInt(raw.costTokens) } : {}),
    ...(raw.nonCacheTokens != null ? { nonCacheTokens: safeInt(raw.nonCacheTokens) } : {}),
    ...(raw.cacheHitRate != null ? { cacheHitRate: Math.min(1, safeNumber(raw.cacheHitRate, 1)) } : {}),
  };
}

function sanitizeBucketMap(raw, maxKeys) {
  if (!isPlainObject(raw)) return {};
  const out = Object.create(null);
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= maxKeys) break;
    if (!safeKey(key) || key.length > MAX_STRING) continue;
    const bucket = sanitizeBucket(value);
    if (!bucket) continue;
    out[key] = bucket;
    count += 1;
  }
  return out;
}

function sanitizeFamilyBucketMap(raw, maxKeys) {
  if (!isPlainObject(raw)) return {};
  const out = Object.create(null);
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= maxKeys) break;
    if (!safeKey(key) || key.length > MAX_STRING) continue;
    if (!isPlainObject(value)) continue;
    const inner = Object.create(null);
    let innerCount = 0;
    for (const [family, bucketRaw] of Object.entries(value)) {
      if (innerCount >= MAX_FAMILY_KEYS) break;
      if (!safeKey(family) || family.length > 64) continue;
      const bucket = sanitizeBucket(bucketRaw);
      if (!bucket) continue;
      inner[family] = bucket;
      innerCount += 1;
    }
    if (innerCount === 0) continue;
    out[key] = inner;
    count += 1;
  }
  return out;
}

function sanitizeNestedBucketMap(raw, maxOuterKeys = MAX_TIME_KEYS) {
  if (!isPlainObject(raw)) return {};
  const out = Object.create(null);
  let count = 0;
  for (const [slot, modelsRaw] of Object.entries(raw)) {
    if (count >= maxOuterKeys) break;
    if (!safeKey(slot) || slot.length > 32 || !isPlainObject(modelsRaw)) continue;
    const inner = Object.create(null);
    let innerCount = 0;
    for (const [modelId, bucketRaw] of Object.entries(modelsRaw)) {
      if (innerCount >= MAX_MODEL_KEYS) break;
      if (!safeKey(modelId) || modelId.length > MAX_STRING) continue;
      const bucket = sanitizeBucket(bucketRaw);
      if (!bucket) continue;
      inner[modelId] = bucket;
      innerCount += 1;
    }
    if (innerCount === 0) continue;
    out[slot] = inner;
    count += 1;
  }
  return out;
}

function sanitizeByModel(raw) {
  if (!isPlainObject(raw)) return {};
  const out = Object.create(null);
  let count = 0;
  for (const [modelId, bucketRaw] of Object.entries(raw)) {
    if (count >= MAX_MODEL_KEYS) break;
    if (!safeKey(modelId) || modelId.length > MAX_STRING) continue;
    const bucket = sanitizeBucket(bucketRaw);
    if (!bucket) continue;
    const displayName = clampString(bucketRaw.displayName);
    out[modelId] = {
      ...bucket,
      ...(displayName ? { displayName } : {}),
    };
    count += 1;
  }
  return out;
}

function sanitizeCalibration(raw) {
  if (!isPlainObject(raw)) return null;
  const out = Object.create(null);
  let count = 0;
  for (const [key, entry] of Object.entries(raw)) {
    if (count >= 64) break;
    if (!safeKey(key) || key.length > 64 || !isPlainObject(entry)) continue;
    const capacityTokens = safeInt(entry.capacityTokens);
    const updatedAt = safeInt(entry.updatedAt, 8.64e15);
    const cycles = [];
    if (Array.isArray(entry.cycles)) {
      for (const cycle of entry.cycles.slice(-2000)) {
        const startMs = Number(cycle?.startMs);
        const endMs = Number(cycle?.endMs);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
          cycles.push({ startMs, endMs });
        }
      }
    }
    let lastObs = null;
    if (isPlainObject(entry.lastObs)) {
      const resetMs = safeInt(entry.lastObs.resetMs, 8.64e15);
      const atMs = safeInt(entry.lastObs.atMs, 8.64e15);
      const rawRem = Number(entry.lastObs.remFrac);
      if (resetMs > 0 && atMs > 0 && Number.isFinite(rawRem) && rawRem >= 0 && rawRem <= 1) {
        lastObs = { resetMs, remFrac: Number(rawRem.toFixed(4)), atMs };
      }
    }
    let refillAnchor = null;
    if (isPlainObject(entry.refillAnchor)) {
      const forResetMs = safeInt(entry.refillAnchor.forResetMs, 8.64e15);
      const atMs = safeInt(entry.refillAnchor.atMs, 8.64e15);
      const detectedAtMs = safeInt(entry.refillAnchor.detectedAtMs || entry.refillAnchor.atMs, 8.64e15);
      const rawRem = Number(entry.refillAnchor.remFrac);
      if (forResetMs > 0 && atMs > 0 && detectedAtMs > 0 && Number.isFinite(rawRem) && rawRem > 0 && rawRem <= 1) {
        refillAnchor = { forResetMs, atMs, remFrac: Number(rawRem.toFixed(4)), detectedAtMs };
      }
    }
    if (capacityTokens <= 0 && cycles.length === 0 && !lastObs && !refillAnchor) continue;
    out[key] = {
      ...(capacityTokens > 0 ? { capacityTokens } : {}),
      ...(updatedAt > 0 ? { updatedAt } : {}),
      ...(cycles.length > 0 ? { cycles } : {}),
      ...(lastObs ? { lastObs } : {}),
      ...(refillAnchor ? { refillAnchor } : {}),
    };
    count += 1;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeLatestGeneration(raw) {
  if (!isPlainObject(raw)) return null;
  return {
    timestampMs: safeInt(raw.timestampMs, 8.64e15),
    modelId: clampString(raw.modelId, 120),
    displayName: clampString(raw.displayName, 120),
    inputTokens: safeInt(raw.inputTokens),
    outputTokens: safeInt(raw.outputTokens),
    cacheReadTokens: safeInt(raw.cacheReadTokens),
    totalTokens: safeInt(raw.totalTokens),
    cacheHitRate: Math.min(1, safeNumber(raw.cacheHitRate, 1)),
    tps: safeNumber(raw.tps, 1e9),
    ttftMs: safeNumber(raw.ttftMs, 1e9),
  };
}

export function redactConversationTitle(conversationId) {
  const digest = crypto.createHash('sha256').update(String(conversationId || '')).digest('hex').slice(0, 8);
  return `ref-${digest}`;
}

function sanitizeRecentConversations(raw, { redactTitles = false } = {}) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_RECENT_CONVERSATIONS)) {
    if (!isPlainObject(item)) continue;
    const refSource = typeof item.conversationId === 'string' ? item.conversationId : '';
    const ref = refSource ? redactConversationTitle(refSource) : '';
    out.push({
      conversationId: redactTitles ? ref : clampString(item.conversationId, 120),
      ...(redactTitles
        ? { title: '', titleRedacted: true }
        : { title: clampString(item.title, MAX_STRING) }),
      lastModifiedMs: safeInt(item.lastModifiedMs, 8.64e15),
      modelId: clampString(item.modelId, 120),
      displayName: clampString(item.displayName, 120),
      contextUsedTokens: safeInt(item.contextUsedTokens),
      maxContextTokens: safeInt(item.maxContextTokens),
      inputTokens: safeInt(item.inputTokens),
      outputTokens: safeInt(item.outputTokens),
      cacheReadTokens: safeInt(item.cacheReadTokens),
      cacheWriteTokens: safeInt(item.cacheWriteTokens),
      thinkingTokens: safeInt(item.thinkingTokens),
      totalTokens: safeInt(item.totalTokens),
      generations: safeInt(item.generations),
      ...(item.latestGeneration ? { latestGeneration: sanitizeLatestGeneration(item.latestGeneration) } : {}),
    });
  }
  return out;
}

export function sanitizeSnapshotForRemote(snapshot, { redactTitles = false } = {}) {
  if (!isPlainObject(snapshot)) return snapshot;
  if (!redactTitles) return snapshot;
  const local = isPlainObject(snapshot.local) ? snapshot.local : {};
  return {
    ...snapshot,
    local: {
      ...local,
      recentConversations: sanitizeRecentConversations(local.recentConversations, { redactTitles: true }),
    },
  };
}

/**
 * Rebuild a peer snapshot from a strict allow-list. This is intentionally
 * lossy for unknown fields: it keeps the merger safe from prototype tricks,
 * absurd numbers, and unbounded arrays.
 */
export function sanitizePeerSnapshot(raw, options = {}) {
  if (!isPlainObject(raw)) return null;
  if (Number(raw.schemaVersion) !== 1) return null;
  const deviceId = typeof raw.deviceId === 'string' ? raw.deviceId.trim() : '';
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(deviceId)) return null;
  const local = raw.local;
  if (!isPlainObject(local) || !isPlainObject(local.totals)) return null;

  const now = Number(options.now || Date.now());
  const rawUpdatedAt = Number(raw.updatedAt || local.collectedAt || 0);
  if (!Number.isFinite(rawUpdatedAt) || rawUpdatedAt < 0) return null;
  if (rawUpdatedAt > now + 5 * 60_000) return null;

  const totals = sanitizeBucket(local.totals);
  if (!totals) return null;

  return {
    schemaVersion: 1,
    deviceId,
    deviceName: clampString(raw.deviceName, 80) || deviceId,
    hostname: clampString(raw.hostname, 120),
    platform: clampString(raw.platform, 24),
    arch: clampString(raw.arch, 24),
    ...(typeof raw.instanceId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(raw.instanceId)
      ? { instanceId: raw.instanceId }
      : {}),
    updatedAt: rawUpdatedAt,
    local: {
      collectedAt: safeInt(local.collectedAt, 8.64e15),
      conversationCount: safeInt(local.conversationCount, 1e9),
      totals: {
        ...totals,
        cacheHitRate: Math.min(1, safeNumber(local.totals.cacheHitRate, 1)),
      },
      latestGeneration: sanitizeLatestGeneration(local.latestGeneration),
      byDate: sanitizeBucketMap(local.byDate, MAX_DATE_KEYS),
      byDateModel: sanitizeNestedBucketMap(local.byDateModel, MAX_DATE_KEYS),
      byModel: sanitizeByModel(local.byModel),
      bySlot: sanitizeFamilyBucketMap(local.bySlot, MAX_TIME_KEYS),
      byMinute: sanitizeFamilyBucketMap(local.byMinute, MAX_TIME_KEYS),
      bySlotModel: sanitizeNestedBucketMap(local.bySlotModel),
      recentConversations: sanitizeRecentConversations(local.recentConversations, {
        redactTitles: Boolean(options.redactTitles),
      }),
    },
    ...(sanitizeCalibration(raw.quotaCalibration)
      ? { quotaCalibration: sanitizeCalibration(raw.quotaCalibration) }
      : {}),
  };
}
