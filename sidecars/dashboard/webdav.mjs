import crypto from 'node:crypto';
import { MAX_PEER_SNAPSHOT_BYTES, sanitizePeerSnapshot } from './snapshot-sanitizer.mjs';

export const DEFAULT_WEBDAV_REMOTE_PATH = '/agy-sync-dashboard';
const REQUEST_TIMEOUT_MS = 12_000;
const DEFAULT_UPLOAD_KEEPALIVE_MS = 60 * 60_000;
const MAX_PUBLIC_KEY_BYTES = 64 * 1024;
const MAX_PROPFIND_BYTES = 4 * 1024 * 1024;

export function isRateLimitedStatus(status) {
  return status === 429 || status === 503;
}

export function parseRetryAfterMs(headers) {
  const raw = headers && typeof headers.get === 'function' ? headers.get('retry-after') : null;
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.min(600_000, secs * 1000) : null;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(600_000, dateMs - Date.now()));
  }
  return null;
}

export function computeSnapshotContentHash(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const stable = {
    ...snapshot,
    updatedAt: 0,
    local: snapshot.local && typeof snapshot.local === 'object' ? { ...snapshot.local, collectedAt: 0 } : snapshot.local,
  };
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

/**
 * Decode common XML entities returned inside WebDAV PROPFIND responses.
 */
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Normalize WebDAV configuration fields without altering credential characters.
 * `password` is the in-memory plaintext (never written to disk by sync.mjs);
 * `passwordRef` points at the OS credential store.
 */
export function normalizeWebDavConfig(raw = {}) {
  const url = String(raw?.url || '').trim().replace(/\/+$/, '');
  let remotePath = String(raw?.remotePath || DEFAULT_WEBDAV_REMOTE_PATH).trim();
  if (!remotePath) remotePath = DEFAULT_WEBDAV_REMOTE_PATH;
  remotePath = '/' + remotePath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (remotePath === '/') remotePath = DEFAULT_WEBDAV_REMOTE_PATH;

  const username = String(raw?.username || '').trim();
  const password = typeof raw?.password === 'string' ? raw.password : '';

  return {
    url,
    remotePath,
    username,
    password,
    passwordRef: String(raw?.passwordRef || '').trim(),
    passwordStore: String(raw?.passwordStore || '').trim(),
    encryption: raw?.encryption === 'off' ? 'off' : 'auto',
  };
}

/**
 * Return a client-safe view of WebDAV settings without exposing the password.
 */
export function redactWebDavConfig(raw = {}) {
  const norm = normalizeWebDavConfig(raw);
  return {
    url: norm.url,
    remotePath: norm.remotePath,
    username: norm.username,
    hasPassword: Boolean(norm.password || norm.passwordRef),
    passwordStore: norm.passwordStore,
    encryption: norm.encryption,
  };
}

/**
 * Build remote collection URLs from WebDAV base URL and remotePath.
 */
export function buildWebDavUrls(rawConfig) {
  const cfg = normalizeWebDavConfig(rawConfig);
  if (!cfg.url) {
    throw new Error('WebDAV server URL is required');
  }
  const parsed = new URL(cfg.url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WebDAV URL must use http:// or https://');
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  const segments = cfg.remotePath
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s));

  const rootUrl = `${parsed.origin}${basePath}`;
  const appSegments = [...segments];
  const devicesSegments = [...segments, 'devices'];

  return {
    cfg,
    origin: parsed.origin,
    basePath,
    segmentUrls: [
      ...appSegments.map((_, idx) => `${rootUrl}/${appSegments.slice(0, idx + 1).join('/')}/`),
      `${rootUrl}/${devicesSegments.join('/')}/`,
    ],
    devicesDirUrl: `${rootUrl}/${devicesSegments.join('/')}/`,
    snapshotUrl: (deviceId) => `${rootUrl}/${devicesSegments.join('/')}/${encodeURIComponent(deviceId)}.json`,
    publicKeyUrl: (deviceId) => `${rootUrl}/${devicesSegments.join('/')}/${encodeURIComponent(deviceId)}.pub`,
    fileUrl: (fileName) => `${rootUrl}/${devicesSegments.join('/')}/${encodeURIComponent(fileName)}`,
  };
}

/**
 * Parse WebDAV PROPFIND XML (namespace-agnostic) into file metadata entries.
 * Extensions default to .json to keep the public helper backward compatible.
 */
export function parsePropfindXml(xmlText, options = {}) {
  const extensions = Array.isArray(options.extensions) && options.extensions.length > 0 ? options.extensions : ['.json'];
  const responses = [];
  const blockRegex = /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let match;

  while ((match = blockRegex.exec(String(xmlText || ''))) !== null) {
    const block = match[1];
    const hrefMatch = block.match(/<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i);
    if (!hrefMatch) continue;

    const rawHref = decodeXmlEntities(hrefMatch[1].trim());
    const isCollection = /<(?:[a-zA-Z0-9_-]+:)?collection\b[^>]*\/?>/i.test(block);
    if (isCollection || rawHref.endsWith('/')) continue;

    const cleanHref = rawHref.split('?')[0].split('#')[0];
    const rawName = cleanHref.split('/').filter(Boolean).pop() || '';
    let name = rawName;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      // Keep raw segment if server already unescaped invalid sequences.
    }

    if (!name || name.startsWith('.') || name.endsWith('.tmp')) continue;
    const lowerName = name.toLowerCase();
    if (!extensions.some((ext) => lowerName.endsWith(String(ext).toLowerCase()))) continue;

    const etagMatch = block.match(/<(?:[a-zA-Z0-9_-]+:)?getetag\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getetag>/i);
    const modMatch = block.match(/<(?:[a-zA-Z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getlastmodified>/i);

    responses.push({
      name,
      href: rawHref,
      kind: lowerName.endsWith('.pub') ? 'public-key' : 'snapshot',
      etag: etagMatch ? decodeXmlEntities(etagMatch[1].trim()) : '',
      lastModified: modMatch ? decodeXmlEntities(modMatch[1].trim()) : '',
      isConflict: lowerName.includes('sync-conflict'),
    });
  }

  return responses;
}

async function readTextLimited(res, maxBytes) {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Response too large');
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('Response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getetag/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>`;

/**
 * Dependency-free WebDAV sync client built on Node's built-in fetch().
 */
export class WebDavSyncClient {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.ensuredKey = null;
    this.peerCache = new Map();
    this.publicKeyCache = new Map();
    this.publishedPublicKeys = new Set();
    this.lastUploadByTarget = new Map();
  }

  hydratePeerCache(urls, snapshots, versionTags) {
    if (!urls || !Array.isArray(snapshots)) return;
    for (const snapshot of snapshots) {
      if (!snapshot?.deviceId) continue;
      const name = `${snapshot.deviceId}.json`;
      const versionTag = versionTags?.[name];
      if (!versionTag) continue;
      this.peerCache.set(urls.fileUrl(name), { versionTag, snapshot });
    }
  }

  buildAuthHeader(cfg) {
    if (!cfg.username && !cfg.password) return {};
    const token = Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64');
    return { Authorization: `Basic ${token}` };
  }

  async send(url, { method = 'GET', headers = {}, body = undefined } = {}, cfg) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchImpl(url, {
        method,
        headers: {
          ...this.buildAuthHeader(cfg),
          ...headers,
        },
        body,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  formatHttpError(status, stage) {
    if (status === 401 || status === 403) {
      return `WebDAV ${stage} rejected (HTTP ${status}): check username/app password or permissions`;
    }
    if (isRateLimitedStatus(status)) {
      return `WebDAV ${stage} rate-limited (HTTP ${status})`;
    }
    return `WebDAV ${stage} failed (HTTP ${status})`;
  }

  createHttpError(res, stage) {
    const err = new Error(this.formatHttpError(res.status, stage));
    err.status = res.status;
    if (isRateLimitedStatus(res.status)) {
      err.isRateLimit = true;
      err.retryAfterMs = parseRetryAfterMs(res.headers);
    }
    if (res.status === 412) err.isConflict = true;
    return err;
  }

  async ensureDevicesDir(rawConfig, force = false) {
    const urls = buildWebDavUrls(rawConfig);
    const cacheKey = `${urls.cfg.url}|${urls.cfg.remotePath}|${urls.cfg.username}`;
    if (!force && this.ensuredKey === cacheKey) return urls;

    // Fast path: check if target devices/ collection already exists before creating parents.
    const probe = await this.send(
      urls.devicesDirUrl,
      {
        method: 'PROPFIND',
        headers: {
          Depth: '0',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_BODY,
      },
      urls.cfg
    );

    if (probe.status === 207 || probe.status === 200) {
      this.ensuredKey = cacheKey;
      return urls;
    }
    if (probe.status === 401 || probe.status === 403 || isRateLimitedStatus(probe.status) || probe.status >= 500) {
      throw this.createHttpError(probe, probe.status === 401 || probe.status === 403 ? 'auth' : 'PROPFIND');
    }

    for (const segUrl of urls.segmentUrls) {
      const res = await this.send(segUrl, { method: 'MKCOL' }, urls.cfg);
      if (res.status === 201 || res.status === 200 || res.status === 204 || res.status === 405 || res.status === 301) {
        continue;
      }
      if (res.status === 401 || res.status === 403 || isRateLimitedStatus(res.status) || res.status >= 500) {
        throw this.createHttpError(res, 'MKCOL');
      }
      // Some servers return 403/409/500 on existing collections; confirm with PROPFIND Depth 0.
      const check = await this.send(
        segUrl,
        {
          method: 'PROPFIND',
          headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
          body: PROPFIND_BODY,
        },
        urls.cfg
      );
      if (isRateLimitedStatus(check.status) || check.status >= 500) {
        throw this.createHttpError(check, 'PROPFIND');
      }
      if (check.status !== 207 && check.status !== 200) {
        throw this.createHttpError(res, 'MKCOL');
      }
    }

    this.ensuredKey = cacheKey;
    return urls;
  }

  async listRemoteDeviceFiles(rawConfig) {
    const urls = await this.ensureDevicesDir(rawConfig);
    const res = await this.send(
      urls.devicesDirUrl,
      {
        method: 'PROPFIND',
        headers: {
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        body: PROPFIND_BODY,
      },
      urls.cfg
    );

    if (res.status !== 207 && res.status !== 200) {
      throw this.createHttpError(res, 'PROPFIND');
    }

    const xml = await readTextLimited(res, MAX_PROPFIND_BYTES);
    const entries = parsePropfindXml(xml, { extensions: ['.json', '.pub'] });
    const conflictFiles = entries.filter((e) => e.isConflict).map((e) => e.name);
    const files = entries.filter((e) => !e.isConflict && e.kind === 'snapshot');
    const pubFiles = entries.filter((e) => !e.isConflict && e.kind === 'public-key');
    return { urls, files, pubFiles, conflictFiles };
  }

  async uploadPublicKey(rawConfig, keyDoc) {
    const urls = await this.ensureDevicesDir(rawConfig);
    const deviceId = String(keyDoc?.deviceId || '').trim();
    const publicKey = String(keyDoc?.publicKey || '').trim();
    if (!deviceId || !publicKey) throw new Error('Invalid public key document');
    const cacheKey = `${urls.cfg.url}|${urls.cfg.remotePath}|${deviceId}|${publicKey}`;
    if (this.publishedPublicKeys.has(cacheKey)) return { skipped: true, url: urls.publicKeyUrl(deviceId) };

    const payload = JSON.stringify(
      {
        v: 1,
        deviceId,
        publicKey,
        ...(keyDoc.instanceId ? { instanceId: String(keyDoc.instanceId) } : {}),
        updatedAt: Date.now(),
      },
      null,
      2
    ) + '\n';
    const res = await this.send(
      urls.publicKeyUrl(deviceId),
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: payload,
      },
      urls.cfg
    );
    if (!res.ok && res.status !== 201 && res.status !== 204) {
      throw this.createHttpError(res, 'PUT public key');
    }
    this.publishedPublicKeys.add(cacheKey);
    return { skipped: false, url: urls.publicKeyUrl(deviceId) };
  }

  async fetchPeerPublicKeys(rawConfig, listing = null) {
    const resolved = listing || (await this.listRemoteDeviceFiles(rawConfig));
    const out = [];
    for (const entry of (resolved.pubFiles || []).slice(0, 64)) {
      const deviceIdFromName = entry.name.replace(/\.pub$/i, '');
      const fileUrl = resolved.urls.publicKeyUrl(deviceIdFromName);
      const versionTag = entry.etag || entry.lastModified || '';
      const cached = this.publicKeyCache.get(fileUrl);
      if (cached && versionTag && cached.versionTag === versionTag) {
        out.push(cached.keyDoc);
        continue;
      }
      try {
        const res = await this.send(fileUrl, { method: 'GET' }, resolved.urls.cfg);
        if (!res.ok) continue;
        const text = await readTextLimited(res, MAX_PUBLIC_KEY_BYTES);
        const parsed = JSON.parse(text);
        if (!parsed || parsed.v !== 1) continue;
        const deviceId = String(parsed.deviceId || '').trim();
        if (!deviceId || deviceIdFromName !== deviceId) continue;
        if (typeof parsed.publicKey !== 'string') continue;
        const keyDoc = {
          deviceId,
          publicKey: parsed.publicKey,
          instanceId: typeof parsed.instanceId === 'string' ? parsed.instanceId : '',
          updatedAt: Number(parsed.updatedAt || 0),
        };
        if (versionTag) this.publicKeyCache.set(fileUrl, { versionTag, keyDoc });
        out.push(keyDoc);
      } catch {
        // A broken public key only means we cannot address that peer yet.
      }
    }
    return out;
  }

  async fetchSnapshotAt(rawConfig, targetUrl, options = {}) {
    const urls = buildWebDavUrls(rawConfig);
    const res = await this.send(targetUrl, { method: 'GET' }, urls.cfg);
    if (res.status === 404) return { ok: false, notFound: true };
    if (!res.ok) return { ok: false, status: res.status, error: this.formatHttpError(res.status, 'GET') };
    const text = await readTextLimited(res, MAX_PEER_SNAPSHOT_BYTES);
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, error: 'Invalid JSON' };
    }
    try {
      const snapshot = options.decodeSnapshot
        ? await options.decodeSnapshot(raw, { name: String(targetUrl).split('/').pop() })
        : sanitizePeerSnapshot(raw);
      if (!snapshot) return { ok: false, error: 'Invalid peer snapshot' };
      return { ok: true, snapshot, etag: res.headers.get('etag') || '' };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  async fetchPeerSnapshots(rawConfig, currentDeviceId, options = {}) {
    const listing = options.listing || (await this.listRemoteDeviceFiles(rawConfig));
    const { urls, files, conflictFiles } = listing;
    const selfFile = `${currentDeviceId}.json`;
    const peerEntries = files.filter((f) => f.name !== selfFile);

    const peerSnapshots = [];
    const invalidPeers = [];
    const versionTags = Object.create(null);
    let bytesIn = 0;
    const concurrency = 4;
    for (let i = 0; i < peerEntries.length; i += concurrency) {
      const batch = peerEntries.slice(i, i + concurrency);
      const loaded = await Promise.all(
        batch.map(async (entry) => {
          const fileUrl = urls.fileUrl(entry.name);
          const versionTag = entry.etag || entry.lastModified || '';
          const cached = this.peerCache.get(fileUrl);
          if (cached && versionTag && cached.versionTag === versionTag) {
            versionTags[entry.name] = versionTag;
            return cached.snapshot;
          }

          const res = await this.send(fileUrl, { method: 'GET' }, urls.cfg);
          if (!res.ok) return null;
          try {
            const text = await readTextLimited(res, MAX_PEER_SNAPSHOT_BYTES);
            bytesIn += Buffer.byteLength(text, 'utf8');
            const parsed = JSON.parse(text);
            const snapshot = options.decodeSnapshot
              ? await options.decodeSnapshot(parsed, entry)
              : sanitizePeerSnapshot(parsed);
            if (snapshot === undefined) return null;
            if (!snapshot) {
              invalidPeers.push({ name: entry.name, reason: 'invalid snapshot' });
              return null;
            }
            if (versionTag) {
              this.peerCache.set(fileUrl, { versionTag, snapshot });
              versionTags[entry.name] = versionTag;
            }
            return snapshot;
          } catch (err) {
            invalidPeers.push({ name: entry.name, reason: err?.message || String(err) });
            return null;
          }
        })
      );

      for (const snap of loaded) {
        if (snap) peerSnapshots.push(snap);
      }
    }

    return {
      peerSnapshots,
      conflictFiles,
      invalidPeers,
      bytesIn,
      versionTags,
      remoteDirUrl: urls.devicesDirUrl,
      listing,
    };
  }

  async getTargetEtag(targetUrl, cfg) {
    try {
      const head = await this.send(targetUrl, { method: 'HEAD' }, cfg);
      if (head.status === 404) return { exists: false, etag: '' };
      if (head.ok) {
        const etag = head.headers.get('etag') || '';
        return { exists: true, etag };
      }
    } catch {
      // Fall through to PROPFIND; PUT will surface the real error.
    }
    try {
      const prop = await this.send(
        targetUrl,
        {
          method: 'PROPFIND',
          headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
          body: PROPFIND_BODY,
        },
        cfg
      );
      if (prop.status === 207 || prop.status === 200) {
        const xml = await readTextLimited(prop, MAX_PROPFIND_BYTES);
        const entries = parsePropfindXml(xml, { extensions: ['.json'] });
        return { exists: true, etag: entries[0]?.etag || '' };
      }
    } catch {}
    return { exists: null, etag: '' };
  }

  async uploadSnapshot(rawConfig, snapshot, options = {}) {
    const urls = await this.ensureDevicesDir(rawConfig);
    const targetUrl = urls.snapshotUrl(snapshot.deviceId);
    const encoded = options.encodeSnapshot
      ? await options.encodeSnapshot(snapshot)
      : { payload: JSON.stringify(snapshot, null, 2) + '\n', hash: computeSnapshotContentHash(snapshot), encrypted: false };
    const payload = String(encoded.payload || '');
    const contentHash = options.contentHash || encoded.hash || computeSnapshotContentHash(snapshot);
    const prev = this.lastUploadByTarget.get(targetUrl);
    const lastHash = options.lastUploadHash || prev?.hash || '';
    const lastUploadedAt = Number(options.lastUploadAt || prev?.uploadedAt || 0);
    const keepaliveMs = Number(options.keepaliveMs || DEFAULT_UPLOAD_KEEPALIVE_MS);
    if (
      !options.forceUpload &&
      contentHash &&
      lastHash === contentHash &&
      lastUploadedAt > 0 &&
      Date.now() - lastUploadedAt < keepaliveMs
    ) {
      return { url: targetUrl, hash: contentHash, skipped: true, bytes: 0, encrypted: Boolean(encoded.encrypted) };
    }

    const headers = {
      'Content-Type': encoded.contentType || 'application/json; charset=utf-8',
    };
    const target = await this.getTargetEtag(targetUrl, urls.cfg);
    const strongEtag = target.etag && !String(target.etag).startsWith('W/') ? target.etag : '';
    if (strongEtag) headers['If-Match'] = strongEtag;
    else if (target.exists === false) headers['If-None-Match'] = '*';

    const sendPut = async (extraHeaders) =>
      this.send(
        targetUrl,
        {
          method: 'PUT',
          headers: { ...headers, ...extraHeaders },
          body: payload,
        },
        urls.cfg
      );

    let res = await sendPut({});

    if (res.status === 404 || res.status === 409) {
      this.ensuredKey = null;
      await this.ensureDevicesDir(rawConfig, true);
      res = await sendPut({});
    }

    if (res.status === 412 && typeof options.onPreconditionFailed === 'function') {
      const decision = await options.onPreconditionFailed({
        targetUrl,
        rawConfig,
        payload,
        contentHash,
      });
      if (decision?.skip) {
        return {
          url: targetUrl,
          hash: contentHash,
          skipped: true,
          conflict: true,
          bytes: 0,
          encrypted: Boolean(encoded.encrypted),
        };
      }
      if (decision?.retry && decision?.etag && !String(decision.etag).startsWith('W/')) {
        const retryHeaders = { ...headers, 'If-Match': decision.etag };
        delete retryHeaders['If-None-Match'];
        res = await this.send(
          targetUrl,
          {
            method: 'PUT',
            headers: retryHeaders,
            body: payload,
          },
          urls.cfg
        );
      }
    }

    if (!res.ok && res.status !== 201 && res.status !== 204) {
      const err = this.createHttpError(res, 'PUT');
      err.bytes = Buffer.byteLength(payload, 'utf8');
      throw err;
    }

    const uploadedAt = Date.now();
    this.lastUploadByTarget.set(targetUrl, { hash: contentHash, uploadedAt });
    return {
      url: targetUrl,
      hash: contentHash,
      skipped: false,
      bytes: Buffer.byteLength(payload, 'utf8'),
      encrypted: Boolean(encoded.encrypted),
      etag: res.headers.get('etag') || '',
    };
  }

  async testConnection(rawConfig) {
    const start = Date.now();
    const { urls, files, pubFiles, conflictFiles } = await this.listRemoteDeviceFiles(rawConfig);
    return {
      ok: true,
      latencyMs: Date.now() - start,
      remoteDirUrl: urls.devicesDirUrl,
      deviceFiles: files.map((f) => f.name),
      publicKeyFiles: pubFiles.map((f) => f.name),
      conflictFiles,
    };
  }
}
