import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addCostToBucket } from './cost.mjs';
import { MINUTE_MS, SLOT_MS, TIMELINE_RETENTION_MS, classifyModelFamily } from './forecast.mjs';

/**
 * Known model enum fallbacks when proto field g1[19] (modelId) or g1[21] (displayName) is omitted.
 * MODEL_PLACEHOLDER_M<id> maps to 1000 + <id>.
 */
const MODEL_ENUM_FALLBACK = {
  1000: { modelId: 'gemini-3-pro', displayName: 'Gemini 3 Pro' },
  1001: { modelId: 'gemini-3-flash', displayName: 'Gemini 3 Flash' },
  1002: { modelId: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
  1003: { modelId: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
  1010: { modelId: 'claude-sonnet-4.5', displayName: 'Claude Sonnet 4.5' },
  1011: { modelId: 'claude-sonnet-4.6', displayName: 'Claude Sonnet 4.6' },
  1012: { modelId: 'claude-opus-4.5', displayName: 'Claude Opus 4.5' },
  1013: { modelId: 'claude-opus-4.6', displayName: 'Claude Opus 4.6' },
  1020: { modelId: 'gpt-oss-120b', displayName: 'GPT-OSS 120B' },
  1318: { modelId: 'gemini-3.8-flash-n-high', displayName: 'Gemini 3.8 Flash (High)', tier: 'high' },
  1319: { modelId: 'gemini-3.8-flash-n-medium', displayName: 'Gemini 3.8 Flash (Medium)', tier: 'medium' },
  1320: { modelId: 'gemini-3.8-flash-n-low', displayName: 'Gemini 3.8 Flash (Low)', tier: 'low' },
  1400: { modelId: 'claude-opus-5-5-low', displayName: 'Claude Opus 5.5 (Low)', tier: 'low' },
  1401: { modelId: 'claude-opus-5-5-medium', displayName: 'Claude Opus 5.5 (Medium)', tier: 'medium' },
  1402: { modelId: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)', tier: 'high' },
  1403: { modelId: 'claude-sonnet-5-5-low', displayName: 'Claude Sonnet 5.5 (Low)', tier: 'low' },
  1404: { modelId: 'claude-sonnet-5-5-medium', displayName: 'Claude Sonnet 5.5 (Medium)', tier: 'medium' },
  1405: { modelId: 'claude-sonnet-5-5-high', displayName: 'Claude Sonnet 5.5 (High)', tier: 'high' },
  1417: { modelId: 'gemini-4-argon-high', displayName: 'Gemini 4 Argon (High)', tier: 'high' },
  1418: { modelId: 'gemini-4-argon-medium', displayName: 'Gemini 4 Argon (Medium)', tier: 'medium' },
  1419: { modelId: 'gemini-4-argon-low', displayName: 'Gemini 4 Argon (Low)', tier: 'low' },
  1525: { modelId: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)', tier: 'high' },
  1526: { modelId: 'gemini-4-hydrogen-medium', displayName: 'Gemini 4 Hydrogen (Medium)', tier: 'medium' },
  1527: { modelId: 'gemini-4-hydrogen-low', displayName: 'Gemini 4 Hydrogen (Low)', tier: 'low' },
  1528: { modelId: 'gemini-4-hydrogen-xhigh', displayName: 'Gemini 4 Hydrogen (XHigh)', tier: 'xhigh' },
  1530: { modelId: 'gemini-4-hydrogen-tiered-high', displayName: 'Gemini 4 Hydrogen (Tiered High)', tier: 'high' },
  1532: { modelId: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', tier: 'high' },
  1533: { modelId: 'gemini-4-neon-medium', displayName: 'Gemini 4 Neon (Medium)', tier: 'medium' },
  1534: { modelId: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)', tier: 'low' },
  1535: { modelId: 'gemini-4-neon-xhigh', displayName: 'Gemini 4 Neon (XHigh)', tier: 'xhigh' },
};

const TIER_RE = /\(\s*(tiered[\s-]+)?(extra[\s-]+high|very[\s-]+high|xhigh|high|medium|med|low|minimal|min|max)\s*\)\s*$/i;
const ID_HAS_TIER_RE = /(?:^|[-_])(?:tiered-(?:xhigh|high|medium|low|minimal)|extra-high|xhigh|high|medium|low|minimal|max)$/i;

function normalizeTierToken(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (s === 'extra-high' || s === 'very-high') return 'xhigh';
  if (s === 'med') return 'medium';
  if (s === 'min') return 'minimal';
  return s;
}

function extractTierSuffix(displayName) {
  const m = String(displayName || '').trim().match(TIER_RE);
  if (!m) return '';
  const tieredPrefix = m[1] ? 'tiered-' : '';
  return `${tieredPrefix}${normalizeTierToken(m[2])}`;
}

function slugifyDisplayName(displayName) {
  return String(displayName || '')
    .toLowerCase()
    .replace(/\(\s*(?:extra[\s-]+high|very[\s-]+high|xhigh)\s*\)/g, ' xhigh ')
    .replace(/[()[\]]/g, ' ')
    .trim()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Read an unsigned varint from a Buffer starting at offset.
 * @returns {{ value: bigint, next: number } | null}
 */
export function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length && pos - offset < 10) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos };
    }
    shift += 7n;
  }
  return null;
}

/**
 * Safely clamp a BigInt into a non-negative JS Number.
 */
function toSafeInt(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val !== 'bigint') return 0;
  if (val < 0n) return 0;
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(val);
}

/**
 * Decode a raw protobuf message buffer into a map of fieldNumber -> Array<{ wire, value }>.
 * @param {Uint8Array | Buffer} input
 * @returns {Map<number, Array<{ wire: number, value: bigint | Buffer }>>}
 */
export function decodeProtobufFields(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const fields = new Map();
  let offset = 0;

  while (offset < buf.length) {
    const keyRes = readVarint(buf, offset);
    if (!keyRes) break;
    offset = keyRes.next;
    const tag = Number(keyRes.value);
    const fieldNo = tag >>> 3;
    const wire = tag & 0x07;
    if (fieldNo <= 0) break;

    let value;
    if (wire === 0) {
      const vRes = readVarint(buf, offset);
      if (!vRes) break;
      value = vRes.value;
      offset = vRes.next;
    } else if (wire === 1) {
      if (offset + 8 > buf.length) break;
      value = buf.subarray(offset, offset + 8);
      offset += 8;
    } else if (wire === 2) {
      const lRes = readVarint(buf, offset);
      if (!lRes) break;
      const len = toSafeInt(lRes.value);
      offset = lRes.next;
      if (len < 0 || offset + len > buf.length) break;
      value = buf.subarray(offset, offset + len);
      offset += len;
    } else if (wire === 5) {
      if (offset + 4 > buf.length) break;
      value = buf.subarray(offset, offset + 4);
      offset += 4;
    } else {
      // Unsupported legacy/invalid wire types stop parsing safely.
      break;
    }

    if (!fields.has(fieldNo)) fields.set(fieldNo, []);
    fields.get(fieldNo).push({ wire, value });
  }

  return fields;
}

function getFirstVarint(fields, fieldNo, fallback = 0) {
  const entries = fields.get(fieldNo);
  if (!entries?.length) return fallback;
  const hit = entries.find((e) => e.wire === 0);
  return hit ? toSafeInt(hit.value) : fallback;
}

function getFirstBytes(fields, fieldNo) {
  const entries = fields.get(fieldNo);
  if (!entries?.length) return null;
  const hit = entries.find((e) => e.wire === 2);
  return hit ? hit.value : null;
}

function getFirstString(fields, fieldNo) {
  const raw = getFirstBytes(fields, fieldNo);
  if (!raw || !raw.length) return '';
  return raw.toString('utf8');
}

function decodePackedVarints(entries) {
  if (!entries?.length) return [];
  const out = [];
  for (const item of entries) {
    if (item.wire === 0) {
      out.push(toSafeInt(item.value));
    } else if (item.wire === 2) {
      const buf = item.value;
      let offset = 0;
      while (offset < buf.length) {
        const res = readVarint(buf, offset);
        if (!res) break;
        out.push(toSafeInt(res.value));
        offset = res.next;
      }
    }
  }
  return out;
}

function decodeTimestampMs(raw) {
  if (!raw?.length) return 0;
  const f = decodeProtobufFields(raw);
  const sec = getFirstVarint(f, 1, 0);
  const nanos = getFirstVarint(f, 2, 0);
  if (sec <= 0) return 0;
  return sec * 1000 + Math.floor(nanos / 1e6);
}

function decodeDurationMs(raw) {
  if (!raw?.length) return 0;
  const f = decodeProtobufFields(raw);
  const sec = getFirstVarint(f, 1, 0);
  const nanos = getFirstVarint(f, 2, 0);
  return sec * 1000 + Math.floor(nanos / 1e6);
}

/**
 * Decode a single `steps.metadata` protobuf buffer for timestamps.
 */
export function parseStepMetadata(blob) {
  if (!blob?.length) return { createdAtMs: 0, firstChunkAtMs: 0, completedAtMs: 0 };
  const fields = decodeProtobufFields(blob);
  return {
    createdAtMs: decodeTimestampMs(getFirstBytes(fields, 1)),
    firstChunkAtMs: decodeTimestampMs(getFirstBytes(fields, 6)),
    completedAtMs: decodeTimestampMs(getFirstBytes(fields, 7)),
  };
}

/**
 * Normalize model display name and identifier, preserving reasoning/effort tiers (e.g. high vs xhigh).
 */
export function resolveModelMeta(modelId, displayName, modelEnum) {
  const cleanId = String(modelId || '').trim();
  const cleanDisplay = String(displayName || '').trim();
  const mapped = MODEL_ENUM_FALLBACK[modelEnum] || null;
  const displayTier = extractTierSuffix(cleanDisplay);
  const tier = displayTier || mapped?.tier || '';

  if (cleanId) {
    let resolvedId = cleanId;
    if (tier && !ID_HAS_TIER_RE.test(cleanId)) {
      resolvedId = `${cleanId}-${tier}`;
    }
    let resolvedDisplay = cleanDisplay || mapped?.displayName || resolvedId;
    if (/-tiered-/i.test(resolvedId) && !/tiered/i.test(resolvedDisplay)) {
      resolvedDisplay = TIER_RE.test(resolvedDisplay)
        ? resolvedDisplay.replace(TIER_RE, (_, _p, lvl) => `(Tiered ${lvl})`)
        : `${resolvedDisplay} (Tiered)`;
    }
    return { modelId: resolvedId, displayName: resolvedDisplay };
  }

  if (cleanDisplay) {
    if (mapped && mapped.displayName.toLowerCase() === cleanDisplay.toLowerCase()) {
      return { modelId: mapped.modelId, displayName: cleanDisplay };
    }
    const slug = slugifyDisplayName(cleanDisplay) || (modelEnum > 0 ? `model-${modelEnum}` : 'unknown');
    return { modelId: slug, displayName: cleanDisplay };
  }

  if (mapped) return { modelId: mapped.modelId, displayName: mapped.displayName };
  if (modelEnum > 0) return { modelId: `model-${modelEnum}`, displayName: `Model #${modelEnum}` };
  return { modelId: 'unknown', displayName: 'Unknown' };
}

const CTX_CATEGORY_META = {
  1: { key: 'system_prompt', label: 'System Prompt', isOverhead: true, order: 1 },
  2: { key: 'tools', label: 'Tools', isOverhead: true, order: 2 },
  3: { key: 'rules', label: 'Rules', isOverhead: true, order: 3 },
  5: { key: 'skills', label: 'Skills', isOverhead: true, order: 4 },
  6: { key: 'subagents', label: 'Subagents', isOverhead: true, order: 5 },
  9: { key: 'plugins', label: 'Plugins', isOverhead: true, order: 6 },
  4: { key: 'mcp_tools', label: 'Mcp Tools', isOverhead: true, order: 7 },
  7: { key: 'messages', label: 'Chat Messages', isOverhead: false, order: 20 },
};

const MAX_BREAKDOWN_ITEMS = 16;
const MAX_MESSAGE_TOP_ITEMS = 6;

/**
 * Decode `contextWindowMetadata.tokenBreakdown` (g1[9][10][3]).
 * Only reads category names, step-type labels, and token counts (no raw message text).
 * @returns {object | null}
 */
export function parseContextBreakdown(breakdownRaw) {
  if (!breakdownRaw?.length) return null;
  const bd = decodeProtobufFields(breakdownRaw);
  const groupEntries = bd.get(1) || [];
  if (!groupEntries.length) return null;

  const groups = [];
  const seenKeys = new Set();
  let instructionsTokens = 0;
  let conversationTokens = 0;

  for (const entry of groupEntries) {
    if (entry.wire !== 2 || !entry.value?.length) continue;
    const gf = decodeProtobufFields(entry.value);
    const rawLabel = getFirstString(gf, 1).trim();
    const categoryId = getFirstVarint(gf, 2, 0);
    const bucketFlag = getFirstVarint(gf, 3, -1);
    let tokens = getFirstVarint(gf, 4, 0);

    const meta = CTX_CATEGORY_META[categoryId];
    const baseKey = meta?.key || slugifyDisplayName(rawLabel) || (categoryId > 0 ? `cat-${categoryId}` : 'other');
    let key = baseKey;
    if (seenKeys.has(key)) {
      let suffix = 2;
      while (seenKeys.has(`${baseKey}-${suffix}`)) suffix += 1;
      key = `${baseKey}-${suffix}`;
    }
    seenKeys.add(key);
    const label = rawLabel || meta?.label || (categoryId > 0 ? `Category ${categoryId}` : 'Other');
    const isOverhead = bucketFlag >= 0 ? bucketFlag > 0 : Boolean(meta?.isOverhead);
    const order = meta?.order ?? (isOverhead ? 10 : 25);

    const rawItems = [];
    for (const itemEntry of gf.get(5) || []) {
      if (itemEntry.wire !== 2 || !itemEntry.value?.length) continue;
      const cf = decodeProtobufFields(itemEntry.value);
      const itemName = getFirstString(cf, 1).trim();
      const itemTokens = getFirstVarint(cf, 3, 0);
      if (itemTokens <= 0) continue;
      rawItems.push({ name: itemName || 'item', tokens: itemTokens });
    }

    if (tokens <= 0) {
      tokens = rawItems.reduce((sum, it) => sum + it.tokens, 0);
    }
    if (tokens <= 0 && !rawItems.length) continue;

    let items = [];
    let typeGroups = [];
    let omittedCount = 0;
    let omittedTokens = 0;

    const isMessagesGroup =
      categoryId === 7 || baseKey === 'messages' || baseKey === 'chat-messages';
    if (isMessagesGroup && rawItems.length) {
      const byType = new Map();
      for (const it of rawItems) {
        const cleanType = it.name.replace(/^\d+:\s*/, '').trim() || 'OTHER';
        const prev = byType.get(cleanType);
        if (prev) {
          prev.tokens += it.tokens;
          prev.count += 1;
        } else {
          byType.set(cleanType, { name: cleanType, tokens: it.tokens, count: 1 });
        }
      }
      typeGroups = Array.from(byType.values()).sort((a, b) => b.tokens - a.tokens);
      const sorted = [...rawItems].sort((a, b) => b.tokens - a.tokens);
      items = sorted.slice(0, MAX_MESSAGE_TOP_ITEMS);
      if (sorted.length > MAX_MESSAGE_TOP_ITEMS) {
        const rest = sorted.slice(MAX_MESSAGE_TOP_ITEMS);
        omittedCount = rest.length;
        omittedTokens = rest.reduce((sum, it) => sum + it.tokens, 0);
      }
    } else if (rawItems.length) {
      const sorted = [...rawItems].sort((a, b) => b.tokens - a.tokens);
      items = sorted.slice(0, MAX_BREAKDOWN_ITEMS);
      if (sorted.length > MAX_BREAKDOWN_ITEMS) {
        const rest = sorted.slice(MAX_BREAKDOWN_ITEMS);
        omittedCount = rest.length;
        omittedTokens = rest.reduce((sum, it) => sum + it.tokens, 0);
      }
    }

    if (isOverhead) instructionsTokens += tokens;
    else conversationTokens += tokens;

    groups.push({
      key,
      label,
      categoryId,
      isOverhead,
      order,
      tokens,
      itemCount: rawItems.length,
      items,
      ...(typeGroups.length ? { typeGroups } : {}),
      ...(omittedCount > 0 ? { omittedCount, omittedTokens } : {}),
    });
  }

  if (!groups.length) return null;
  groups.sort((a, b) => a.order - b.order || b.tokens - a.tokens);

  const rawTotal = getFirstVarint(bd, 2, 0);
  const summed = instructionsTokens + conversationTokens;
  const totalTokens = rawTotal > 0 ? rawTotal : summed;

  return {
    totalTokens,
    instructionsTokens,
    conversationTokens,
    groups: groups.map(({ order: _order, ...rest }) => rest),
  };
}

function allocateScaledInts(values, targetTotal) {
  const safeTarget = Math.max(0, Math.round(Number(targetTotal || 0)));
  if (!values.length || safeTarget <= 0) return values.map(() => 0);
  const sum = values.reduce((acc, v) => acc + Math.max(0, Number(v || 0)), 0);
  if (sum <= 0) return values.map(() => 0);
  const factor = safeTarget / sum;
  const rows = values.map((v, idx) => {
    const exact = Math.max(0, Number(v || 0)) * factor;
    const floored = Math.floor(exact);
    return { idx, floored, frac: exact - floored };
  });
  let remainder = safeTarget - rows.reduce((acc, r) => acc + r.floored, 0);
  rows.sort((a, b) => b.frac - a.frac || a.idx - b.idx);
  for (let i = 0; i < rows.length && remainder > 0; i += 1) {
    rows[i].floored += 1;
    remainder -= 1;
  }
  const out = new Array(values.length);
  for (const r of rows) out[r.idx] = r.floored;
  return out;
}

/**
 * Proportionally normalize a local `tokenBreakdown` to match an API-measured total
 * (mirroring Antigravity's native Context Window display).
 */
export function scaleContextBreakdown(breakdown, targetTotal) {
  if (!breakdown?.groups?.length) return breakdown || null;
  const safeTarget = Math.max(0, Math.round(Number(targetTotal || 0)));
  if (safeTarget <= 0) return breakdown;
  const existingRawTotal = Number(breakdown.rawTotalTokens || 0);
  const rawTotal = existingRawTotal > 0 ? existingRawTotal : Number(breakdown.totalTokens || 0);
  const groupSum = breakdown.groups.reduce((acc, g) => acc + Math.max(0, Number(g?.tokens || 0)), 0);
  const baseTotal = groupSum > 0 ? groupSum : rawTotal;
  if (baseTotal <= 0) return breakdown;

  const rawGroupTokens = breakdown.groups.map((g) => Math.max(0, Number(g?.tokens || 0)));
  const scaledGroupTokens = allocateScaledInts(rawGroupTokens, safeTarget);

  let instructionsTokens = 0;
  let conversationTokens = 0;

  const groups = breakdown.groups.map((g, gi) => {
    const rawGTok = rawGroupTokens[gi];
    const scaledGTok = scaledGroupTokens[gi];
    if (g.isOverhead) instructionsTokens += scaledGTok;
    else conversationTokens += scaledGTok;

    const rawItems = Array.isArray(g.items) ? g.items : [];
    const hasOmitted = Number(g.omittedCount || 0) > 0 && Number(g.omittedTokens || 0) > 0;
    let items = rawItems;
    let omittedTokens = Number(g.omittedTokens || 0);
    if (rawItems.length && rawGTok > 0) {
      const partValues = rawItems.map((it) => Math.max(0, Number(it.tokens || 0)));
      if (hasOmitted) partValues.push(omittedTokens);
      const scaledParts = allocateScaledInts(partValues, scaledGTok);
      items = rawItems.map((it, idx) => ({ ...it, tokens: scaledParts[idx] }));
      if (hasOmitted) omittedTokens = scaledParts[scaledParts.length - 1];
    }

    let typeGroups = g.typeGroups;
    if (Array.isArray(g.typeGroups) && g.typeGroups.length && rawGTok > 0) {
      const scaledTypes = allocateScaledInts(
        g.typeGroups.map((tg) => Math.max(0, Number(tg.tokens || 0))),
        scaledGTok
      );
      typeGroups = g.typeGroups.map((tg, idx) => ({ ...tg, tokens: scaledTypes[idx] }));
    }

    return {
      ...g,
      tokens: scaledGTok,
      items,
      ...(Array.isArray(typeGroups) ? { typeGroups } : {}),
      ...(Number(g.omittedCount || 0) > 0 ? { omittedTokens } : {}),
    };
  });

  return {
    ...breakdown,
    totalTokens: safeTarget,
    rawTotalTokens: rawTotal > 0 ? rawTotal : baseTotal,
    instructionsTokens,
    conversationTokens,
    groups,
  };
}

/**
 * Decode `chatStartMetadata.contextWindowMetadata` (g1[9][10]) for context usage & limit.
 */
export function parseContextWindowMetadata(g1Fields, options = {}) {
  const includeBreakdown = Boolean(options?.includeBreakdown);
  const chatStartRaw = getFirstBytes(g1Fields, 9);
  if (!chatStartRaw) {
    return includeBreakdown
      ? { estimatedTokensUsed: 0, maxContextTokens: 0, contextBreakdown: null }
      : { estimatedTokensUsed: 0, maxContextTokens: 0 };
  }
  const chatStart = decodeProtobufFields(chatStartRaw);
  const ctxWinRaw = getFirstBytes(chatStart, 10);
  if (!ctxWinRaw) {
    return includeBreakdown
      ? { estimatedTokensUsed: 0, maxContextTokens: 0, contextBreakdown: null }
      : { estimatedTokensUsed: 0, maxContextTokens: 0 };
  }
  const ctxWin = decodeProtobufFields(ctxWinRaw);
  const result = {
    estimatedTokensUsed: getFirstVarint(ctxWin, 1, 0),
    maxContextTokens: getFirstVarint(ctxWin, 4, 0),
  };
  if (includeBreakdown) {
    result.contextBreakdown = parseContextBreakdown(getFirstBytes(ctxWin, 3));
  }
  return result;
}

/**
 * Decode context-window state from a `gen_metadata.data` blob (works even if usage is not yet populated).
 * @returns {object | null}
 */
export function parseGenContextSnapshot(blob, options = {}) {
  const includeBreakdown = options?.includeBreakdown !== false;
  if (!blob?.length) return null;
  const top = decodeProtobufFields(blob);
  const g1Raw = getFirstBytes(top, 1);
  if (!g1Raw) return null;

  const g1 = decodeProtobufFields(g1Raw);
  const stepIndices = decodePackedVarints(top.get(2));
  const modelEnum = getFirstVarint(g1, 3, 0);
  const { modelId, displayName } = resolveModelMeta(
    getFirstString(g1, 19),
    getFirstString(g1, 21),
    modelEnum
  );
  const { estimatedTokensUsed, maxContextTokens, contextBreakdown } = parseContextWindowMetadata(g1, {
    includeBreakdown,
  });

  const usageRaw = getFirstBytes(g1, 4);
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheWriteTokens = 0;
  let cacheReadTokens = 0;
  let thinkingTokens = 0;
  let responseTokens = 0;

  if (usageRaw) {
    const usage = decodeProtobufFields(usageRaw);
    inputTokens = getFirstVarint(usage, 2, 0);
    const rawOutputTokens = getFirstVarint(usage, 3, 0);
    cacheWriteTokens = getFirstVarint(usage, 4, 0);
    cacheReadTokens = getFirstVarint(usage, 5, 0);
    thinkingTokens = getFirstVarint(usage, 9, 0);
    responseTokens = getFirstVarint(usage, 10, 0);
    outputTokens =
      rawOutputTokens > 0
        ? rawOutputTokens
        : responseTokens + thinkingTokens;
  }

  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const nonThinkingOutput = responseTokens > 0 ? responseTokens : Math.max(0, outputTokens - thinkingTokens);

  return {
    stepIndices,
    modelEnum,
    modelId,
    displayName,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    thinkingTokens,
    responseTokens,
    promptTokens,
    nonThinkingOutput,
    estimatedTokensUsed,
    maxContextTokens,
    contextBreakdown,
  };
}

/**
 * Decode a single `gen_metadata.data` protobuf blob.
 * @returns {object | null}
 */
export function parseGenMetadataBlob(blob) {
  if (!blob?.length) return null;
  const top = decodeProtobufFields(blob);
  const g1Raw = getFirstBytes(top, 1);
  if (!g1Raw) return null;

  const g1 = decodeProtobufFields(g1Raw);
  const stepIndices = decodePackedVarints(top.get(2));
  const modelEnum = getFirstVarint(g1, 3, 0);
  const usageRaw = getFirstBytes(g1, 4);
  if (!usageRaw) return null;

  const usage = decodeProtobufFields(usageRaw);
  const inputTokens = getFirstVarint(usage, 2, 0);
  const rawOutputTokens = getFirstVarint(usage, 3, 0);
  const cacheWriteTokens = getFirstVarint(usage, 4, 0);
  const cacheReadTokens = getFirstVarint(usage, 5, 0);
  const apiProvider = getFirstVarint(usage, 6, 0);
  const messageId = getFirstString(usage, 7);
  const thinkingTokens = getFirstVarint(usage, 9, 0);
  const responseTokens = getFirstVarint(usage, 10, 0);
  const responseId = getFirstString(usage, 11);

  const outputTokens =
    rawOutputTokens > 0
      ? rawOutputTokens
      : responseTokens + thinkingTokens;

  const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;
  const ttftMs = decodeDurationMs(getFirstBytes(g1, 11));
  const streamingMs = decodeDurationMs(getFirstBytes(g1, 12));
  const { modelId, displayName } = resolveModelMeta(
    getFirstString(g1, 19),
    getFirstString(g1, 21),
    modelEnum
  );
  const { estimatedTokensUsed, maxContextTokens } = parseContextWindowMetadata(g1);

  return {
    stepIndices,
    modelEnum,
    modelId,
    displayName,
    apiProvider,
    messageId,
    responseId,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    thinkingTokens,
    responseTokens,
    totalTokens,
    estimatedTokensUsed,
    maxContextTokens,
    ttftMs,
    streamingMs,
  };
}

/**
 * Format a timestamp in local YYYY-MM-DD calendar day.
 */
export function toLocalDateKey(ms) {
  const date = new Date(ms || Date.now());
  if (Number.isNaN(date.getTime())) return 'unknown';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

function addToBucket(bucket, item, cost = null) {
  addCostToBucket(bucket, item, cost);
  bucket.inputTokens += item.inputTokens;
  bucket.outputTokens += item.outputTokens;
  bucket.cacheReadTokens += item.cacheReadTokens;
  bucket.cacheWriteTokens += item.cacheWriteTokens;
  bucket.thinkingTokens += item.thinkingTokens;
  bucket.totalTokens += item.totalTokens;
  bucket.generations += 1;
}

function addToTimelineBucket(map, key, fam, gen, cost) {
  if (!map[key]) map[key] = Object.create(null);
  if (!map[key][fam]) {
    map[key][fam] = {
      totalTokens: 0,
      nonCacheTokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      generations: 0,
      costUsd: 0,
      costTokens: 0,
    };
  }
  const b = map[key][fam];
  b.totalTokens += gen.totalTokens;
  b.nonCacheTokens += gen.inputTokens + gen.outputTokens;
  b.inputTokens += gen.inputTokens;
  b.cacheReadTokens += gen.cacheReadTokens;
  b.generations += 1;
  addCostToBucket(b, gen, cost);
}

function resolveStepTimestamp(stepIndices, stepTimeMap, fallbackMs) {
  let timestampMs = 0;
  let streamWallMs = 0;
  for (const stepIdx of stepIndices || []) {
    const meta = stepTimeMap.get(stepIdx);
    if (meta) {
      timestampMs = meta.completedAtMs || meta.createdAtMs || meta.firstChunkAtMs || timestampMs;
      if (meta.completedAtMs > 0 && meta.completedAtMs > meta.firstChunkAtMs) {
        streamWallMs = meta.completedAtMs - meta.firstChunkAtMs;
      }
      if (timestampMs > 0) break;
    }
  }
  return { timestampMs: timestampMs || fallbackMs, streamWallMs };
}

export function computeCacheHitRate(inputTokens, cacheReadTokens) {
  const inp = Number(inputTokens || 0);
  const cr = Number(cacheReadTokens || 0);
  const denom = inp + cr;
  return denom > 0 ? Number((cr / denom).toFixed(4)) : 0;
}

function formatLatestGeneration(gen) {
  if (!gen) return null;
  const tps =
    gen.genDurationMs >= 100
      ? Number(((gen.outputTokens * 1000) / gen.genDurationMs).toFixed(1))
      : 0;
  return {
    timestampMs: gen.timestampMs,
    modelId: gen.modelId,
    displayName: gen.displayName,
    inputTokens: gen.inputTokens,
    outputTokens: gen.outputTokens,
    cacheReadTokens: gen.cacheReadTokens,
    totalTokens: gen.totalTokens,
    cacheHitRate: computeCacheHitRate(gen.inputTokens, gen.cacheReadTokens),
    tps,
    ttftMs: gen.ttftMs,
  };
}

function buildContextFromRows(genRows, stepTimeMap, fallbackMs) {
  if (!genRows?.length) return null;

  let latestParsed = null;
  let latestUsageParsed = null;
  let fallbackMaxContext = 0;
  let latestBreakdown = null;

  const MAX_BREAKDOWN_LOOKBACK = 8;
  for (let i = genRows.length - 1; i >= 0; i--) {
    const checkBreakdown = !latestBreakdown && genRows.length - 1 - i < MAX_BREAKDOWN_LOOKBACK;
    const ctx = parseGenContextSnapshot(genRows[i].data, { includeBreakdown: checkBreakdown });
    if (!ctx) continue;
    if (!latestParsed) latestParsed = ctx;
    if (!fallbackMaxContext && ctx.maxContextTokens > 0) {
      fallbackMaxContext = ctx.maxContextTokens;
    }
    if (!latestBreakdown && ctx.contextBreakdown) {
      latestBreakdown = ctx.contextBreakdown;
    }
    if (!latestUsageParsed && ctx.promptTokens > 0) {
      latestUsageParsed = ctx;
    }
    const breakdownDone = Boolean(latestBreakdown) || genRows.length - 1 - i >= MAX_BREAKDOWN_LOOKBACK - 1;
    if (latestParsed && latestUsageParsed && fallbackMaxContext > 0 && breakdownDone) break;
  }

  const chosen = latestParsed?.promptTokens > 0
    ? latestParsed
    : latestParsed?.estimatedTokensUsed > 0
      ? latestParsed
      : latestUsageParsed || latestParsed;
  if (!chosen) return null;

  const maxContextTokens = chosen.maxContextTokens || fallbackMaxContext || 0;
  const { timestampMs } = resolveStepTimestamp(chosen.stepIndices, stepTimeMap, fallbackMs);

  let usedTokens = 0;
  let source = 'empty';
  if (chosen.promptTokens > 0) {
    usedTokens = chosen.promptTokens + chosen.nonThinkingOutput;
    source = 'usage';
  } else if (chosen.estimatedTokensUsed > 0) {
    usedTokens = chosen.estimatedTokensUsed;
    source = 'estimate';
  }

  const rawBreakdown = chosen.contextBreakdown || latestBreakdown || null;
  const contextBreakdown =
    usedTokens > 0 && rawBreakdown
      ? scaleContextBreakdown(rawBreakdown, usedTokens)
      : rawBreakdown;

  return {
    modelId: chosen.modelId,
    displayName: chosen.displayName,
    usedTokens,
    maxContextTokens,
    promptTokens: chosen.promptTokens,
    inputTokens: chosen.inputTokens,
    cacheReadTokens: chosen.cacheReadTokens,
    cacheWriteTokens: chosen.cacheWriteTokens,
    outputTokens: chosen.outputTokens,
    responseTokens: chosen.nonThinkingOutput,
    thinkingTokens: chosen.thinkingTokens,
    estimatedTokensUsed: chosen.estimatedTokensUsed,
    contextBreakdown,
    cacheHitRate: computeCacheHitRate(chosen.inputTokens, chosen.cacheReadTokens),
    source,
    timestampMs,
  };
}

/**
 * Scan one Antigravity conversation SQLite file using read-only mode.
 * Returns raw generation events plus conversation aggregate counters and context state.
 */
export function scanConversationDb(dbPath, summaryMeta = null) {
  const convId = path.basename(dbPath, '.db');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name)
    );
    let fallbackMs = summaryMeta?.lastModifiedMs || 0;
    if (!fallbackMs) {
      try {
        fallbackMs = Math.floor(fs.statSync(dbPath).mtimeMs);
      } catch {
        fallbackMs = Date.now();
      }
    }
    if (!tables.has('gen_metadata')) {
      return {
        convId,
        title: summaryMeta?.title || convId.slice(0, 8),
        lastModifiedMs: fallbackMs,
        generations: [],
        contextInfo: null,
      };
    }

    const stepTimeMap = new Map();
    if (tables.has('steps')) {
      const stepRows = db
        .prepare('SELECT idx, step_type, metadata FROM steps WHERE metadata IS NOT NULL')
        .all();
      for (const row of stepRows) {
        const meta = parseStepMetadata(row.metadata);
        const ts = meta.completedAtMs || meta.createdAtMs || meta.firstChunkAtMs;
        if (ts > 0 || meta.completedAtMs > 0) {
          stepTimeMap.set(row.idx, meta);
        }
      }
    }

    const genRows = db
      .prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC')
      .all();

    const generations = [];
    for (const row of genRows) {
      const parsed = parseGenMetadataBlob(row.data);
      if (!parsed || parsed.totalTokens <= 0) continue;

      const { timestampMs, streamWallMs } = resolveStepTimestamp(parsed.stepIndices, stepTimeMap, fallbackMs);

      const genDurationMs =
        parsed.streamingMs > parsed.ttftMs && parsed.streamingMs > 0
          ? parsed.streamingMs - parsed.ttftMs
          : parsed.streamingMs > 0
            ? parsed.streamingMs
            : streamWallMs;

      const dedupeKey =
        parsed.responseId ||
        parsed.messageId ||
        `${convId}:${row.idx}`;

      generations.push({
        dedupeKey,
        convId,
        genIdx: row.idx,
        timestampMs,
        dateKey: toLocalDateKey(timestampMs),
        modelId: parsed.modelId,
        displayName: parsed.displayName,
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        cacheReadTokens: parsed.cacheReadTokens,
        cacheWriteTokens: parsed.cacheWriteTokens,
        thinkingTokens: parsed.thinkingTokens,
        totalTokens: parsed.totalTokens,
        ttftMs: parsed.ttftMs,
        genDurationMs,
      });
    }

    const contextInfo = buildContextFromRows(genRows, stepTimeMap, fallbackMs);
    if (contextInfo) {
      contextInfo.latestGeneration = generations.length
        ? formatLatestGeneration(generations[generations.length - 1])
        : null;
      const convSeen = new Map();
      for (const gen of generations) {
        const existing = convSeen.get(gen.dedupeKey);
        if (!existing || gen.totalTokens > existing.totalTokens) {
          convSeen.set(gen.dedupeKey, gen);
        }
      }
      let sessionInputTokens = 0;
      let sessionCacheReadTokens = 0;
      for (const g of convSeen.values()) {
        sessionInputTokens += Number(g.inputTokens || 0);
        sessionCacheReadTokens += Number(g.cacheReadTokens || 0);
      }
      contextInfo.sessionInputTokens = sessionInputTokens;
      contextInfo.sessionCacheReadTokens = sessionCacheReadTokens;
      contextInfo.sessionCacheHitRate = computeCacheHitRate(sessionInputTokens, sessionCacheReadTokens);
      contextInfo.sessionGenerations = convSeen.size;
    }

    return {
      convId,
      title: summaryMeta?.title || convId.slice(0, 8),
      lastModifiedMs: contextInfo?.timestampMs && contextInfo.timestampMs > fallbackMs ? contextInfo.timestampMs : fallbackMs,
      generations,
      contextInfo,
    };
  } finally {
    db.close();
  }
}

/**
 * Load conversation titles & modification timestamps from conversation_summaries.db.
 */
export function loadConversationSummaries(summariesDbPath) {
  const out = new Map();
  if (!summariesDbPath || !fs.existsSync(summariesDbPath)) return out;
  let db;
  try {
    db = new DatabaseSync(summariesDbPath, { readOnly: true });
    const rows = db
      .prepare(
        'SELECT conversation_id, title, step_count, last_modified_time FROM conversation_summaries'
      )
      .all();
    for (const row of rows) {
      const ms = row.last_modified_time ? Date.parse(row.last_modified_time) : 0;
      out.set(row.conversation_id, {
        title: row.title || row.conversation_id.slice(0, 8),
        stepCount: Number(row.step_count || 0),
        lastModifiedMs: Number.isFinite(ms) ? ms : 0,
      });
    }
  } catch {
    // Graceful fallback if DB schema differs or is temporarily locked.
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return out;
}

/**
 * Local collector with incremental file signature caching (mtime + size + WAL mtime).
 */
export class LocalUsageCollector {
  constructor(paths, options = {}) {
    this.paths = paths;
    this.priceBook = options.priceBook || null;
    this.fileCache = new Map();
    this.conversationContexts = new Map();
    this.lastSnapshot = null;
    this.lastSummariesSig = '';
    this.lastSummariesMap = new Map();
    this.lastPriceBookVersion = 0;
    this.lastSnapshotCollectedAt = 0;
    this.dirty = true;
  }

  async loadSummariesCached() {
    const dbPath = this.paths.summariesDb;
    if (!dbPath || !fs.existsSync(dbPath)) {
      this.lastSummariesSig = '';
      this.lastSummariesMap = new Map();
      return this.lastSummariesMap;
    }
    try {
      const sig = await this.fileSignature(dbPath);
      if (sig === this.lastSummariesSig) {
        return this.lastSummariesMap;
      }
      this.lastSummariesMap = loadConversationSummaries(dbPath);
      this.lastSummariesSig = sig;
      return this.lastSummariesMap;
    } catch {
      return this.lastSummariesMap;
    }
  }

  async fileSignature(dbPath) {
    const st = await fsp.stat(dbPath);
    let walSig = '0:0';
    try {
      const wst = await fsp.stat(`${dbPath}-wal`);
      walSig = `${Math.floor(wst.mtimeMs)}:${wst.size}`;
    } catch {}
    return `${Math.floor(st.mtimeMs)}:${st.size}|${walSig}`;
  }

  isContextInfoCacheValid(contextInfo) {
    if (!contextInfo) return true;
    if (
      !('latestGeneration' in contextInfo) ||
      !('contextBreakdown' in contextInfo) ||
      !('thinkingTokens' in contextInfo)
    ) {
      return false;
    }
    const bd = contextInfo.contextBreakdown;
    const usedTokens = Number(contextInfo.usedTokens || 0);
    if (bd && usedTokens > 0) {
      if (typeof bd.rawTotalTokens !== 'number') return false;
      if (Number(bd.totalTokens || 0) !== usedTokens) return false;
      if (Number(bd.instructionsTokens || 0) + Number(bd.conversationTokens || 0) !== usedTokens) {
        return false;
      }
    }
    return true;
  }

  async getConversationContext(convId) {
    if (!convId || typeof convId !== 'string') return null;
    const cleanId = path.basename(convId.trim());
    if (!cleanId || cleanId !== convId.trim() || cleanId.includes('..')) return null;

    const convDir = this.paths.conversationsDir;
    if (convDir) {
      const dbPath = path.join(convDir, `${cleanId}.db`);
      if (fs.existsSync(dbPath)) {
        try {
          const sig = await this.fileSignature(dbPath);
          const cached = this.fileCache.get(dbPath);
          if (
            cached &&
            cached.sig === sig &&
            'contextInfo' in cached.data &&
            this.isContextInfoCacheValid(cached.data.contextInfo)
          ) {
            const entry = {
              conversationId: cached.data.convId,
              title: cached.data.title,
              lastModifiedMs: cached.data.lastModifiedMs,
              contextInfo: cached.data.contextInfo || null,
            };
            this.conversationContexts.set(cleanId, entry);
            return entry;
          }
          const summaries = await this.loadSummariesCached();
          const summaryMeta = summaries.get(cleanId) || null;
          const scanned = scanConversationDb(dbPath, summaryMeta);
          this.fileCache.set(dbPath, {
            sig,
            title: scanned.title,
            data: scanned,
          });
          this.dirty = true;
          const entry = {
            conversationId: scanned.convId,
            title: scanned.title,
            lastModifiedMs: scanned.lastModifiedMs,
            contextInfo: scanned.contextInfo || null,
          };
          this.conversationContexts.set(cleanId, entry);
          return entry;
        } catch {
          // Fall back to previously cached context entry if DB is transiently locked.
        }
      }
    }

    return this.conversationContexts.get(cleanId) || null;
  }

  listConversationContexts(limit = 15) {
    return Array.from(this.conversationContexts.values())
      .sort((a, b) => Number(b.lastModifiedMs || 0) - Number(a.lastModifiedMs || 0))
      .slice(0, limit);
  }

  async collect() {
    const convDir = this.paths.conversationsDir;
    const summaries = await this.loadSummariesCached();

    let entries = [];
    if (convDir && fs.existsSync(convDir)) {
      entries = (await fsp.readdir(convDir, { withFileTypes: true }))
        .filter((d) => d.isFile() && d.name.endsWith('.db'));
    }

    const activePaths = new Set();
    const convResults = [];
    let anyChanged = false;

    // Batch-stat DB signatures concurrently to avoid serial I/O latency across many conversations.
    const STAT_CONCURRENCY = 16;
    const sigByPath = new Map();
    for (let i = 0; i < entries.length; i += STAT_CONCURRENCY) {
      const batch = entries.slice(i, i + STAT_CONCURRENCY);
      await Promise.all(
        batch.map(async (entry) => {
          const fullPath = path.join(convDir, entry.name);
          try {
            sigByPath.set(fullPath, await this.fileSignature(fullPath));
          } catch {
            // Skip transiently unreadable DB.
          }
        })
      );
    }

    for (const entry of entries) {
      const fullPath = path.join(convDir, entry.name);
      activePaths.add(fullPath);
      const sig = sigByPath.get(fullPath);
      if (!sig) continue;
      const convId = path.basename(entry.name, '.db');
      const summaryMeta = summaries.get(convId) || null;

      try {
        const cached = this.fileCache.get(fullPath);
        if (
          cached &&
          cached.sig === sig &&
          cached.title === (summaryMeta?.title || cached.title) &&
          'contextInfo' in cached.data &&
          this.isContextInfoCacheValid(cached.data.contextInfo)
        ) {
          convResults.push(cached.data);
          continue;
        }
        anyChanged = true;
        const scanned = scanConversationDb(fullPath, summaryMeta);
        this.fileCache.set(fullPath, {
          sig,
          title: scanned.title,
          data: scanned,
        });
        convResults.push(scanned);
      } catch {
        // Skip transiently locked/corrupt DB without failing the entire device scan.
      }
    }

    for (const key of this.fileCache.keys()) {
      if (!activePaths.has(key)) {
        this.fileCache.delete(key);
        anyChanged = true;
      }
    }

    this.priceBook?.reloadIfChanged?.();
    const priceBookVersion = `${Number(this.priceBook?.state?.fetchedAt || 0)}:${this.priceBook?.state?.snapshots?.length || 0}`;
    const nowMs = Date.now();
    if (
      !anyChanged &&
      !this.dirty &&
      this.lastSnapshot &&
      priceBookVersion === this.lastPriceBookVersion &&
      nowMs - this.lastSnapshotCollectedAt < 60_000
    ) {
      return this.lastSnapshot;
    }
    this.dirty = false;
    this.lastPriceBookVersion = priceBookVersion;
    this.lastSnapshotCollectedAt = nowMs;

    // Deduplicate across all files on the same device using responseId / messageId / convId:genIdx.
    const seen = new Map();
    const convBuckets = new Map();
    const nextContexts = new Map();

    for (const conv of convResults) {
      convBuckets.set(conv.convId, {
        conversationId: conv.convId,
        title: conv.title,
        lastModifiedMs: conv.lastModifiedMs,
        modelId: conv.contextInfo?.modelId || '',
        displayName: conv.contextInfo?.displayName || '',
        contextUsedTokens: conv.contextInfo?.usedTokens || 0,
        maxContextTokens: conv.contextInfo?.maxContextTokens || 0,
        latestGeneration: conv.contextInfo?.latestGeneration
          ? {
              totalTokens: conv.contextInfo.latestGeneration.totalTokens,
              tps: conv.contextInfo.latestGeneration.tps,
              ttftMs: conv.contextInfo.latestGeneration.ttftMs,
              timestampMs: conv.contextInfo.latestGeneration.timestampMs,
            }
          : null,
        ...emptyBucket(),
      });
      nextContexts.set(conv.convId, {
        conversationId: conv.convId,
        title: conv.title,
        lastModifiedMs: conv.lastModifiedMs,
        contextInfo: conv.contextInfo || null,
      });

      for (const gen of conv.generations) {
        const existing = seen.get(gen.dedupeKey);
        // Keep the record with larger totalTokens if a retry updated the same responseId.
        if (!existing || gen.totalTokens > existing.gen.totalTokens) {
          seen.set(gen.dedupeKey, { gen, convId: conv.convId });
        }
      }
    }
    this.conversationContexts = nextContexts;

    const totals = emptyBucket();
    const byDate = Object.create(null);
    const byDateModel = Object.create(null);
    const byModel = Object.create(null);
    const bySlot = Object.create(null);
    const byMinute = Object.create(null);
    const bySlotModel = Object.create(null);
    const slotCutoffMs = Date.now() - TIMELINE_RETENTION_MS;
    let latestGen = null;

    for (const { gen, convId } of seen.values()) {
      // Compute-on-write: price each generation with the price in force when it happened.
      const cost = this.priceBook ? this.priceBook.costFor(gen) : null;
      addToBucket(totals, gen, cost);

      if (!byDate[gen.dateKey]) byDate[gen.dateKey] = emptyBucket();
      addToBucket(byDate[gen.dateKey], gen, cost);

      if (!byDateModel[gen.dateKey]) byDateModel[gen.dateKey] = Object.create(null);
      if (!byDateModel[gen.dateKey][gen.modelId]) {
        byDateModel[gen.dateKey][gen.modelId] = emptyBucket();
      }
      addToBucket(byDateModel[gen.dateKey][gen.modelId], gen, cost);

      if (gen.timestampMs >= slotCutoffMs) {
        const slotKey = String(Math.floor(gen.timestampMs / SLOT_MS));
        const minKey = String(Math.floor(gen.timestampMs / MINUTE_MS));
        const fam = classifyModelFamily(gen.modelId, gen.displayName);
        addToTimelineBucket(bySlot, slotKey, fam, gen, cost);
        addToTimelineBucket(byMinute, minKey, fam, gen, cost);

        if (!bySlotModel[slotKey]) bySlotModel[slotKey] = Object.create(null);
        if (!bySlotModel[slotKey][gen.modelId]) {
          bySlotModel[slotKey][gen.modelId] = emptyBucket();
        }
        addToBucket(bySlotModel[slotKey][gen.modelId], gen, cost);
      }

      if (!byModel[gen.modelId]) {
        byModel[gen.modelId] = {
          modelId: gen.modelId,
          displayName: gen.displayName,
          ...emptyBucket(),
        };
      }
      addToBucket(byModel[gen.modelId], gen, cost);

      const cb = convBuckets.get(convId);
      if (cb) {
        addToBucket(cb, gen, cost);
        if (gen.timestampMs > cb.lastModifiedMs) cb.lastModifiedMs = gen.timestampMs;
      }

      if (!latestGen || gen.timestampMs >= latestGen.timestampMs) {
        latestGen = gen;
      }
    }

    const recentConversations = Array.from(convBuckets.values())
      .filter((c) => c.totalTokens > 0)
      .sort((a, b) => b.lastModifiedMs - a.lastModifiedMs)
      .slice(0, 12);

    const cacheDenom = totals.inputTokens + totals.cacheReadTokens;
    const cacheHitRate = cacheDenom > 0 ? Number((totals.cacheReadTokens / cacheDenom).toFixed(4)) : 0;

    const snapshot = {
      collectedAt: Date.now(),
      conversationCount: convResults.filter((c) => c.generations.length > 0).length,
      totals: {
        ...totals,
        cacheHitRate,
      },
      latestGeneration: formatLatestGeneration(latestGen),
      byDate,
      byDateModel,
      byModel,
      bySlot,
      byMinute,
      bySlotModel,
      recentConversations,
    };

    this.lastSnapshot = snapshot;
    return snapshot;
  }
}
