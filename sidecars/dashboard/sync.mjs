import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { detectSyncCandidates, readJsonSafe, resolvePaths } from '../../compat/platform.mjs';
import { LocalUsageCollector, toLocalDateKey } from './collector.mjs';
import { computeGenerationCost } from './cost.mjs';
import { PriceBook } from './pricing.mjs';
import {
  SLOT_MS,
  WINDOW_5H_MS,
  WINDOW_7D_MS,
  classifyModelFamily,
  mergeCalibrationMaps,
  normalizeStoredCycles,
} from './forecast.mjs';
import {
  WebDavSyncClient,
  computeSnapshotContentHash,
  normalizeWebDavConfig,
  redactWebDavConfig,
} from './webdav.mjs';
import { SecretStore, buildWebDavSecretRef } from './secrets.mjs';
import { sanitizePeerSnapshot, sanitizeSnapshotForRemote } from './snapshot-sanitizer.mjs';
import {
  decryptSnapshot,
  encryptSnapshot,
  generateDeviceKeyPair,
  isEncryptedEnvelope,
  publicKeyFingerprint,
  validatePublicKey,
} from './e2e.mjs';
import { describeWebDavTransport } from './transport.mjs';

export const SNAPSHOT_SCHEMA_VERSION = 1;
export const USAGE_PERIODS = ['5h', 'today', '7d', 'all'];
export const VALID_SYNC_MODES = ['folder', 'webdav', 'both', 'local-only'];
export const SUPPORTED_LANGUAGES = ['zh-CN', 'en', 'ja'];
const DEFAULT_SYNC_INTERVAL_MS = 30_000;
const DEFAULT_MIN_WEBDAV_INTERVAL_MS = 120_000;
const DEFAULT_KEEPALIVE_MS = 60 * 60_000;
const MAX_WEBDAV_COOLDOWN_MS = 600_000;
const MIRROR_ACTIVE_UPLOAD_WINDOW_MS = 15 * 60_000;
const KNOWN_KEYS_FILE = 'webdav-known-keys.json';

export function normalizeLanguage(lang) {
  return SUPPORTED_LANGUAGES.includes(lang) ? lang : 'zh-CN';
}

async function writeJsonSecure(file, obj) {
  await fsp.writeFile(file, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    await fsp.chmod(file, 0o600).catch(() => {});
  }
}

async function writeConfigJsonSecure(file, obj) {
  await writeJsonSecure(file, stripRuntimeSecrets(obj));
}

/**
 * The plaintext password only lives in memory for the duration of a sync.
 * Disk copies always keep the keychain reference instead.
 */
export function stripRuntimeSecrets(config = {}) {
  if (!config || typeof config !== 'object') return config;
  const webdav = config.webdav && typeof config.webdav === 'object' ? { ...config.webdav, password: '' } : config.webdav;
  return { ...config, webdav };
}

export function sanitizeSettingsForClient(config = {}) {
  return {
    syncMode: VALID_SYNC_MODES.includes(config.syncMode)
      ? config.syncMode
      : config.syncDir
        ? 'folder'
        : 'local-only',
    syncDir: config.syncDir || '',
    webdav: redactWebDavConfig(config.webdav || {}),
    security: describeWebDavTransport(config.webdav?.url || ''),
    deviceName: config.deviceName || '',
    language: normalizeLanguage(config.language),
    syncIntervalMs: Number(config.syncIntervalMs || DEFAULT_SYNC_INTERVAL_MS),
    checkUpdatesOnStartup: config.checkUpdatesOnStartup !== false,
    updatedAt: Number(config.updatedAt || 0),
  };
}

function isValidPrivateKey(privateKeyBase64) {
  try {
    const key = crypto.createPrivateKey({
      key: Buffer.from(String(privateKeyBase64 || ''), 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    return key.asymmetricKeyType === 'x25519';
  } catch {
    return false;
  }
}

function sanitizeSlug(raw) {
  return String(raw || 'device')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'device';
}

function emptyBucket() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    generations: 0,
    costUsd: 0,
    costTokens: 0,
  };
}

function addBucket(target, source) {
  if (!source) return;
  target.costUsd += Number(source.costUsd || 0);
  target.costTokens += Number(source.costTokens || 0);
  target.inputTokens += Number(source.inputTokens || 0);
  target.outputTokens += Number(source.outputTokens || 0);
  target.cacheReadTokens += Number(source.cacheReadTokens || 0);
  target.cacheWriteTokens += Number(source.cacheWriteTokens || 0);
  target.thinkingTokens += Number(source.thinkingTokens || 0);
  target.totalTokens += Number(source.totalTokens || 0);
  target.generations += Number(source.generations || 0);
}

function addScaledBucket(target, source, ratio = 1) {
  if (!source || ratio <= 0) return;
  if (ratio >= 0.999999) {
    addBucket(target, source);
    return;
  }
  target.inputTokens += Math.round(Number(source.inputTokens || 0) * ratio);
  target.costUsd += Number(source.costUsd || 0) * ratio;
  target.costTokens += Math.round(Number(source.costTokens || 0) * ratio);
  target.outputTokens += Math.round(Number(source.outputTokens || 0) * ratio);
  target.cacheReadTokens += Math.round(Number(source.cacheReadTokens || 0) * ratio);
  target.cacheWriteTokens += Math.round(Number(source.cacheWriteTokens || 0) * ratio);
  target.thinkingTokens += Math.round(Number(source.thinkingTokens || 0) * ratio);
  target.totalTokens += Math.round(Number(source.totalTokens || 0) * ratio);
  target.generations += Math.round(Number(source.generations || 0) * ratio);
}

function computeCacheHitRate(bucket) {
  const denom = Number(bucket?.inputTokens || 0) + Number(bucket?.cacheReadTokens || 0);
  return denom > 0 ? Number((Number(bucket?.cacheReadTokens || 0) / denom).toFixed(4)) : 0;
}

function emptyPeriodBuckets() {
  return {
    '5h': emptyBucket(),
    today: emptyBucket(),
    '7d': emptyBucket(),
    all: emptyBucket(),
  };
}

function finalizePeriodBucket(bucket, periodTotalTokens) {
  const b = bucket || emptyBucket();
  const totalTokens = Number(b.totalTokens || 0);
  return {
    ...b,
    cacheHitRate: computeCacheHitRate(b),
    shareRatio: periodTotalTokens > 0 ? Number((totalTokens / periodTotalTokens).toFixed(4)) : 0,
  };
}

function resolveTodayStartMs(todayKey, nowMs) {
  const parsed = Date.parse(`${todayKey}T00:00:00`);
  if (Number.isFinite(parsed)) return parsed;
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function computeSlotOverlapRatio(slotIdx, winStartMs, winEndMs, nowMs = winEndMs) {
  if (!Number.isFinite(slotIdx) || !Number.isFinite(winStartMs) || !Number.isFinite(winEndMs)) return 0;
  if (winEndMs <= winStartMs) return 0;
  const slotStart = slotIdx * SLOT_MS;
  const slotEnd = slotStart + SLOT_MS;
  if (slotEnd <= winStartMs || slotStart >= winEndMs) return 0;
  // Events in the current active slot occurred at or before nowMs, not in the future.
  const overlapStart = Math.max(winStartMs, slotStart);
  const overlapEnd = winEndMs >= nowMs ? slotEnd : Math.min(winEndMs, slotEnd);
  const overlap = overlapEnd - overlapStart;
  return overlap > 0 ? Math.min(1, overlap / SLOT_MS) : 0;
}

function resolveCycleRangeForFamily(family, cycleWindowsByFamily, nowMs) {
  if (!cycleWindowsByFamily) {
    return { startMs: nowMs - WINDOW_7D_MS, endMs: nowMs, active: true };
  }
  const cw = cycleWindowsByFamily[family] || cycleWindowsByFamily._default;
  if (!cw) {
    return { startMs: nowMs - WINDOW_7D_MS, endMs: nowMs, active: true };
  }
  if (cw.active === false) {
    return { startMs: nowMs, endMs: nowMs, active: false };
  }
  const endMs = Number.isFinite(cw.endMs) ? Math.min(nowMs, cw.endMs) : nowMs;
  const startMs = Number.isFinite(cw.startMs) ? cw.startMs : nowMs - WINDOW_7D_MS;
  return { startMs, endMs, active: endMs > startMs };
}

function buildModelWeightList(byModel) {
  const entries = Object.entries(byModel || {});
  const total = entries.reduce((sum, [, mb]) => sum + Number(mb?.totalTokens || 0), 0);
  if (total <= 0) return [];
  return entries
    .map(([modelId, mb]) => [modelId, Number(mb?.totalTokens || 0) / total])
    .filter(([, w]) => w > 0);
}

function computeDevicePeriodData(loc, nowMs, todayKey, todayStartMs, cycleWindowsByFamily = null) {
  const devPeriods = emptyPeriodBuckets();
  const modelPeriods = new Map();
  const ensureModel = (modelId) => {
    if (!modelPeriods.has(modelId)) modelPeriods.set(modelId, emptyPeriodBuckets());
    return modelPeriods.get(modelId);
  };

  addBucket(devPeriods.all, loc.totals);
  for (const [modelId, mBucket] of Object.entries(loc.byModel || {})) {
    addBucket(ensureModel(modelId).all, mBucket);
  }

  const windowStarts = {
    '5h': nowMs - WINDOW_5H_MS,
    today: todayStartMs,
  };

  if (loc.bySlotModel && typeof loc.bySlotModel === 'object' && Object.keys(loc.bySlotModel).length > 0) {
    const modelRangeCache = new Map();
    const getModel7dRange = (modelId) => {
      if (!modelRangeCache.has(modelId)) {
        const fam = classifyModelFamily(modelId, loc.byModel?.[modelId]?.displayName);
        modelRangeCache.set(modelId, resolveCycleRangeForFamily(fam, cycleWindowsByFamily, nowMs));
      }
      return modelRangeCache.get(modelId);
    };
    for (const [slotKey, modelMap] of Object.entries(loc.bySlotModel)) {
      const slotIdx = Number(slotKey);
      if (!Number.isFinite(slotIdx)) continue;
      for (const pKey of ['5h', 'today']) {
        const ratio = computeSlotOverlapRatio(slotIdx, windowStarts[pKey], nowMs, nowMs);
        if (ratio <= 0) continue;
        for (const [modelId, mSlot] of Object.entries(modelMap || {})) {
          addScaledBucket(devPeriods[pKey], mSlot, ratio);
          addScaledBucket(ensureModel(modelId)[pKey], mSlot, ratio);
        }
      }
      for (const [modelId, mSlot] of Object.entries(modelMap || {})) {
        const range = getModel7dRange(modelId);
        if (!range.active) continue;
        const ratio = computeSlotOverlapRatio(slotIdx, range.startMs, range.endMs, nowMs);
        if (ratio <= 0) continue;
        addScaledBucket(devPeriods['7d'], mSlot, ratio);
        addScaledBucket(ensureModel(modelId)['7d'], mSlot, ratio);
      }
    }
    return { devPeriods, modelPeriods };
  }

  const allWeights = buildModelWeightList(loc.byModel);

  if (loc.bySlot && typeof loc.bySlot === 'object' && Object.keys(loc.bySlot).length > 0) {
    const inTok = Number(loc.totals?.inputTokens || 0);
    const outTok = Number(loc.totals?.outputTokens || 0);
    const inOutSum = inTok + outTok;
    const inShare = inOutSum > 0 ? inTok / inOutSum : 1;

    const famWeights = Object.create(null);
    const famSums = Object.create(null);
    for (const [modelId, mb] of Object.entries(loc.byModel || {})) {
      const fam = classifyModelFamily(modelId, mb?.displayName);
      const tok = Number(mb?.totalTokens || 0);
      if (tok <= 0) continue;
      if (!famWeights[fam]) famWeights[fam] = [];
      famWeights[fam].push([modelId, tok]);
      famSums[fam] = (famSums[fam] || 0) + tok;
    }

    const toFullBucket = (sb) => {
      const tot = Number(sb?.totalTokens || 0);
      const nonCache = Number(sb?.nonCacheTokens || 0);
      const inputTokens = Math.round(nonCache * inShare);
      const outputTokens = Math.max(0, nonCache - inputTokens);
      return {
        inputTokens,
        outputTokens,
        cacheReadTokens: Math.max(0, tot - nonCache),
        cacheWriteTokens: 0,
        thinkingTokens: 0,
        totalTokens: tot,
        generations: Number(sb?.generations || 0),
        costUsd: Number(sb?.costUsd || 0),
        costTokens: Number(sb?.costTokens || 0),
      };
    };

    const hasTodayDate = Boolean(loc.byDate && Object.hasOwn(loc.byDate, todayKey));
    if (hasTodayDate) {
      addBucket(devPeriods.today, loc.byDate[todayKey]);
      for (const [modelId, w] of allWeights) {
        addScaledBucket(ensureModel(modelId).today, loc.byDate[todayKey], w);
      }
    }

    const pKeys = hasTodayDate ? ['5h'] : ['5h', 'today'];
    for (const [slotKey, famMap] of Object.entries(loc.bySlot)) {
      const slotIdx = Number(slotKey);
      if (!Number.isFinite(slotIdx)) continue;
      for (const pKey of pKeys) {
        const ratio = computeSlotOverlapRatio(slotIdx, windowStarts[pKey], nowMs, nowMs);
        if (ratio <= 0) continue;
        for (const [fam, sb] of Object.entries(famMap || {})) {
          const full = toFullBucket(sb);
          addScaledBucket(devPeriods[pKey], full, ratio);
          const fList = famWeights[fam];
          const fSum = famSums[fam] || 0;
          if (fList && fSum > 0) {
            for (const [modelId, mTok] of fList) {
              addScaledBucket(ensureModel(modelId)[pKey], full, ratio * (mTok / fSum));
            }
          }
        }
      }
      for (const [fam, sb] of Object.entries(famMap || {})) {
        const range = resolveCycleRangeForFamily(fam, cycleWindowsByFamily, nowMs);
        if (!range.active) continue;
        const ratio = computeSlotOverlapRatio(slotIdx, range.startMs, range.endMs, nowMs);
        if (ratio <= 0) continue;
        const full = toFullBucket(sb);
        addScaledBucket(devPeriods['7d'], full, ratio);
        const fList = famWeights[fam];
        const fSum = famSums[fam] || 0;
        if (fList && fSum > 0) {
          for (const [modelId, mTok] of fList) {
            addScaledBucket(ensureModel(modelId)['7d'], full, ratio * (mTok / fSum));
          }
        }
      }
    }
    return { devPeriods, modelPeriods };
  }

  // Fallback for legacy daily-only snapshots (no bySlotModel or bySlot)
  if (loc.byDate?.[todayKey]) {
    addBucket(devPeriods.today, loc.byDate[todayKey]);
    for (const [modelId, w] of allWeights) {
      addScaledBucket(ensureModel(modelId).today, loc.byDate[todayKey], w);
    }
  }

  const default7dRange = resolveCycleRangeForFamily('_default', cycleWindowsByFamily, nowMs);
  for (const [dateKey, dBucket] of Object.entries(loc.byDate || {})) {
    const dayStart = Date.parse(`${dateKey}T00:00:00`);
    if (!Number.isFinite(dayStart)) continue;
    const dayEnd = dayStart + 24 * 3600_000;
    for (const pKey of ['5h', '7d']) {
      if (pKey === '7d' && !default7dRange.active) continue;
      const winStart = pKey === '7d' ? default7dRange.startMs : windowStarts[pKey];
      const winEnd = pKey === '7d' ? default7dRange.endMs : nowMs;
      if (dayEnd <= winStart || dayStart >= winEnd) continue;
      let ratio;
      if (dayStart <= winEnd && winEnd < dayEnd) {
        const elapsed = Math.max(1, winEnd - dayStart);
        const overlap = Math.max(0, winEnd - Math.max(winStart, dayStart));
        ratio = Math.min(1, overlap / elapsed);
      } else {
        const overlap = Math.max(0, Math.min(dayEnd, winEnd) - Math.max(winStart, dayStart));
        ratio = Math.min(1, overlap / (24 * 3600_000));
      }
      if (ratio <= 0) continue;
      addScaledBucket(devPeriods[pKey], dBucket, ratio);
      for (const [modelId, w] of allWeights) {
        addScaledBucket(ensureModel(modelId)[pKey], dBucket, ratio * w);
      }
    }
  }

  return { devPeriods, modelPeriods };
}

async function renameWithRetry(src, dest, retries = 3) {
  for (let i = 0; i <= retries; i++) {
    try {
      await fsp.rename(src, dest);
      return;
    } catch (err) {
      if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && i < retries) {
        await new Promise((r) => setTimeout(r, 50 * (i + 1)));
        continue;
      }
      throw err;
    }
  }
}

function pickDisplayName(current, candidate, modelId) {
  if (!candidate) return current || modelId;
  if (!current || current === modelId) return candidate;
  if (candidate === modelId) return current;
  return candidate.length > current.length ? candidate : current;
}

/**
 * Pure aggregation across multiple valid device snapshots.
 * Sums metrics across devices without overwriting peer data.
 */
/**
 * Backfill missing costUsd/costTokens on legacy or partially-priced peer snapshots using the
 * receiver's PriceBook so device totals, model tables, and quota windows stay consistent.
 */
function enrichPeerSnapshotCosts(snap, priceBook, nowMs) {
  if (!priceBook || !snap?.local) return snap;
  const loc = snap.local;
  const snapTsMs = Number(snap.updatedAt || nowMs);

  let modelChanged = false;
  let addedModelUsd = 0;
  let addedModelTokens = 0;
  const enrichedByModel = Object.create(null);
  const modelRate = Object.create(null);
  const famCost = Object.create(null);
  const famTok = Object.create(null);
  let totalModelUsd = 0;
  let totalModelTok = 0;

  for (const [modelId, rawBucket] of Object.entries(loc.byModel || {})) {
    const tok = Number(rawBucket?.totalTokens || 0);
    const cTok = Number(rawBucket?.costTokens || 0);
    const cUsd = Number(rawBucket?.costUsd || 0);
    let bucket = rawBucket;

    if (tok > 0 && cTok === 0) {
      const price = priceBook.priceFor(modelId, snapTsMs);
      // Aggregate model buckets cannot distinguish per-request prompt length, so use base rates only.
      const est = price ? computeGenerationCost({ base: price.base, tiers: [] }, rawBucket) : null;
      if (est !== null && Number.isFinite(est)) {
        bucket = { ...rawBucket, costUsd: est, costTokens: tok };
        modelChanged = true;
        addedModelUsd += est;
        addedModelTokens += tok;
      }
    }

    enrichedByModel[modelId] = bucket;
    const finalTok = Number(bucket?.costTokens || 0);
    const finalUsd = Number(bucket?.costUsd || 0);
    if (finalTok > 0) {
      modelRate[modelId] = finalUsd / finalTok;
      const fam = classifyModelFamily(modelId, bucket?.displayName);
      famCost[fam] = (famCost[fam] || 0) + finalUsd;
      famTok[fam] = (famTok[fam] || 0) + finalTok;
      totalModelUsd += finalUsd;
      totalModelTok += finalTok;
    }
  }

  const overallRate = totalModelTok > 0 ? totalModelUsd / totalModelTok : 0;
  const famRate = Object.create(null);
  for (const [fam, tok] of Object.entries(famTok)) {
    if (tok > 0) famRate[fam] = famCost[fam] / tok;
  }

  const fillTimelineCosts = (src) => {
    if (!src || typeof src !== 'object') return { data: src, changed: false };
    let changed = false;
    const out = Object.create(null);
    for (const [tk, famMap] of Object.entries(src)) {
      let rowOut = null;
      for (const [fam, b] of Object.entries(famMap || {})) {
        const tok = Number(b?.totalTokens || 0);
        const cTok = Number(b?.costTokens || 0);
        const rate = famRate[fam] || overallRate;
        if (tok > 0 && cTok < tok && rate > 0) {
          if (!rowOut) rowOut = { ...famMap };
          rowOut[fam] = {
            ...b,
            costUsd: Number(b?.costUsd || 0) + (tok - cTok) * rate,
            costTokens: tok,
          };
          changed = true;
        }
      }
      out[tk] = rowOut || famMap;
    }
    return { data: changed ? out : src, changed };
  };

  let totalsChanged = false;
  let enrichedTotals = loc.totals;
  const totTok = Number(loc.totals?.totalTokens || 0);
  const totCostTok = Number(loc.totals?.costTokens || 0);
  if (totTok > 0 && totCostTok < totTok && addedModelTokens > 0) {
    enrichedTotals = {
      ...loc.totals,
      costUsd: Number(loc.totals?.costUsd || 0) + addedModelUsd,
      costTokens: Math.min(totTok, totCostTok + addedModelTokens),
    };
    totalsChanged = true;
  }

  let byDateChanged = false;
  let enrichedByDate = loc.byDate;
  if (loc.byDate && overallRate > 0) {
    const outDate = Object.create(null);
    for (const [dk, db] of Object.entries(loc.byDate)) {
      const tok = Number(db?.totalTokens || 0);
      const cTok = Number(db?.costTokens || 0);
      if (tok > 0 && cTok === 0) {
        outDate[dk] = { ...db, costUsd: tok * overallRate, costTokens: tok };
        byDateChanged = true;
      } else {
        outDate[dk] = db;
      }
    }
    if (byDateChanged) enrichedByDate = outDate;
  }

  let byDateModelChanged = false;
  let enrichedByDateModel = loc.byDateModel;
  if (loc.byDateModel && typeof loc.byDateModel === 'object') {
    const outDateModel = Object.create(null);
    for (const [dk, mMap] of Object.entries(loc.byDateModel)) {
      let rowOut = null;
      for (const [mId, mb] of Object.entries(mMap || {})) {
        const tok = Number(mb?.totalTokens || 0);
        const cTok = Number(mb?.costTokens || 0);
        const rate = modelRate[mId] || overallRate;
        if (tok > 0 && cTok === 0 && rate > 0) {
          if (!rowOut) rowOut = { ...mMap };
          rowOut[mId] = { ...mb, costUsd: tok * rate, costTokens: tok };
          byDateModelChanged = true;
        }
      }
      outDateModel[dk] = rowOut || mMap;
    }
    if (byDateModelChanged) enrichedByDateModel = outDateModel;
  }

  const minRes = fillTimelineCosts(loc.byMinute);
  const slotRes = fillTimelineCosts(loc.bySlot);

  if (!modelChanged && !totalsChanged && !byDateChanged && !byDateModelChanged && !minRes.changed && !slotRes.changed) {
    return snap;
  }

  return {
    ...snap,
    local: {
      ...loc,
      totals: enrichedTotals,
      byModel: modelChanged ? enrichedByModel : loc.byModel,
      byDate: enrichedByDate,
      byDateModel: enrichedByDateModel,
      byMinute: minRes.data,
      bySlot: slotRes.data,
    },
  };
}

export function mergeDeviceSnapshots(snapshots, currentDeviceId, nowMs = Date.now(), cycleWindowsByFamily = null, priceBook = null) {
  const valid = (snapshots || [])
    .filter((s) => s && s.schemaVersion === SNAPSHOT_SCHEMA_VERSION && s.deviceId && s.local?.totals)
    .map((s) => enrichPeerSnapshotCosts(s, priceBook, nowMs));

  const todayKey = toLocalDateKey(nowMs);
  const todayStartMs = resolveTodayStartMs(todayKey, nowMs);
  const mergedTotals = emptyBucket();
  const mergedPeriods = emptyPeriodBuckets();
  let conversationCount = 0;

  const byDateMap = new Map();
  const byModelMap = new Map();
  const devPeriodsMap = new WeakMap();
  const devModelPeriodsMap = new WeakMap();
  const bySlot = Object.create(null);
  const byMinute = Object.create(null);
  const fallbackBySlot = Object.create(null);
  const legacyByDate = Object.create(null);
  const calMaps = [];
  const allRecent = [];

  const mergeTimelineBuckets = (target, source) => {
    for (const [key, famMap] of Object.entries(source || {})) {
      if (!target[key]) target[key] = Object.create(null);
      for (const [fam, bucket] of Object.entries(famMap || {})) {
        if (!target[key][fam]) {
          target[key][fam] = { totalTokens: 0, nonCacheTokens: 0, inputTokens: 0, cacheReadTokens: 0, generations: 0, costUsd: 0, costTokens: 0 };
        }
        const dst = target[key][fam];
        dst.totalTokens += Number(bucket?.totalTokens || 0);
        dst.nonCacheTokens += Number(bucket?.nonCacheTokens || 0);
        dst.inputTokens += Number(bucket?.inputTokens || 0);
        dst.cacheReadTokens += Number(bucket?.cacheReadTokens || 0);
        dst.generations += Number(bucket?.generations || 0);
        dst.costUsd += Number(bucket?.costUsd || 0);
        dst.costTokens += Number(bucket?.costTokens || 0);
      }
    }
  };

  for (const snap of valid) {
    const loc = snap.local;
    if (snap.quotaCalibration && typeof snap.quotaCalibration === 'object') {
      calMaps.push(snap.quotaCalibration);
    }
    addBucket(mergedTotals, loc.totals);
    conversationCount += Number(loc.conversationCount || 0);

    const { devPeriods, modelPeriods } = computeDevicePeriodData(loc, nowMs, todayKey, todayStartMs, cycleWindowsByFamily);
    devPeriodsMap.set(snap, devPeriods);
    devModelPeriodsMap.set(snap, modelPeriods);
    for (const pKey of USAGE_PERIODS) {
      addBucket(mergedPeriods[pKey], devPeriods[pKey]);
    }

    for (const [dateKey, bucket] of Object.entries(loc.byDate || {})) {
      if (!byDateMap.has(dateKey)) byDateMap.set(dateKey, emptyBucket());
      addBucket(byDateMap.get(dateKey), bucket);
    }

    if (loc.bySlot && typeof loc.bySlot === 'object' && Object.keys(loc.bySlot).length > 0) {
      mergeTimelineBuckets(bySlot, loc.bySlot);
    }

    if (loc.byMinute && typeof loc.byMinute === 'object') {
      mergeTimelineBuckets(byMinute, loc.byMinute);
    } else if (loc.bySlot && typeof loc.bySlot === 'object' && Object.keys(loc.bySlot).length > 0) {
      mergeTimelineBuckets(fallbackBySlot, loc.bySlot);
    } else if (loc.byDate) {
      const famTotals = Object.create(null);
      let famSum = 0;
      for (const [mId, mBucket] of Object.entries(loc.byModel || {})) {
        const fam = classifyModelFamily(mId, mBucket?.displayName);
        const tok = Number(mBucket?.totalTokens || 0);
        famTotals[fam] = (famTotals[fam] || 0) + tok;
        famSum += tok;
      }
      const shares = famSum > 0
        ? Object.entries(famTotals).map(([fam, tok]) => [fam, tok / famSum])
        : [['gemini', 1]];
      for (const [dateKey, bucket] of Object.entries(loc.byDate || {})) {
        if (!legacyByDate[dateKey]) legacyByDate[dateKey] = Object.create(null);
        const tot = Number(bucket?.totalTokens || 0);
        const inp = Number(bucket?.inputTokens || 0);
        const cr = Number(bucket?.cacheReadTokens || 0);
        const nonCache = inp + Number(bucket?.outputTokens || 0);
        const gens = Number(bucket?.generations || 0);
        for (const [fam, ratio] of shares) {
          if (!legacyByDate[dateKey][fam]) {
            legacyByDate[dateKey][fam] = { totalTokens: 0, nonCacheTokens: 0, inputTokens: 0, cacheReadTokens: 0, generations: 0 };
          }
          const dst = legacyByDate[dateKey][fam];
          dst.totalTokens += Math.round(tot * ratio);
          dst.nonCacheTokens += Math.round(nonCache * ratio);
          dst.inputTokens += Math.round(inp * ratio);
          dst.cacheReadTokens += Math.round(cr * ratio);
          dst.generations += Math.round(gens * ratio);
        }
      }
    }

    const modelIds = new Set([
      ...Object.keys(loc.byModel || {}),
      ...modelPeriods.keys(),
    ]);
    for (const modelId of modelIds) {
      const mBucket = loc.byModel?.[modelId];
      if (!byModelMap.has(modelId)) {
        byModelMap.set(modelId, {
          modelId,
          displayName: mBucket?.displayName || modelId,
          ...emptyBucket(),
          periods: emptyPeriodBuckets(),
        });
      }
      const dst = byModelMap.get(modelId);
      dst.displayName = pickDisplayName(dst.displayName, mBucket?.displayName, modelId);
      if (mBucket) addBucket(dst, mBucket);
      const mp = modelPeriods.get(modelId);
      if (mp) {
        for (const pKey of USAGE_PERIODS) {
          addBucket(dst.periods[pKey], mp[pKey]);
        }
      }
    }

    for (const conv of loc.recentConversations || []) {
      allRecent.push({
        ...conv,
        deviceId: snap.deviceId,
        deviceName: snap.deviceName || snap.hostname || snap.deviceId,
      });
    }
  }

  const cacheHitRate = computeCacheHitRate(mergedTotals);

  const byDate = Object.create(null);
  const sortedDates = Array.from(byDateMap.keys()).sort();
  for (const dk of sortedDates) {
    byDate[dk] = byDateMap.get(dk);
  }

  const todayBucket = byDate[todayKey] || emptyBucket();

  const finalMergedPeriods = Object.create(null);
  for (const pKey of USAGE_PERIODS) {
    finalMergedPeriods[pKey] = finalizePeriodBucket(mergedPeriods[pKey], mergedPeriods[pKey].totalTokens);
  }

  const models = Array.from(byModelMap.values())
    .map((m) => {
      const finalizedPeriods = Object.create(null);
      for (const pKey of USAGE_PERIODS) {
        finalizedPeriods[pKey] = finalizePeriodBucket(m.periods[pKey], mergedPeriods[pKey].totalTokens);
      }
      return {
        ...m,
        periods: finalizedPeriods,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);
  const totalMergedTokens = mergedTotals.totalTokens;

  const devices = valid
    .map((snap) => {
      const devTotal = Number(snap.local.totals.totalTokens || 0);
      const devToday = Number(snap.local.byDate?.[todayKey]?.totalTokens || 0);
      const cRate = computeCacheHitRate(snap.local.totals);
      const rawPeriods = devPeriodsMap.get(snap) || emptyPeriodBuckets();
      const finalizedPeriods = Object.create(null);
      for (const pKey of USAGE_PERIODS) {
        finalizedPeriods[pKey] = finalizePeriodBucket(rawPeriods[pKey], mergedPeriods[pKey].totalTokens);
      }
      const rawModelPeriods = devModelPeriodsMap.get(snap);
      const devModels = Object.create(null);
      if (rawModelPeriods) {
        for (const [modelId, mp] of rawModelPeriods.entries()) {
          const mPeriods = Object.create(null);
          for (const pKey of USAGE_PERIODS) {
            mPeriods[pKey] = finalizePeriodBucket(mp[pKey], rawPeriods[pKey].totalTokens);
          }
          const displayName = pickDisplayName(
            byModelMap.get(modelId)?.displayName,
            snap.local.byModel?.[modelId]?.displayName,
            modelId
          );
          devModels[modelId] = {
            modelId,
            displayName,
            periods: mPeriods,
          };
        }
      }
      const devByDate = Object.create(null);
      for (const [dk, db] of Object.entries(snap.local.byDate || {})) {
        devByDate[dk] = db;
      }
      const devByDateModel = Object.create(null);
      if (snap.local.byDateModel && typeof snap.local.byDateModel === 'object' && Object.keys(snap.local.byDateModel).length > 0) {
        for (const [dk, mMap] of Object.entries(snap.local.byDateModel)) {
          if (!mMap || typeof mMap !== 'object') continue;
          devByDateModel[dk] = { ...mMap };
        }
      } else if (snap.local.bySlotModel && typeof snap.local.bySlotModel === 'object') {
        for (const [slotKey, mMap] of Object.entries(snap.local.bySlotModel)) {
          const slotIdx = Number(slotKey);
          if (!Number.isFinite(slotIdx) || !mMap || typeof mMap !== 'object') continue;
          const dk = toLocalDateKey(slotIdx * SLOT_MS);
          if (!devByDateModel[dk]) devByDateModel[dk] = Object.create(null);
          for (const [mId, mb] of Object.entries(mMap)) {
            if (!devByDateModel[dk][mId]) devByDateModel[dk][mId] = emptyBucket();
            addBucket(devByDateModel[dk][mId], mb);
          }
        }
      }
      return {
        deviceId: snap.deviceId,
        deviceName: snap.deviceName || snap.hostname || snap.deviceId,
        hostname: snap.hostname || '',
        platform: snap.platform || '',
        arch: snap.arch || '',
        updatedAt: Number(snap.updatedAt || snap.local.collectedAt || 0),
        isCurrent: snap.deviceId === currentDeviceId,
        conversationCount: Number(snap.local.conversationCount || 0),
        totals: { ...snap.local.totals, cacheHitRate: cRate },
        todayTokens: devToday,
        periods: finalizedPeriods,
        models: devModels,
        byDate: devByDate,
        byDateModel: devByDateModel,
        latestGeneration: snap.local.latestGeneration || null,
        shareRatio: totalMergedTokens > 0 ? Number((devTotal / totalMergedTokens).toFixed(4)) : 0,
      };
    })
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return b.totals.totalTokens - a.totals.totalTokens;
    });

  const recentConversations = allRecent
    .sort((a, b) => Number(b.lastModifiedMs || 0) - Number(a.lastModifiedMs || 0))
    .slice(0, 15);

  const quotaCalibration = mergeCalibrationMaps(...calMaps);

  const merged = {
    todayKey,
    deviceCount: devices.length,
    conversationCount,
    totals: {
      ...mergedTotals,
      cacheHitRate,
    },
    today: todayBucket,
    periods: finalMergedPeriods,
    byDate,
    bySlot,
    byMinute,
    fallbackBySlot,
    legacyByDate,
    quotaCalibration,
    models,
    devices,
    recentConversations,
  };
  Object.defineProperty(merged, '_deviceSnapshots', {
    value: valid.map((s) => ({ deviceId: s.deviceId, local: s.local })),
    enumerable: false,
    configurable: true,
  });
  return merged;
}

export function extractCycleWindowsByFamily(quota) {
  if (!quota || !quota.connected || !Array.isArray(quota.groups) || quota.groups.length === 0) {
    return null;
  }
  const map = Object.create(null);
  let firstActive = null;
  let firstAny = null;
  for (const grp of quota.groups) {
    const fam = grp?.family || 'gemini';
    const weeklyWin = (grp?.windows || []).find((w) => w?.kind === 'weekly' && w?.forecast);
    if (!weeklyWin) continue;
    const fc = weeklyWin.forecast;
    const entry = {
      startMs: Number(fc.cycleStartMs),
      endMs: Number(fc.cycleEndMs),
      active: fc.cycleActive !== false,
    };
    if (!Number.isFinite(entry.startMs) || !Number.isFinite(entry.endMs)) continue;
    map[fam] = entry;
    if (!firstAny) firstAny = entry;
    if (entry.active && !firstActive) firstActive = entry;
  }
  if (!firstAny) return null;
  map._default = firstActive || firstAny;
  return map;
}

export function applyCyclePeriodsToMerged(merged, quota, nowMs = Date.now()) {
  if (!merged || typeof merged !== 'object') return merged;
  const cycleWindowsByFamily = extractCycleWindowsByFamily(quota);
  const devSnaps = merged._deviceSnapshots;
  if (!cycleWindowsByFamily || !Array.isArray(devSnaps) || devSnaps.length === 0) {
    return merged;
  }

  const todayKey = merged.todayKey || toLocalDateKey(nowMs);
  const todayStartMs = resolveTodayStartMs(todayKey, nowMs);
  const total7d = emptyBucket();
  const byDev7d = new Map();
  const byModel7d = new Map();
  const byDevModel7d = new Map();

  for (const snap of devSnaps) {
    if (!snap?.deviceId || !snap?.local) continue;
    const { devPeriods, modelPeriods } = computeDevicePeriodData(
      snap.local,
      nowMs,
      todayKey,
      todayStartMs,
      cycleWindowsByFamily
    );
    const d7 = devPeriods['7d'] || emptyBucket();
    byDev7d.set(snap.deviceId, d7);
    addBucket(total7d, d7);

    const dmMap = new Map();
    for (const [modelId, mp] of modelPeriods.entries()) {
      const m7 = mp['7d'] || emptyBucket();
      dmMap.set(modelId, m7);
      if (!byModel7d.has(modelId)) byModel7d.set(modelId, emptyBucket());
      addBucket(byModel7d.get(modelId), m7);
    }
    byDevModel7d.set(snap.deviceId, dmMap);
  }

  const finalizedTotal7d = finalizePeriodBucket(total7d, total7d.totalTokens);
  const nextPeriods = {
    ...(merged.periods || {}),
    '7d': finalizedTotal7d,
  };
  const nextModels = (merged.models || []).map((m) => {
    const raw7d = byModel7d.get(m.modelId) || emptyBucket();
    return {
      ...m,
      periods: {
        ...(m.periods || {}),
        '7d': finalizePeriodBucket(raw7d, total7d.totalTokens),
      },
    };
  });
  const nextDevices = (merged.devices || []).map((dev) => {
    const rawDev7d = byDev7d.get(dev.deviceId) || emptyBucket();
    const dmMap = byDevModel7d.get(dev.deviceId);
    const nextDevModels = Object.create(null);
    for (const [modelId, mObj] of Object.entries(dev.models || {})) {
      const rawM7d = dmMap?.get(modelId) || emptyBucket();
      nextDevModels[modelId] = {
        ...mObj,
        periods: {
          ...(mObj.periods || {}),
          '7d': finalizePeriodBucket(rawM7d, rawDev7d.totalTokens),
        },
      };
    }
    return {
      ...dev,
      periods: {
        ...(dev.periods || {}),
        '7d': finalizePeriodBucket(rawDev7d, total7d.totalTokens),
      },
      models: nextDevModels,
    };
  });

  return {
    ...merged,
    periods: nextPeriods,
    models: nextModels,
    devices: nextDevices,
  };
}

/**
 * Manages device identity, config.json, atomic Syncthing-safe snapshot writes,
 * and additive multi-device aggregation.
 */
export class SyncManager {
  constructor(options = {}) {
    this.paths = options.paths || resolvePaths();
    this.dataDir = options.dataDir || this.paths.pluginDataDir;
    // Price history lives next to the other device state. AG_SYNC_DISABLE_PRICING=1 skips network refreshes.
    this.priceBook =
      options.priceBook === false
        ? null
        : options.priceBook ||
          new PriceBook({
            file: path.join(this.dataDir, 'pricing-history.json'),
            enabled: process.env.AG_SYNC_DISABLE_PRICING !== '1' && !process.env.NODE_TEST_CONTEXT,
          });
    this.collector = options.collector || new LocalUsageCollector(this.paths, { priceBook: this.priceBook });
    this.webdavClient = options.webdavClient || new WebDavSyncClient(options.webdavOptions);
    this.secretStore = options.secretStore || new SecretStore({
      dir: this.dataDir,
      kind: options.secretStoreKind,
    });
    this.configFile = path.join(this.dataDir, 'config.json');
    this.deviceFile = path.join(this.dataDir, 'device.json');
    this.calibrationFile = path.join(this.dataDir, 'quota-calibration.json');
    this.webdavStateFile = path.join(this.dataDir, 'webdav-state.json');
    this.webdavCacheFile = path.join(this.dataDir, 'webdav-peers-cache.json');
    this.knownKeysFile = path.join(this.dataDir, KNOWN_KEYS_FILE);
    this.archivedDevicesFile = path.join(this.dataDir, 'archived-devices.json');
    this.lastPeerSnapshotsById = new Map();
    this.remoteMirrorsDir = path.join(this.dataDir, 'remote-mirrors');
    this.mirrorCollectors = new Map();
    this.knownPeerKeys = null;
    this.deviceConflict = null;
    this.minWebDavIntervalMs = Math.max(0, Number(options.minWebDavIntervalMs ?? DEFAULT_MIN_WEBDAV_INTERVAL_MS));
    this.lastMerged = null;
    this.lastSyncAt = 0;
    this.credentialError = '';
    this.orphanProbeRef = '';
    this.lastSyncStatus = { ok: false, mode: 'local-only', error: null, conflictFiles: [] };
  }

  getMirrorCollector(deviceId) {
    if (!deviceId) return null;
    return this.mirrorCollectors.get(deviceId)?.collector || null;
  }

  listMirrorInfos() {
    return Array.from(this.mirrorCollectors.values()).map((h) => ({
      deviceId: h.deviceId,
      meta: h.meta,
      collector: h.collector,
      snapshot: h.snapshot || null,
    }));
  }

  listRemoteMirrors(activeRemoteDeviceId = '') {
    const out = [];
    const seen = new Set();
    for (const h of this.mirrorCollectors.values()) {
      if (!h?.meta?.deviceId) continue;
      seen.add(h.meta.deviceId);
      out.push({
        deviceId: h.meta.deviceId,
        deviceName: h.meta.deviceName || h.meta.hostname || h.meta.deviceId,
        hostname: h.meta.hostname || '',
        platform: h.meta.platform || 'linux',
        arch: h.meta.arch || '',
        authority: h.meta.authority || '',
        remoteName: h.meta.remoteName || '',
        remoteHome: h.meta.remoteHome || '',
        peerSelfSync: Boolean(h.meta.peerSelfSync),
        syncedAt: Number(h.meta.syncedAt || 0),
        conversationCount: Number(h.snapshot?.local?.conversationCount || 0),
        totalTokens: Number(h.snapshot?.local?.totals?.totalTokens || 0),
        isActive: Boolean(activeRemoteDeviceId && h.meta.deviceId === activeRemoteDeviceId),
      });
    }
    if (fs.existsSync(this.remoteMirrorsDir)) {
      let entries = [];
      try {
        entries = fs.readdirSync(this.remoteMirrorsDir, { withFileTypes: true });
      } catch {}
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const meta = readJsonSafe(path.join(this.remoteMirrorsDir, entry.name, 'meta.json'), null);
        if (!meta?.deviceId || seen.has(meta.deviceId)) continue;
        seen.add(meta.deviceId);
        out.push({
          deviceId: meta.deviceId,
          deviceName: meta.deviceName || meta.hostname || meta.deviceId,
          hostname: meta.hostname || '',
          platform: meta.platform || 'linux',
          arch: meta.arch || '',
          authority: meta.authority || '',
          remoteName: meta.remoteName || '',
          remoteHome: meta.remoteHome || '',
          peerSelfSync: Boolean(meta.peerSelfSync),
          syncedAt: Number(meta.syncedAt || 0),
          conversationCount: 0,
          totalTokens: 0,
          isActive: Boolean(activeRemoteDeviceId && meta.deviceId === activeRemoteDeviceId),
        });
      }
    }
    return out.sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return b.syncedAt - a.syncedAt;
    });
  }

  async updateRemoteMirrorDeviceName(deviceId, newDeviceName) {
    const cleanId = String(deviceId || '').trim();
    const cleanName = String(newDeviceName || '').trim();
    if (!cleanId || !cleanName) return false;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(cleanId) || cleanId === '.' || cleanId === '..') {
      throw new Error('Invalid remote deviceId');
    }
    const resolvedRoot = path.resolve(this.remoteMirrorsDir);
    const mirrorDir = path.resolve(resolvedRoot, cleanId);
    if (!mirrorDir.startsWith(resolvedRoot + path.sep)) {
      throw new Error('Invalid remote deviceId');
    }
    const metaPath = path.join(mirrorDir, 'meta.json');
    const meta = readJsonSafe(metaPath, null);
    if (meta && typeof meta === 'object') {
      meta.deviceName = cleanName;
      await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8').catch(() => {});
    }
    const holder = this.mirrorCollectors.get(cleanId);
    if (holder?.meta) {
      holder.meta = { ...holder.meta, deviceName: cleanName };
    }
    const devicesFile = path.join(this.dataDir, 'remote-devices.json');
    const devMap = readJsonSafe(devicesFile, null);
    if (devMap && typeof devMap === 'object') {
      let changed = false;
      for (const entry of Object.values(devMap)) {
        if (entry && entry.deviceId === cleanId) {
          entry.deviceName = cleanName;
          entry.updatedAt = Date.now();
          changed = true;
        }
      }
      if (changed) {
        await fsp.writeFile(devicesFile, JSON.stringify(devMap, null, 2) + '\n', 'utf8').catch(() => {});
      }
    }
    return true;
  }

  async collectMirroredRemoteDevices(ownDeviceId = '') {
    if (!fs.existsSync(this.remoteMirrorsDir)) {
      this.mirrorCollectors.clear();
      return [];
    }

    const entries = await fsp.readdir(this.remoteMirrorsDir, { withFileTypes: true }).catch(() => []);
    const activeIds = new Set();
    const out = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const mirrorDir = path.join(this.remoteMirrorsDir, entry.name);
      const meta = readJsonSafe(path.join(mirrorDir, 'meta.json'), null);
      if (!meta || typeof meta.deviceId !== 'string' || !meta.deviceId) continue;
      if (ownDeviceId && meta.deviceId === ownDeviceId) continue;

      const convDir = path.join(mirrorDir, 'conversations');
      const summariesDb = path.join(mirrorDir, 'conversation_summaries.db');
      activeIds.add(meta.deviceId);

      let holder = this.mirrorCollectors.get(meta.deviceId);
      if (!holder || holder.conversationsDir !== convDir) {
        holder = {
          deviceId: meta.deviceId,
          conversationsDir: convDir,
          summariesDb,
          collector: new LocalUsageCollector({ conversationsDir: convDir, summariesDb }, { priceBook: this.priceBook }),
          meta,
        };
        this.mirrorCollectors.set(meta.deviceId, holder);
      } else {
        holder.meta = meta;
      }

      try {
        const localSnapshot = await holder.collector.collect();
        const syncedAt = Number(meta.syncedAt || 0);
        const mirrorUpdatedAt =
          Number.isFinite(syncedAt) && syncedAt > 0
            ? syncedAt
            : Number(localSnapshot.latestGeneration?.timestampMs || 0);
        const snapshot = {
          schemaVersion: SNAPSHOT_SCHEMA_VERSION,
          deviceId: meta.deviceId,
          deviceName: meta.deviceName || meta.hostname || meta.deviceId,
          hostname: meta.hostname || '',
          platform: meta.platform || 'linux',
          arch: meta.arch || '',
          updatedAt: mirrorUpdatedAt,
          local: localSnapshot,
        };
        holder.snapshot = snapshot;
        out.push({ meta, snapshot });
      } catch {
        // Ignore transiently incomplete mirror directory.
      }
    }

    for (const id of this.mirrorCollectors.keys()) {
      if (!activeIds.has(id)) this.mirrorCollectors.delete(id);
    }

    return out;
  }

  readKnownPeerKeys() {
    if (this.knownPeerKeys) return this.knownPeerKeys;
    const raw = readJsonSafe(this.knownKeysFile, null);
    const map = Object.create(null);
    if (raw && typeof raw === 'object') {
      for (const [deviceId, entry] of Object.entries(raw)) {
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(deviceId)) continue;
        if (!entry || typeof entry.publicKey !== 'string') continue;
        if (!validatePublicKey(entry.publicKey)) continue;
        map[deviceId] = {
          publicKey: entry.publicKey,
          instanceId: typeof entry.instanceId === 'string' ? entry.instanceId : '',
          firstSeenAt: Number(entry.firstSeenAt || 0),
          updatedAt: Number(entry.updatedAt || 0),
        };
      }
    }
    this.knownPeerKeys = map;
    return map;
  }

  async writeKnownPeerKeys() {
    await writeJsonSecure(this.knownKeysFile, this.readKnownPeerKeys());
  }

  async pinPeerKey(deviceId, publicKey, instanceId = '') {
    const map = this.readKnownPeerKeys();
    const existing = map[deviceId];
    if (existing && existing.publicKey === publicKey) return existing;
    map[deviceId] = {
      publicKey,
      instanceId: String(instanceId || ''),
      firstSeenAt: existing?.firstSeenAt || Date.now(),
      updatedAt: Date.now(),
    };
    await this.writeKnownPeerKeys();
    return map[deviceId];
  }

  async hydrateConfigSecrets(config) {
    const dav = config?.webdav;
    if (!dav || typeof dav !== 'object') return false;
    let dirty = false;
    if (dav.password && !dav.passwordRef) {
      const ref = buildWebDavSecretRef(dav);
      const stored = await this.secretStore.set(ref, dav.password);
      if (stored.ok) {
        dav.passwordRef = ref;
        dav.passwordStore = stored.store;
        dirty = true;
      }
    }
    this.credentialError = '';
    if (!dav.passwordRef && !dav.password && dav.url && dav.username) {
      // Self-heal an orphaned credential: older builds could erase passwordRef
      // while leaving the vault entry behind, which made the panel ask for the
      // password again even though it was still stored. Adopt it back.
      const candidateRef = buildWebDavSecretRef(dav);
      if (this.orphanProbeRef !== candidateRef) {
        this.orphanProbeRef = candidateRef;
        const orphan = await this.secretStore.getDetailed(candidateRef);
        if (orphan.status === 'ok' && orphan.value) {
          dav.password = orphan.value;
          dav.passwordRef = candidateRef;
          dav.passwordStore = this.secretStore.describe().kind;
          dirty = true;
        }
      }
    }
    if (dav.passwordRef) {
      const lookup = await this.secretStore.getDetailed(dav.passwordRef);
      if (lookup.status === 'ok' && lookup.value) {
        dav.password = lookup.value;
        if (!dav.passwordStore) dav.passwordStore = this.secretStore.describe().kind;
      } else if (lookup.status === 'error') {
        // The vault is momentarily unreadable (DPAPI slow/busy, locked keychain,
        // SSH session without a Secret Service bus). Keep passwordRef intact —
        // erasing it here would force the user to retype a password that is
        // still stored and would leave an orphaned entry behind forever.
        dav.password = '';
        this.credentialError = lookup.error || 'credential store unavailable';
      } else {
        // Definitively absent: the config was copied from another machine, the
        // OS vault rotated, or the entry was removed. Ask for it again.
        dav.password = '';
        dav.passwordRef = '';
        dav.passwordStore = '';
        dirty = true;
      }
    }
    return dirty;
  }

  async storeDraftSecret(config, password) {
    if (!config?.webdav) return { ok: false, store: this.secretStore.describe().kind };
    const ref = buildWebDavSecretRef(config.webdav);
    const stored = await this.secretStore.set(ref, password);
    if (stored.ok) {
      config.webdav.passwordRef = ref;
      config.webdav.passwordStore = stored.store;
      config.webdav.password = password;
    }
    return stored;
  }

  async clearDraftSecret(config) {
    if (!config?.webdav) return;
    const ref = config.webdav.passwordRef;
    if (ref) await this.secretStore.delete(ref);
    config.webdav.passwordRef = '';
    config.webdav.password = '';
    config.webdav.passwordStore = '';
  }

  getWebDavTargetKey(webdavCfg) {
    const norm = normalizeWebDavConfig(webdavCfg || {});
    return `${norm.url}|${norm.remotePath}|${norm.username}`;
  }

  readWebDavState(targetKey) {
    const raw = readJsonSafe(this.webdavStateFile, null);
    if (!raw || typeof raw !== 'object' || raw.targetKey !== targetKey) {
      return {
        targetKey,
        monthKey: '',
        lastSyncAt: 0,
        lastUploadAt: 0,
        lastUploadHash: '',
        cooldownUntil: 0,
        consecutiveRateLimits: 0,
        lastError: '',
        mirrorUploads: {},
        bytesOut: 0,
        bytesIn: 0,
        uploadCount: 0,
        downloadCount: 0,
        deviceConflict: null,
      };
    }
    return {
      targetKey,
      monthKey: typeof raw.monthKey === 'string' ? raw.monthKey : '',
      lastSyncAt: Number(raw.lastSyncAt || 0),
      lastUploadAt: Number(raw.lastUploadAt || 0),
      lastUploadHash: typeof raw.lastUploadHash === 'string' ? raw.lastUploadHash : '',
      cooldownUntil: Number(raw.cooldownUntil || 0),
      consecutiveRateLimits: Number(raw.consecutiveRateLimits || 0),
      lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
      mirrorUploads: raw.mirrorUploads && typeof raw.mirrorUploads === 'object' ? raw.mirrorUploads : {},
      bytesOut: Number(raw.bytesOut || 0),
      bytesIn: Number(raw.bytesIn || 0),
      uploadCount: Number(raw.uploadCount || 0),
      downloadCount: Number(raw.downloadCount || 0),
      deviceConflict: raw.deviceConflict && typeof raw.deviceConflict === 'object' ? raw.deviceConflict : null,
    };
  }

  async writeWebDavState(state) {
    try {
      await fsp.mkdir(this.dataDir, { recursive: true });
      await writeJsonSecure(this.webdavStateFile, state);
    } catch {
      // ignore non-critical state write error
    }
  }

  readWebDavPeerCache(targetKey) {
    const raw = readJsonSafe(this.webdavCacheFile, null);
    if (!raw || typeof raw !== 'object' || raw.targetKey !== targetKey) {
      return { peerSnapshots: [], conflictFiles: [], versionTags: {} };
    }
    return {
      peerSnapshots: Array.isArray(raw.peerSnapshots)
        ? raw.peerSnapshots.map((snap) => sanitizePeerSnapshot(snap)).filter(Boolean)
        : [],
      conflictFiles: Array.isArray(raw.conflictFiles) ? raw.conflictFiles : [],
      versionTags: raw.versionTags && typeof raw.versionTags === 'object' ? raw.versionTags : {},
    };
  }

  async writeWebDavPeerCache(targetKey, peerSnapshots, conflictFiles, versionTags = {}) {
    try {
      await fsp.mkdir(this.dataDir, { recursive: true });
      await writeJsonSecure(this.webdavCacheFile, {
        targetKey,
        updatedAt: Date.now(),
        peerSnapshots,
        conflictFiles,
        versionTags,
      });
    } catch {
      // ignore non-critical cache write error
    }
  }

  mergeConfigDraft(baseConfig, patch = {}) {
    const nextConfig = {
      ...baseConfig,
      webdav: normalizeWebDavConfig(baseConfig.webdav || {}),
    };

    if (typeof patch.syncMode === 'string' && VALID_SYNC_MODES.includes(patch.syncMode)) {
      nextConfig.syncMode = patch.syncMode;
    }
    if (typeof patch.syncDir === 'string') {
      nextConfig.syncDir = patch.syncDir.trim();
      if (!patch.syncMode && patch.syncDir.trim() && nextConfig.syncMode === 'local-only') {
        nextConfig.syncMode = 'folder';
      }
    }
    if (patch.webdav && typeof patch.webdav === 'object') {
      const incoming = patch.webdav;
      const prev = nextConfig.webdav;
      const nextUrl = typeof incoming.url === 'string' ? incoming.url : prev.url;
      const nextPath = typeof incoming.remotePath === 'string' ? incoming.remotePath : prev.remotePath;
      const nextUser = typeof incoming.username === 'string' ? incoming.username : prev.username;
      const targetChanged = nextUrl !== prev.url || nextPath !== prev.remotePath || nextUser !== prev.username;
      const incomingPass = typeof incoming.password === 'string' && incoming.password.length > 0 ? incoming.password : '';
      const clear = incoming.clearPassword === true;
      let mergedPass = prev.password || '';
      let passwordRef = prev.passwordRef || '';
      if (clear) {
        mergedPass = '';
        passwordRef = '';
      } else if (incomingPass) {
        mergedPass = incomingPass;
        passwordRef = '';
      } else if (targetChanged) {
        // Never send an old credential to a new server/account.
        mergedPass = '';
        passwordRef = '';
      }
      const encryption =
        incoming.encryption === 'off' ? 'off' : incoming.encryption === 'auto' ? 'auto' : prev.encryption;
      nextConfig.webdav = normalizeWebDavConfig({
        url: nextUrl,
        remotePath: nextPath,
        username: nextUser,
        password: mergedPass,
        passwordRef,
        passwordStore: passwordRef ? prev.passwordStore : '',
        encryption,
      });
    }
    if (typeof patch.deviceName === 'string' && patch.deviceName.trim()) {
      nextConfig.deviceName = patch.deviceName.trim();
    }
    if (SUPPORTED_LANGUAGES.includes(patch.language)) {
      nextConfig.language = patch.language;
    }
    if (typeof patch.syncIntervalMs === 'number' && Number.isFinite(patch.syncIntervalMs)) {
      nextConfig.syncIntervalMs = Math.min(86_400_000, Math.max(3000, Math.floor(patch.syncIntervalMs)));
    }
    if (typeof patch.checkUpdatesOnStartup === 'boolean') {
      nextConfig.checkUpdatesOnStartup = patch.checkUpdatesOnStartup;
    }

    return nextConfig;
  }

  async ensureIdentityAndConfig() {
    await fsp.mkdir(this.dataDir, { recursive: true });

    let device = readJsonSafe(this.deviceFile, null);
    let deviceDirty = false;
    if (!device?.deviceId) {
      const hostname = os.hostname() || 'host';
      const suffix = crypto.randomBytes(3).toString('hex');
      device = {
        deviceId: `${sanitizeSlug(hostname)}-${suffix}`,
        deviceName: hostname,
        hostname,
        platform: process.platform,
        arch: process.arch,
        createdAt: Date.now(),
      };
      deviceDirty = true;
    }
    if (!device.instanceId) {
      device.instanceId = crypto.randomBytes(8).toString('hex');
      deviceDirty = true;
    }
    if (!device.encPrivateKey || !isValidPrivateKey(device.encPrivateKey) || !validatePublicKey(device.encPublicKey)) {
      const pair = generateDeviceKeyPair();
      device.encPrivateKey = pair.privateKey;
      device.encPublicKey = pair.publicKey;
      deviceDirty = true;
    }
    if (deviceDirty) {
      await writeJsonSecure(this.deviceFile, device);
    }

    const candidates = [];
    let config = readJsonSafe(this.configFile, null);
    let dirty = false;

    if (!config) {
      const defaultDir = process.env.AGY_SYNC_DIR || '';
      config = {
        syncMode: defaultDir ? 'folder' : 'local-only',
        syncDir: defaultDir,
        webdav: normalizeWebDavConfig({}),
        deviceName: device.deviceName || os.hostname(),
        language: 'zh-CN',
        syncIntervalMs: DEFAULT_SYNC_INTERVAL_MS,
        checkUpdatesOnStartup: true,
        updatedAt: Date.now(),
      };
      dirty = true;
    } else {
      if (!config.syncDir && process.env.AGY_SYNC_DIR) {
        config.syncDir = process.env.AGY_SYNC_DIR;
        dirty = true;
      }
      if (!VALID_SYNC_MODES.includes(config.syncMode)) {
        config.syncMode = config.syncDir ? 'folder' : 'local-only';
        dirty = true;
      }
      const normDav = normalizeWebDavConfig(config.webdav || {});
      if (!config.webdav || JSON.stringify(normDav) !== JSON.stringify(config.webdav)) {
        config.webdav = normDav;
        dirty = true;
      }
      if (!config.deviceName) {
        config.deviceName = device.deviceName || os.hostname();
        dirty = true;
      }
      if (!config.language) {
        config.language = 'zh-CN';
        dirty = true;
      }
      if (!config.syncIntervalMs) {
        config.syncIntervalMs = DEFAULT_SYNC_INTERVAL_MS;
        dirty = true;
      }
      if (typeof config.checkUpdatesOnStartup !== 'boolean') {
        config.checkUpdatesOnStartup = true;
        dirty = true;
      }
    }

    if (await this.hydrateConfigSecrets(config)) {
      dirty = true;
    }

    if (dirty) {
      await writeConfigJsonSecure(this.configFile, config);
    }

    return { device, config, candidates };
  }

  async updateSettings(patch = {}) {
    const { device, config, candidates } = await this.ensureIdentityAndConfig();
    const previousRef = config.webdav?.passwordRef || '';
    const nextConfig = this.mergeConfigDraft(config, patch);
    const patchDav = patch.webdav && typeof patch.webdav === 'object' ? patch.webdav : null;
    const nextPassword = typeof patchDav?.password === 'string' ? patchDav.password : '';

    if (patchDav?.clearPassword === true) {
      await this.clearDraftSecret(nextConfig);
      if (previousRef && previousRef !== nextConfig.webdav.passwordRef) {
        await this.secretStore.delete(previousRef).catch(() => {});
      }
    } else if (nextPassword) {
      await this.storeDraftSecret(nextConfig, nextPassword);
      if (previousRef && previousRef !== nextConfig.webdav.passwordRef) {
        await this.secretStore.delete(previousRef).catch(() => {});
      }
    } else if (previousRef && !nextConfig.webdav.passwordRef) {
      // URL/username changed without a new secret: never reuse the old one.
      await this.secretStore.delete(previousRef).catch(() => {});
    }

    if (nextConfig.deviceName !== device.deviceName) {
      device.deviceName = nextConfig.deviceName;
      await writeJsonSecure(this.deviceFile, device);
    }

    nextConfig.updatedAt = Date.now();
    await writeConfigJsonSecure(this.configFile, nextConfig);

    const synced = await this.syncOnce({ forceWebDav: true, ignoreWebDavCooldown: true });
    return {
      settings: sanitizeSettingsForClient(nextConfig),
      candidates,
      synced,
    };
  }

  async testConnection(patch = {}) {
    const { config } = await this.ensureIdentityAndConfig();
    const draft = this.mergeConfigDraft(config, patch);
    const target = patch.target || draft.syncMode;
    const result = { ok: true, target, folder: null, webdav: null };

    if (target === 'folder' || target === 'both') {
      const dir = (draft.syncDir || '').trim();
      if (!dir) {
        result.folder = { ok: false, error: 'Sync folder path is empty' };
        result.ok = false;
      } else {
        try {
          const devicesDir = path.join(dir, 'devices');
          await fsp.mkdir(devicesDir, { recursive: true });
          const probeFile = path.join(devicesDir, `.probe-${process.pid}.tmp`);
          await fsp.writeFile(probeFile, 'ok', 'utf8');
          await fsp.unlink(probeFile);
          const { peerSnapshots, conflictFiles } = await this.readAllPeerSnapshots(dir, { useCache: false });
          result.folder = {
            ok: true,
            syncDir: dir,
            deviceFiles: peerSnapshots.map((p) => `${p.deviceId}.json`),
            conflictFiles,
          };
        } catch (err) {
          result.folder = { ok: false, syncDir: dir, error: err?.message || String(err) };
          result.ok = false;
        }
      }
    }

    if (target === 'webdav' || target === 'both') {
      try {
        result.webdav = await this.webdavClient.testConnection(draft.webdav);
        result.webdav.security = describeWebDavTransport(draft.webdav?.url || '');
        result.webdav.encryption = draft.webdav?.encryption === 'off' ? 'off' : 'auto';
      } catch (err) {
        result.webdav = { ok: false, error: err?.message || String(err) };
        result.ok = false;
      }
    }

    return result;
  }

  async writeDeviceSnapshot(syncDir, snapshot) {
    const devicesDir = path.join(syncDir, 'devices');
    await fsp.mkdir(devicesDir, { recursive: true });
    const targetPath = path.join(devicesDir, `${snapshot.deviceId}.json`);
    // Prefix with `.syncthing.` so Syncthing treats this file as an ignored temporary artifact during write.
    const tmpPath = path.join(devicesDir, `.syncthing.${snapshot.deviceId}.${process.pid}.tmp`);
    await fsp.writeFile(tmpPath, JSON.stringify(snapshot) + '\n', 'utf8');
    try {
      await renameWithRetry(tmpPath, targetPath);
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => {});
      throw err;
    }
    return targetPath;
  }

  async readAllPeerSnapshots(syncDir, { useCache = true } = {}) {
    const devicesDir = path.join(syncDir, 'devices');
    const conflictFiles = [];
    const peerSnapshots = [];
    if (useCache && !this.localPeerCache) this.localPeerCache = new Map();

    if (!fs.existsSync(devicesDir)) {
      if (useCache) this.localPeerCache.clear();
      return { peerSnapshots, conflictFiles };
    }

    const entries = await fsp.readdir(devicesDir, { withFileTypes: true });
    const seenPaths = useCache ? new Set() : null;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (name.startsWith('.') || name.endsWith('.tmp')) continue;
      if (name.toLowerCase().includes('sync-conflict')) {
        conflictFiles.push(name);
        continue;
      }
      if (!name.endsWith('.json')) continue;

      const fullPath = path.join(devicesDir, name);
      if (useCache) seenPaths.add(fullPath);
      try {
        let sig = '';
        if (useCache) {
          const st = await fsp.stat(fullPath);
          sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
          const cached = this.localPeerCache.get(fullPath);
          if (cached && cached.sig === sig) {
            if (cached.snapshot) peerSnapshots.push(cached.snapshot);
            continue;
          }
        }
        const raw = await fsp.readFile(fullPath, 'utf8');
        const parsed = JSON.parse(raw);
        const safe = sanitizePeerSnapshot(parsed);
        if (useCache) this.localPeerCache.set(fullPath, { sig, snapshot: safe });
        if (safe) peerSnapshots.push(safe);
      } catch {
        // Ignore transiently unreadable or malformed peer snapshot.
      }
    }

    if (useCache) {
      for (const key of this.localPeerCache.keys()) {
        if (!seenPaths.has(key)) this.localPeerCache.delete(key);
      }
    }

    return { peerSnapshots, conflictFiles };
  }

  readLocalCalibration() {
    const raw = readJsonSafe(this.calibrationFile, null);
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const [key, entry] of Object.entries(raw)) {
      if (!entry || typeof entry !== 'object') continue;
      const cycles = normalizeStoredCycles(entry.cycles);
      const cap = Number(entry.capacityTokens || 0);
      const upd = Number(entry.updatedAt || 0);
      if (cycles.length === 0 && !(cap > 0)) continue;
      out[key] = {
        ...(cap > 0 ? { capacityTokens: cap } : {}),
        ...(upd > 0 ? { updatedAt: upd } : {}),
        ...(cycles.length > 0 ? { cycles } : {}),
      };
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  async syncOnce(options = {}) {
    const { device, config, candidates } = await this.ensureIdentityAndConfig();
    // Refresh vendor prices (at most once a day) before pricing this scan's generations.
    if (this.priceBook) await this.priceBook.ensureFresh();
    const localSnapshot = await this.collector.collect();
    const localCal = this.readLocalCalibration();
    const forceWebDav = options.forceWebDav !== undefined ? Boolean(options.forceWebDav) : true;
    const ignoreWebDavCooldown = Boolean(options.ignoreWebDavCooldown);
    const cacheOnly = Boolean(options.cacheOnly);

    const mySnapshot = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: device.deviceId,
      instanceId: device.instanceId,
      deviceName: config.deviceName || device.deviceName,
      hostname: device.hostname || os.hostname(),
      platform: device.platform || process.platform,
      arch: device.arch || process.arch,
      updatedAt: Date.now(),
      local: localSnapshot,
      ...(localCal ? { quotaCalibration: localCal } : {}),
    };

    const configuredMode = VALID_SYNC_MODES.includes(config.syncMode)
      ? config.syncMode
      : config.syncDir
        ? 'folder'
        : 'local-only';
    const syncDir = (config.syncDir || '').trim();
    const useFolder = (configuredMode === 'folder' || configuredMode === 'both') && Boolean(syncDir);
    const useWebDav = (configuredMode === 'webdav' || configuredMode === 'both') && Boolean(config.webdav?.url);

    const byId = new Map();
    const conflictFiles = [];
    const errors = [];
    let snapshotPath = null;
    let remoteSnapshotUrl = null;
    let folderOk = false;
    let webdavOk = false;
    let webdavBytesOut = 0;
    let webdavBytesIn = 0;
    const invalidPeers = [];
    const transport = describeWebDavTransport(config.webdav?.url || '');
    const encryptionEnabled = config.webdav?.encryption !== 'off';
    const folderPeersById = new Map();
    const webdavPeersById = new Map();

    const addPeer = (peer) => {
      if (!peer?.deviceId) return;
      const existing = byId.get(peer.deviceId);
      if (!existing) {
        byId.set(peer.deviceId, peer);
        return;
      }
      const peerUpdatedAt = Number(peer.updatedAt || 0);
      const existingUpdatedAt = Number(existing.updatedAt || 0);
      if (peerUpdatedAt > existingUpdatedAt) {
        byId.set(peer.deviceId, peer);
        return;
      }
      if (peerUpdatedAt === existingUpdatedAt) {
        // Direct device snapshots carry instanceId; preserve direct over un-instanced mirror on tie.
        if (existing.instanceId && !peer.instanceId) return;
        byId.set(peer.deviceId, peer);
      }
    };

    const mirrors = await this.collectMirroredRemoteDevices(mySnapshot.deviceId);

    if (useFolder) {
      try {
        snapshotPath = await this.writeDeviceSnapshot(syncDir, mySnapshot);
        const res = await this.readAllPeerSnapshots(syncDir);
        res.peerSnapshots.forEach((p) => {
          folderPeersById.set(p.deviceId, p);
          addPeer(p);
        });
        conflictFiles.push(...res.conflictFiles);
        const nowForMirrorFolder = Date.now();
        for (const m of mirrors) {
          if (m.meta?.peerSelfSync) continue;
          const syncedAt = Number(m.meta?.syncedAt || 0);
          if (!(syncedAt > 0 && nowForMirrorFolder - syncedAt <= MIRROR_ACTIVE_UPLOAD_WINDOW_MS)) {
            continue;
          }
          const existingFolder = folderPeersById.get(m.snapshot.deviceId);
          const sameContent =
            existingFolder &&
            computeSnapshotContentHash(existingFolder) === computeSnapshotContentHash(m.snapshot);
          const newer = !existingFolder || Number(m.snapshot.updatedAt || 0) > Number(existingFolder.updatedAt || 0);
          if (newer && (!sameContent || Number(m.snapshot.updatedAt || 0) - Number(existingFolder?.updatedAt || 0) >= 60_000)) {
            await this.writeDeviceSnapshot(syncDir, m.snapshot).catch(() => {});
          }
        }
        folderOk = true;
      } catch (err) {
        errors.push(`Folder: ${err?.message || String(err)}`);
      }
    }

    if (useWebDav) {
      const targetKey = this.getWebDavTargetKey(config.webdav);
      const davState = this.readWebDavState(targetKey);
      this.deviceConflict = davState.deviceConflict || null;
      const nowMs = Date.now();
      const minInterval = Math.max(this.minWebDavIntervalMs, Number(config.syncIntervalMs || DEFAULT_SYNC_INTERVAL_MS));
      const inCooldown = !ignoreWebDavCooldown && davState.cooldownUntil > nowMs;
      const throttled = !forceWebDav && !inCooldown && davState.lastSyncAt > 0 && nowMs - davState.lastSyncAt < minInterval;

      if (cacheOnly) {
        const cached = this.readWebDavPeerCache(targetKey);
        cached.peerSnapshots.forEach((p) => {
          webdavPeersById.set(p.deviceId, p);
          addPeer(p);
        });
        conflictFiles.push(...cached.conflictFiles);
        webdavOk = true;
      } else if (inCooldown) {
        const cached = this.readWebDavPeerCache(targetKey);
        cached.peerSnapshots.forEach((p) => {
          webdavPeersById.set(p.deviceId, p);
          addPeer(p);
        });
        conflictFiles.push(...cached.conflictFiles);
        const remainSec = Math.max(1, Math.ceil((davState.cooldownUntil - nowMs) / 1000));
        errors.push(`WebDAV: ${davState.lastError || 'rate-limited'} (cooldown ${remainSec}s)`);
      } else if (throttled) {
        const cached = this.readWebDavPeerCache(targetKey);
        cached.peerSnapshots.forEach((p) => {
          webdavPeersById.set(p.deviceId, p);
          addPeer(p);
        });
        conflictFiles.push(...cached.conflictFiles);
        webdavOk = true;
      } else {
        try {
          const listing =
            typeof this.webdavClient.listRemoteDeviceFiles === 'function'
              ? await this.webdavClient.listRemoteDeviceFiles(config.webdav)
              : null;
          if (listing && typeof this.webdavClient.hydratePeerCache === 'function') {
            const cachedForHydrate = this.readWebDavPeerCache(targetKey);
            this.webdavClient.hydratePeerCache(
              listing.urls,
              cachedForHydrate.peerSnapshots,
              cachedForHydrate.versionTags
            );
          }
          let peerKeys = [];
          if (encryptionEnabled && typeof this.webdavClient.uploadPublicKey === 'function') {
            try {
              await this.webdavClient.uploadPublicKey(config.webdav, {
                deviceId: device.deviceId,
                publicKey: device.encPublicKey,
                instanceId: device.instanceId,
              });
            } catch (err) {
              errors.push(`WebDAV public key: ${err?.message || String(err)}`);
            }
            if (typeof this.webdavClient.fetchPeerPublicKeys === 'function') {
              peerKeys = await this.webdavClient.fetchPeerPublicKeys(config.webdav, listing).catch(() => []);
            }
          }

          const knownKeys = this.readKnownPeerKeys();
          const recipients = [{ deviceId: device.deviceId, publicKey: device.encPublicKey }];
          for (const keyDoc of peerKeys) {
            if (!keyDoc?.deviceId || keyDoc.deviceId === device.deviceId) continue;
            const cleanKey = validatePublicKey(keyDoc.publicKey);
            if (!cleanKey) continue;
            const pinned = knownKeys[keyDoc.deviceId];
            if (pinned && pinned.publicKey !== cleanKey) {
              errors.push(`WebDAV: ${keyDoc.deviceId} public key changed; skipped for encryption`);
              continue;
            }
            if (!pinned) {
              await this.pinPeerKey(keyDoc.deviceId, cleanKey, keyDoc.instanceId).catch(() => {});
            }
            recipients.push({ deviceId: keyDoc.deviceId, publicKey: cleanKey });
          }
          const keySetHash = crypto
            .createHash('sha256')
            .update(recipients.map((r) => `${r.deviceId}:${publicKeyFingerprint(r.publicKey)}`).sort().join('|'))
            .digest('hex')
            .slice(0, 16);

          const encodeSnapshot = async (snapshot) => {
            const safe = encryptionEnabled
              ? snapshot
              : sanitizeSnapshotForRemote(snapshot, { redactTitles: true });
            if (encryptionEnabled) {
              try {
                const envelope = encryptSnapshot(safe, {
                  senderId: device.deviceId,
                  privateKey: device.encPrivateKey,
                  publicKey: device.encPublicKey,
                  instanceId: device.instanceId,
                  recipients,
                });
                return {
                  payload: JSON.stringify(envelope) + '\n',
                  hash: `${computeSnapshotContentHash(safe)}:${keySetHash}:x25519-dh`,
                  encrypted: true,
                };
              } catch (err) {
                errors.push(`E2E encrypt: ${err?.message || String(err)}; fell back to redacted plaintext`);
              }
            }
            const redacted = sanitizeSnapshotForRemote(snapshot, { redactTitles: true });
            return {
              payload: JSON.stringify(redacted) + '\n',
              hash: computeSnapshotContentHash(redacted),
              encrypted: false,
            };
          };

          const decodeSnapshot = async (raw, entry) => {
            if (isEncryptedEnvelope(raw)) {
              const senderId = String(raw.sender?.deviceId || '');
              if (!senderId) return null;
              if (senderId === device.deviceId && raw.sender.publicKey !== device.encPublicKey) {
                errors.push('WebDAV: snapshot claims this device with a different public key; rejected');
                return null;
              }
              const pinned = this.readKnownPeerKeys()[senderId];
              if (pinned && pinned.publicKey !== raw.sender.publicKey) {
                errors.push(`WebDAV: ${senderId} public key changed; snapshot rejected`);
                return null;
              }
              if (!pinned) {
                await this.pinPeerKey(senderId, raw.sender.publicKey, raw.sender.instanceId).catch(() => {});
              }
              try {
                const snap = decryptSnapshot(raw, {
                  recipientId: device.deviceId,
                  privateKey: device.encPrivateKey,
                  knownSenderPublicKey: pinned?.publicKey || '',
                });
                return sanitizePeerSnapshot(snap);
              } catch (err) {
                if (err?.code === 'not-recipient') return undefined;
                errors.push(`WebDAV decrypt ${entry?.name || ''}: ${err?.message || String(err)}`);
                return null;
              }
            }
            return sanitizePeerSnapshot(raw);
          };

          const onPreconditionFailed = async ({ targetUrl }) => {
            const remote = await this.webdavClient.fetchSnapshotAt(config.webdav, targetUrl, { decodeSnapshot });
            if (!remote.ok) {
              errors.push(`WebDAV: write conflict on ${device.deviceId}; remote snapshot could not be verified`);
              return { skip: true };
            }
            const remoteInstance = remote.snapshot?.instanceId || '';
            if (remoteInstance && remoteInstance !== device.instanceId) {
              this.deviceConflict = {
                at: Date.now(),
                deviceId: device.deviceId,
                remoteInstanceId: remoteInstance,
              };
              errors.push(`WebDAV: device ID ${device.deviceId} is used by another instance; upload skipped`);
              return { skip: true };
            }
            return { retry: true, etag: remote.etag };
          };

          const uploadRes = await this.webdavClient.uploadSnapshot(config.webdav, mySnapshot, {
            lastUploadHash: davState.lastUploadHash,
            lastUploadAt: davState.lastUploadAt,
            forceUpload: false,
            keepaliveMs: DEFAULT_KEEPALIVE_MS,
            encodeSnapshot,
            onPreconditionFailed,
          });
          remoteSnapshotUrl = typeof uploadRes === 'string' ? uploadRes : uploadRes?.url || null;
          webdavBytesOut += Number(uploadRes?.bytes || 0);

          const res = await this.webdavClient.fetchPeerSnapshots(config.webdav, mySnapshot.deviceId, {
            listing,
            decodeSnapshot,
          });
          res.peerSnapshots.forEach((p) => {
            webdavPeersById.set(p.deviceId, p);
            addPeer(p);
          });
          conflictFiles.push(...res.conflictFiles);
          invalidPeers.push(...(res.invalidPeers || []));
          webdavBytesIn += Number(res.bytesIn || 0);

          const nowForMirrorUpload = Date.now();
          const nextMirrorUploads = { ...(davState.mirrorUploads || {}) };
          for (const m of mirrors) {
            if (m.meta?.peerSelfSync) continue;
            const syncedAt = Number(m.meta?.syncedAt || 0);
            if (!(syncedAt > 0 && nowForMirrorUpload - syncedAt <= MIRROR_ACTIVE_UPLOAD_WINDOW_MS)) {
              continue;
            }
            const devId = m.snapshot.deviceId;
            const existingDav = webdavPeersById.get(devId);
            const isFresher = !existingDav || Number(m.snapshot.updatedAt || 0) > Number(existingDav.updatedAt || 0);
            if (!isFresher) continue;
            const prevUp = nextMirrorUploads[devId] || {};
            const mUploadRes = await this.webdavClient
              .uploadSnapshot(config.webdav, m.snapshot, {
                lastUploadHash: prevUp.lastUploadHash || '',
                lastUploadAt: Number(prevUp.lastUploadAt || 0),
                forceUpload: false,
                keepaliveMs: DEFAULT_KEEPALIVE_MS,
                encodeSnapshot,
              })
              .catch(() => null);
            if (mUploadRes) {
              webdavBytesOut += Number(mUploadRes.bytes || 0);
              nextMirrorUploads[devId] = {
                lastUploadAt: !mUploadRes.skipped ? Date.now() : Number(prevUp.lastUploadAt || 0),
                lastUploadHash: mUploadRes.hash || prevUp.lastUploadHash || '',
              };
            }
          }

          webdavOk = true;
          if (!uploadRes?.conflict && !(uploadRes?.skipped && this.deviceConflict)) {
            this.deviceConflict = null;
          }

          const monthKey = new Date().toISOString().slice(0, 7);
          const sameMonth = davState.monthKey === monthKey;
          await this.writeWebDavPeerCache(targetKey, res.peerSnapshots, res.conflictFiles, res.versionTags);
          await this.writeWebDavState({
            targetKey,
            monthKey,
            lastSyncAt: Date.now(),
            lastUploadAt: uploadRes && !uploadRes.skipped ? Date.now() : davState.lastUploadAt,
            lastUploadHash: uploadRes?.hash || davState.lastUploadHash,
            cooldownUntil: 0,
            consecutiveRateLimits: 0,
            lastError: '',
            mirrorUploads: nextMirrorUploads,
            bytesOut: (sameMonth ? Number(davState.bytesOut || 0) : 0) + webdavBytesOut,
            bytesIn: (sameMonth ? Number(davState.bytesIn || 0) : 0) + webdavBytesIn,
            uploadCount: (sameMonth ? Number(davState.uploadCount || 0) : 0) + (uploadRes && !uploadRes.skipped ? 1 : 0),
            downloadCount: (sameMonth ? Number(davState.downloadCount || 0) : 0) + (res.peerSnapshots.length || 0),
            deviceConflict: this.deviceConflict,
          });
        } catch (err) {
          const cached = this.readWebDavPeerCache(targetKey);
          cached.peerSnapshots.forEach((p) => {
            webdavPeersById.set(p.deviceId, p);
            addPeer(p);
          });
          conflictFiles.push(...cached.conflictFiles);

          const msg = err?.message || String(err);
          if (err?.isRateLimit) {
            const nextCount = (davState.consecutiveRateLimits || 0) + 1;
            const baseBackoff =
              err.retryAfterMs && err.retryAfterMs > 0
                ? err.retryAfterMs
                : Math.min(MAX_WEBDAV_COOLDOWN_MS, 60_000 * 2 ** Math.min(nextCount - 1, 3));
            const backoffMs = Math.max(1000, Math.round(baseBackoff * (0.8 + Math.random() * 0.4)));
            await this.writeWebDavState({
              ...davState,
              targetKey,
              cooldownUntil: Date.now() + backoffMs,
              consecutiveRateLimits: nextCount,
              lastError: msg,
            });
            errors.push(`WebDAV: ${msg} (cooldown ${Math.ceil(backoffMs / 1000)}s)`);
          } else {
            await this.writeWebDavState({
              ...davState,
              targetKey,
              lastError: msg,
            });
            errors.push(`WebDAV: ${msg}`);
          }
        }
      }
    }

    for (const m of mirrors) {
      if (m.meta?.peerSelfSync && webdavPeersById.has(m.snapshot.deviceId)) {
        continue;
      }
      addPeer(m.snapshot);
    }

    // Replace/inject current device using authoritative in-memory snapshot.
    byId.set(mySnapshot.deviceId, mySnapshot);

    // Merge archived (historical) devices: keep their records even if remote files are removed,
    // and update the archived snapshot if a fresher peer snapshot was observed.
    const archivedMap = this.readArchivedDevices();
    let archivedDirty = false;
    for (const [archId, entry] of Object.entries(archivedMap)) {
      if (!archId || archId === mySnapshot.deviceId) continue;
      const livePeer = byId.get(archId);
      if (livePeer) {
        const liveUpd = Number(livePeer.updatedAt || 0);
        const archUpd = Number(entry.snapshot?.updatedAt || 0);
        if (liveUpd > archUpd) {
          const cleanLive = sanitizePeerSnapshot(livePeer);
          if (cleanLive) {
            archivedMap[archId] = { ...entry, snapshot: cleanLive };
            archivedDirty = true;
          }
        } else if (archUpd > liveUpd && entry.snapshot) {
          byId.set(archId, entry.snapshot);
        }
      } else if (entry.snapshot) {
        byId.set(archId, entry.snapshot);
      }
    }
    if (archivedDirty) {
      await this.writeArchivedDevices(archivedMap).catch(() => {});
    }
    this.lastPeerSnapshotsById = new Map(byId);

    let syncMode = 'local-only';
    if (errors.length > 0 && !folderOk && !webdavOk) {
      syncMode = 'sync-error';
    } else if (folderOk && webdavOk) {
      syncMode = 'both';
    } else if (webdavOk) {
      syncMode = 'webdav';
    } else if (folderOk) {
      syncMode = 'sync-folder';
    } else if (configuredMode === 'webdav' || configuredMode === 'folder' || configuredMode === 'both') {
      // Selected sync mode lacks target URL/path or encountered partial error
      syncMode = errors.length > 0 ? 'sync-error' : 'local-only';
    }

    const syncError = errors.length ? errors.join(' | ') : null;
    const merged = mergeDeviceSnapshots(Array.from(byId.values()), mySnapshot.deviceId, Date.now(), null, this.priceBook);
    merged.devices = (merged.devices || []).map((dev) => {
      const arch = !dev.isCurrent ? archivedMap[dev.deviceId] : null;
      return {
        ...dev,
        isArchived: Boolean(arch),
        archivedAt: arch ? Number(arch.archivedAt || 0) : 0,
      };
    });
    merged.archivedDeviceCount = merged.devices.filter((d) => d.isArchived).length;
    merged.activeDeviceCount = merged.devices.length - merged.archivedDeviceCount;
    const finalDavState = useWebDav ? this.readWebDavState(this.getWebDavTargetKey(config.webdav)) : null;
    const invalidPeerMap = new Map();
    for (const entry of invalidPeers) {
      if (entry?.name) invalidPeerMap.set(entry.name, entry.reason || 'invalid');
    }
    this.lastSyncAt = Date.now();
    this.lastSyncStatus = {
      ok: syncMode !== 'sync-error' && !syncError,
      mode: syncMode,
      configuredMode,
      syncDir,
      remoteDirUrl: config.webdav?.url ? `${config.webdav.url.replace(/\/+$/, '')}${config.webdav.remotePath || '/agy-sync-dashboard'}/devices/` : '',
      snapshotPath,
      remoteSnapshotUrl,
      error: syncError,
      conflictFiles: [...new Set(conflictFiles)],
      invalidPeers: Array.from(invalidPeerMap.values()),
      deviceConflict: this.deviceConflict,
      transport,
      encryption: useWebDav ? (encryptionEnabled ? 'auto' : 'off') : null,
      credentialStore: this.secretStore.describe(),
      credentialError: this.credentialError || '',
      traffic: finalDavState
        ? {
            monthKey: finalDavState.monthKey,
            bytesOut: finalDavState.bytesOut,
            bytesIn: finalDavState.bytesIn,
            uploadCount: finalDavState.uploadCount,
            downloadCount: finalDavState.downloadCount,
          }
        : null,
      lastSyncAt: this.lastSyncAt,
    };

    this.lastMerged = {
      device: mySnapshot,
      settings: sanitizeSettingsForClient(config),
      candidates,
      syncStatus: this.lastSyncStatus,
      merged,
    };

    return this.lastMerged;
  }

  readArchivedDevices() {
    const raw = readJsonSafe(this.archivedDevicesFile, null);
    if (!raw || typeof raw !== 'object' || !raw.devices || typeof raw.devices !== 'object') {
      return {};
    }
    const out = {};
    for (const [id, entry] of Object.entries(raw.devices)) {
      if (!id || !entry || typeof entry !== 'object') continue;
      const snap = sanitizePeerSnapshot(entry.snapshot);
      if (!snap) continue;
      out[id] = {
        deviceId: snap.deviceId,
        archivedAt: Number(entry.archivedAt || 0) || Date.now(),
        snapshot: snap,
      };
    }
    return out;
  }

  async writeArchivedDevices(devicesMap) {
    await fsp.mkdir(this.dataDir, { recursive: true });
    await writeJsonSecure(this.archivedDevicesFile, {
      schemaVersion: 1,
      updatedAt: Date.now(),
      devices: devicesMap || {},
    });
  }

  async archiveDevice(deviceId) {
    const id = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!id) throw new Error('Invalid deviceId');
    const { device } = await this.ensureIdentityAndConfig();
    if (id === device.deviceId) {
      throw new Error('Cannot archive the current device');
    }
    const archivedMap = this.readArchivedDevices();
    const candidate = this.lastPeerSnapshotsById?.get(id) || archivedMap[id]?.snapshot || null;
    const cleanSnap = sanitizePeerSnapshot(candidate);
    if (!cleanSnap) {
      throw new Error('Device snapshot not found');
    }
    const archivedAt = archivedMap[id]?.archivedAt || Date.now();
    archivedMap[id] = {
      deviceId: id,
      archivedAt,
      snapshot: cleanSnap,
    };
    await this.writeArchivedDevices(archivedMap);
    const synced = await this.syncOnce({ forceWebDav: false, cacheOnly: true });
    return { ok: true, deviceId: id, archivedAt, synced };
  }

  async unarchiveDevice(deviceId) {
    const id = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!id) throw new Error('Invalid deviceId');
    const archivedMap = this.readArchivedDevices();
    if (Object.prototype.hasOwnProperty.call(archivedMap, id)) {
      delete archivedMap[id];
      await this.writeArchivedDevices(archivedMap);
    }
    const synced = await this.syncOnce({ forceWebDav: false, cacheOnly: true });
    return { ok: true, deviceId: id, synced };
  }

  async deleteArchivedDevice(deviceId) {
    const id = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!id) throw new Error('Invalid deviceId');
    const archivedMap = this.readArchivedDevices();
    if (Object.prototype.hasOwnProperty.call(archivedMap, id)) {
      delete archivedMap[id];
      await this.writeArchivedDevices(archivedMap);
    }
    const synced = await this.syncOnce({ forceWebDav: false, cacheOnly: true });
    return { ok: true, deviceId: id, synced };
  }
}
