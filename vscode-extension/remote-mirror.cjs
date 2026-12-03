'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const FILE_TYPE_FILE = 1;
const FILE_TYPE_DIRECTORY = 2;

function sanitizeSlug(raw) {
  return (
    String(raw || 'device')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'device'
  );
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 6);
}

function isRemoteWorkspaceHost(env = {}) {
  const remoteName = String(env?.remoteName || '').trim();
  if (!remoteName) return false;
  const kind = env?.extensionKind;
  return kind === 2 || kind === 'workspace' || kind === 'Workspace';
}

function isDirType(type) {
  return (Number(type || 0) & FILE_TYPE_DIRECTORY) !== 0;
}

function isFileType(type) {
  const n = Number(type || 0);
  return (n & FILE_TYPE_FILE) !== 0 || (!isDirType(n) && n !== 0);
}

function parseHostInfoFromAuthority(authority) {
  const raw = String(authority || '').trim();
  if (!raw) return { kind: '', hostAlias: '', user: '' };
  const plusIdx = raw.indexOf('+');
  const kind = plusIdx >= 0 ? raw.slice(0, plusIdx) : '';
  const target = plusIdx >= 0 ? raw.slice(plusIdx + 1) : raw;

  if (/^[0-9a-fA-F]{8,}$/.test(target) && target.length % 2 === 0) {
    try {
      const decoded = Buffer.from(target, 'hex').toString('utf8');
      const parsed = JSON.parse(decoded);
      if (parsed && typeof parsed === 'object') {
        const hostAlias = String(parsed.hostName || parsed.host || '').trim();
        const user = String(parsed.user || '').trim();
        if (hostAlias) return { kind, hostAlias, user };
      }
    } catch {
      // Fall through to plain-text authority parsing.
    }
  }

  let decodedTarget = target;
  try {
    decodedTarget = decodeURIComponent(target);
  } catch {}

  const atIdx = decodedTarget.indexOf('@');
  if (atIdx > 0) {
    return {
      kind,
      user: decodedTarget.slice(0, atIdx).trim(),
      hostAlias: decodedTarget.slice(atIdx + 1).trim(),
    };
  }
  return { kind, user: '', hostAlias: decodedTarget.trim() };
}

function parseSshConfigUser(hostAlias, sshConfigText) {
  if (!hostAlias || !sshConfigText) return '';
  const blocks = [];
  let current = null;

  for (const rawLine of String(sshConfigText).split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z0-9_-]+)\s+(.+)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'host') {
      current = { patterns: val.split(/\s+/).filter(Boolean), user: '' };
      blocks.push(current);
    } else if (key === 'user' && current && !current.user) {
      current.user = val.replace(/^["']|["']$/g, '');
    }
  }

  const matchesPattern = (pattern, host) => {
    if (!pattern || pattern.startsWith('!')) return false;
    const regexStr =
      '^' +
      pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.') +
      '$';
    return new RegExp(regexStr).test(host);
  };

  for (const b of blocks) {
    if (b.user && b.patterns.some((p) => p === hostAlias)) return b.user;
  }
  for (const b of blocks) {
    if (b.user && b.patterns.some((p) => matchesPattern(p, hostAlias))) return b.user;
  }
  return '';
}

function readLocalSshUser(hostAlias, homeDir = os.homedir()) {
  if (!hostAlias || !homeDir) return '';
  try {
    const cfgPath = path.join(homeDir, '.ssh', 'config');
    if (!fs.existsSync(cfgPath)) return '';
    return parseSshConfigUser(hostAlias, fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    return '';
  }
}

function extractHomeFromUriPath(uriPath) {
  const p = String(uriPath || '').replace(/\\/g, '/');
  let m = p.match(/^(\/home\/[^/]+)(?:\/|$)/);
  if (m) return m[1];
  m = p.match(/^(\/Users\/[^/]+)(?:\/|$)/);
  if (m) return m[1];
  m = p.match(/^(\/root)(?:\/|$)/);
  if (m) return m[1];
  m = p.match(/^(\/[A-Za-z]:\/Users\/[^/]+)(?:\/|$)/);
  if (m) return m[1];
  return '';
}

function collectRemoteWorkspaceUris(vscodeApi) {
  const uris = [];
  const pushUri = (u) => {
    if (u && u.scheme === 'vscode-remote' && u.authority) uris.push(u);
  };

  for (const folder of vscodeApi?.workspace?.workspaceFolders || []) {
    pushUri(folder?.uri);
  }
  pushUri(vscodeApi?.workspace?.workspaceFile);
  pushUri(vscodeApi?.window?.activeTextEditor?.document?.uri);
  for (const doc of vscodeApi?.workspace?.textDocuments || []) {
    pushUri(doc?.uri);
  }
  for (const group of vscodeApi?.window?.tabGroups?.all || []) {
    for (const tab of group?.tabs || []) {
      pushUri(tab?.input?.uri);
    }
  }
  return uris;
}

function detectRemoteTarget(vscodeApi) {
  const env = vscodeApi?.env || {};
  const remoteName = String(env.remoteName || '').trim();
  if (!remoteName || isRemoteWorkspaceHost(env)) return null;

  const sampleUris = collectRemoteWorkspaceUris(vscodeApi);
  const authority =
    sampleUris[0]?.authority ||
    (typeof env.remoteAuthority === 'string' ? env.remoteAuthority.trim() : '');
  if (!authority) return null;

  const hostInfo = parseHostInfoFromAuthority(authority);
  return {
    remoteName,
    authority,
    hostAlias: hostInfo.hostAlias || authority,
    user: hostInfo.user,
    sampleUris,
  };
}

function makeRemoteUri(vscodeApi, authority, remotePath) {
  const clean = String(remotePath || '/').replace(/\\/g, '/');
  if (vscodeApi?.Uri?.from) {
    return vscodeApi.Uri.from({
      scheme: 'vscode-remote',
      authority,
      path: clean.startsWith('/') ? clean : `/${clean}`,
    });
  }
  return {
    scheme: 'vscode-remote',
    authority,
    path: clean.startsWith('/') ? clean : `/${clean}`,
    toString() {
      return `vscode-remote://${authority}${this.path}`;
    },
  };
}

async function statRemote(vscodeApi, authority, remotePath) {
  try {
    return await vscodeApi.workspace.fs.stat(makeRemoteUri(vscodeApi, authority, remotePath));
  } catch {
    return null;
  }
}

async function readRemoteFile(vscodeApi, authority, remotePath) {
  try {
    const bytes = await vscodeApi.workspace.fs.readFile(makeRemoteUri(vscodeApi, authority, remotePath));
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}

async function readRemoteDir(vscodeApi, authority, remotePath) {
  try {
    return await vscodeApi.workspace.fs.readDirectory(makeRemoteUri(vscodeApi, authority, remotePath));
  } catch {
    return null;
  }
}

async function writeRemoteFile(vscodeApi, authority, remotePath, content) {
  const fsApi = vscodeApi?.workspace?.fs;
  if (!fsApi?.writeFile) return false;
  try {
    const dir = path.posix.dirname(remotePath);
    if (fsApi.createDirectory && dir && dir !== '/') {
      await fsApi.createDirectory(makeRemoteUri(vscodeApi, authority, dir));
    }
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    await fsApi.writeFile(makeRemoteUri(vscodeApi, authority, remotePath), buf);
    return true;
  } catch {
    return false;
  }
}

async function resolveRemoteHome(vscodeApi, target, options = {}) {
  const candidates = [];
  const addCandidate = (p) => {
    const clean = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };

  if (options.configuredRemoteHome) {
    const raw = String(options.configuredRemoteHome).trim().replace(/\\/g, '/');
    addCandidate(raw.startsWith('/') ? raw : `/${raw}`);
  }

  for (const u of target.sampleUris || []) {
    addCandidate(extractHomeFromUriPath(u?.path));
  }

  const users = [];
  if (target.user) users.push(target.user);
  const sshUser = readLocalSshUser(target.hostAlias, options.localHome);
  if (sshUser && !users.includes(sshUser)) users.push(sshUser);
  try {
    const localUser = os.userInfo().username;
    if (localUser && !users.includes(localUser)) users.push(localUser);
  } catch {}

  for (const u of users) {
    addCandidate(`/home/${u}`);
    addCandidate(`/Users/${u}`);
  }

  for (const cand of candidates) {
    const convStat = await statRemote(vscodeApi, target.authority, `${cand}/.gemini/antigravity/conversations`);
    if (convStat && isDirType(convStat.type)) return cand;
  }

  for (const cand of candidates) {
    const agyStat = await statRemote(vscodeApi, target.authority, `${cand}/.gemini/antigravity`);
    if (agyStat && isDirType(agyStat.type)) return cand;
  }

  const homeEntries = await readRemoteDir(vscodeApi, target.authority, '/home');
  if (Array.isArray(homeEntries)) {
    let best = null;
    for (const [name, ftype] of homeEntries) {
      if (!isDirType(ftype) || name.startsWith('.')) continue;
      const cand = `/home/${name}`;
      if (candidates.includes(cand)) continue;
      const convStat = await statRemote(vscodeApi, target.authority, `${cand}/.gemini/antigravity/conversations`);
      if (convStat && isDirType(convStat.type)) {
        const mtime = Number(convStat.mtime || 0);
        if (!best || mtime > best.mtime) {
          best = { home: cand, mtime };
        }
      }
    }
    if (best) return best.home;
  }

  return null;
}

function readJsonBufferSafe(buf, fallback = null) {
  if (!buf) return fallback;
  try {
    return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

async function writeFileAtomic(targetPath, data) {
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmpPath, data);
  try {
    await fsp.rename(tmpPath, targetPath);
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
      await new Promise((r) => setTimeout(r, 40));
      await fsp.rename(tmpPath, targetPath);
    } else {
      await fsp.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }
}

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  const run = async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i], i);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, run);
  await Promise.all(workers);
  return results;
}

async function resolveRemoteIdentity(vscodeApi, target, remoteHome, localDataDir) {
  const remoteDataDir = `${remoteHome}/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data`;
  const [devBuf, cfgBuf, hostBuf] = await Promise.all([
    readRemoteFile(vscodeApi, target.authority, `${remoteDataDir}/device.json`),
    readRemoteFile(vscodeApi, target.authority, `${remoteDataDir}/config.json`),
    readRemoteFile(vscodeApi, target.authority, '/etc/hostname'),
  ]);

  const remoteDevice = readJsonBufferSafe(devBuf, null);
  const remoteConfig = readJsonBufferSafe(cfgBuf, null);
  const etcHostname = hostBuf ? hostBuf.toString('utf8').trim() : '';

  const fallbackPlatform = remoteHome.startsWith('/Users/')
    ? 'darwin'
    : /^\/[A-Za-z]:\//.test(remoteHome)
      ? 'win32'
      : 'linux';

  if (remoteDevice?.deviceId) {
    const hostname = remoteDevice.hostname || etcHostname || target.hostAlias || 'remote';
    const deviceName = remoteConfig?.deviceName || remoteDevice.deviceName || target.hostAlias || hostname;
    return {
      deviceId: String(remoteDevice.deviceId),
      deviceName: String(deviceName),
      hostname: String(hostname),
      platform: String(remoteDevice.platform || fallbackPlatform),
      arch: String(remoteDevice.arch || ''),
    };
  }

  const devicesFile = path.join(localDataDir, 'remote-devices.json');
  let localMap = {};
  try {
    if (fs.existsSync(devicesFile)) {
      localMap = JSON.parse(fs.readFileSync(devicesFile, 'utf8')) || {};
    }
  } catch {
    localMap = {};
  }

  const key = `${target.authority}|${remoteHome}`;
  const cached = localMap[key];
  const hostname = etcHostname || cached?.hostname || target.hostAlias || 'remote';
  const deviceName = remoteConfig?.deviceName || cached?.deviceName || target.hostAlias || hostname;
  const deviceId =
    cached?.deviceId || `${sanitizeSlug(target.hostAlias || hostname)}-${shortHash(key)}`;

  const identity = {
    deviceId,
    deviceName,
    hostname,
    platform: cached?.platform || fallbackPlatform,
    arch: cached?.arch || '',
  };

  localMap[key] = { ...identity, updatedAt: Date.now() };
  await writeFileAtomic(devicesFile, JSON.stringify(localMap, null, 2) + '\n').catch(() => {});

  // Seed remote device.json best-effort so a future install-remote-collector.sh reuses the same deviceId.
  await writeRemoteFile(
    vscodeApi,
    target.authority,
    `${remoteDataDir}/device.json`,
    JSON.stringify({ ...identity, createdAt: Date.now() }, null, 2) + '\n'
  );

  return identity;
}

async function syncRemoteMirrorOnce(vscodeApi, localDataDir, options = {}) {
  const target = detectRemoteTarget(vscodeApi);
  if (!target) {
    return { active: false, reason: 'not-remote-ui' };
  }

  const remoteHome =
    options.cachedHomes?.get(target.authority) ||
    (await resolveRemoteHome(vscodeApi, target, options));
  if (!remoteHome) {
    return { active: false, reason: 'remote-home-not-found', authority: target.authority };
  }
  options.cachedHomes?.set(target.authority, remoteHome);

  const identity =
    options.cachedIdentities?.get(`${target.authority}|${remoteHome}`) ||
    (await resolveRemoteIdentity(vscodeApi, target, remoteHome, localDataDir));
  options.cachedIdentities?.set(`${target.authority}|${remoteHome}`, identity);

  const mirrorDir = path.join(localDataDir, 'remote-mirrors', identity.deviceId);
  const mirrorConvDir = path.join(mirrorDir, 'conversations');
  const metaPath = path.join(mirrorDir, 'meta.json');
  await fsp.mkdir(mirrorConvDir, { recursive: true });

  let prevMeta = null;
  try {
    if (fs.existsSync(metaPath)) {
      prevMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    }
  } catch {
    prevMeta = null;
  }
  const prevSigs = prevMeta?.fileSigs && typeof prevMeta.fileSigs === 'object' ? prevMeta.fileSigs : {};
  const nextSigs = {};
  let changedCount = 0;

  const remoteAgyDir = `${remoteHome}/.gemini/antigravity`;
  const remoteConvDir = `${remoteAgyDir}/conversations`;
  const dirEntries = await readRemoteDir(vscodeApi, target.authority, remoteConvDir);

  if (Array.isArray(dirEntries)) {
    const fileSet = new Set();
    const dbNames = [];
    for (const [name, ftype] of dirEntries) {
      if (!isFileType(ftype)) continue;
      fileSet.add(name);
      if (name.endsWith('.db')) dbNames.push(name);
    }

    const remoteDbSet = new Set(dbNames);
    const localEntries = await fsp.readdir(mirrorConvDir, { withFileTypes: true }).catch(() => []);
    for (const le of localEntries) {
      if (!le.isFile()) continue;
      const baseDb = le.name.endsWith('.db-wal')
        ? le.name.slice(0, -4)
        : le.name.endsWith('.db-shm')
          ? le.name.slice(0, -4)
          : le.name.endsWith('.db')
            ? le.name
            : '';
      if (baseDb && !remoteDbSet.has(baseDb)) {
        await fsp.unlink(path.join(mirrorConvDir, le.name)).catch(() => {});
        changedCount += 1;
      }
    }

    const stats = await mapConcurrent(dbNames, 8, async (dbName) => {
      const dbSt = await statRemote(vscodeApi, target.authority, `${remoteConvDir}/${dbName}`);
      const walName = `${dbName}-wal`;
      const hasWal = fileSet.has(walName);
      const walSt = hasWal ? await statRemote(vscodeApi, target.authority, `${remoteConvDir}/${walName}`) : null;
      const sig = dbSt
        ? `${Math.floor(dbSt.mtime || 0)}:${Number(dbSt.size || 0)}|${Math.floor(walSt?.mtime || 0)}:${Number(walSt?.size || 0)}`
        : '';
      return { dbName, walName, hasWal: Boolean(walSt), sig };
    });

    const toDownload = [];
    for (const item of stats) {
      if (!item.sig) continue;
      nextSigs[item.dbName] = item.sig;
      const localDb = path.join(mirrorConvDir, item.dbName);
      const localWal = path.join(mirrorConvDir, item.walName);
      const sigMatches = prevSigs[item.dbName] === item.sig;
      const localExists = fs.existsSync(localDb) && (!item.hasWal || fs.existsSync(localWal));
      if (!sigMatches || !localExists) {
        toDownload.push(item);
      } else if (!item.hasWal && fs.existsSync(localWal)) {
        await fsp.unlink(localWal).catch(() => {});
      }
    }

    await mapConcurrent(toDownload, 4, async (item) => {
      const dbBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteConvDir}/${item.dbName}`);
      if (!dbBuf) return;
      await writeFileAtomic(path.join(mirrorConvDir, item.dbName), dbBuf);
      if (item.hasWal) {
        const walBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteConvDir}/${item.walName}`);
        if (walBuf) {
          await writeFileAtomic(path.join(mirrorConvDir, item.walName), walBuf);
        }
      } else {
        await fsp.unlink(path.join(mirrorConvDir, item.walName)).catch(() => {});
      }
      changedCount += 1;
    });
  }

  // Mirror conversation_summaries.db incrementally so titles and timestamps stay accurate.
  const sumName = 'conversation_summaries.db';
  const sumSt = await statRemote(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}`);
  if (sumSt) {
    const sumWalSt = await statRemote(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}-wal`);
    const sumSig = `${Math.floor(sumSt.mtime || 0)}:${Number(sumSt.size || 0)}|${Math.floor(sumWalSt?.mtime || 0)}:${Number(sumWalSt?.size || 0)}`;
    nextSigs[sumName] = sumSig;
    const localSum = path.join(mirrorDir, sumName);
    const localSumWal = path.join(mirrorDir, `${sumName}-wal`);
    if (prevSigs[sumName] !== sumSig || !fs.existsSync(localSum)) {
      const sumBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}`);
      if (sumBuf) {
        await writeFileAtomic(localSum, sumBuf);
        if (sumWalSt) {
          const walBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}-wal`);
          if (walBuf) await writeFileAtomic(localSumWal, walBuf);
        } else {
          await fsp.unlink(localSumWal).catch(() => {});
        }
        changedCount += 1;
      }
    }
  }

  const now = Date.now();
  const identityChanged =
    !prevMeta ||
    prevMeta.deviceId !== identity.deviceId ||
    prevMeta.deviceName !== identity.deviceName;
  const keepaliveNeeded = !prevMeta || now - Number(prevMeta.syncedAt || 0) >= 60_000;

  if (changedCount > 0 || identityChanged || keepaliveNeeded) {
    const nextMeta = {
      schemaVersion: 1,
      ...identity,
      authority: target.authority,
      remoteName: target.remoteName,
      remoteHome,
      syncedAt: now,
      fileSigs: nextSigs,
    };
    await writeFileAtomic(metaPath, JSON.stringify(nextMeta, null, 2) + '\n');
  }

  return {
    active: true,
    deviceId: identity.deviceId,
    deviceName: identity.deviceName,
    remoteHome,
    changedCount,
    changed: changedCount > 0 || identityChanged,
  };
}

async function renameRemoteDevice(vscodeApi, localDataDir, deviceId, newDeviceName, options = {}) {
  const cleanId = String(deviceId || '').trim();
  const cleanName = String(newDeviceName || '').trim();
  if (!cleanId || !cleanName) return false;

  const mirrorDir = path.join(localDataDir, 'remote-mirrors', cleanId);
  const metaPath = path.join(mirrorDir, 'meta.json');
  let meta = null;
  try {
    if (fs.existsSync(metaPath)) {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    }
  } catch {
    meta = null;
  }

  if (meta && typeof meta === 'object') {
    meta.deviceName = cleanName;
    await writeFileAtomic(metaPath, JSON.stringify(meta, null, 2) + '\n').catch(() => {});
  }

  const devicesFile = path.join(localDataDir, 'remote-devices.json');
  try {
    if (fs.existsSync(devicesFile)) {
      const localMap = JSON.parse(fs.readFileSync(devicesFile, 'utf8')) || {};
      let updated = false;
      for (const entry of Object.values(localMap)) {
        if (entry && entry.deviceId === cleanId) {
          entry.deviceName = cleanName;
          entry.updatedAt = Date.now();
          updated = true;
        }
      }
      if (updated) {
        await writeFileAtomic(devicesFile, JSON.stringify(localMap, null, 2) + '\n');
      }
    }
  } catch {}

  const target = detectRemoteTarget(vscodeApi);
  const authority = meta?.authority || target?.authority || '';
  const remoteHome = meta?.remoteHome || '';
  if (authority && remoteHome) {
    const remoteDataDir = `${remoteHome}/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data`;
    const devBuf = await readRemoteFile(vscodeApi, authority, `${remoteDataDir}/device.json`);
    const remoteDev = readJsonBufferSafe(devBuf, null);
    if (remoteDev && remoteDev.deviceId === cleanId) {
      remoteDev.deviceName = cleanName;
      await writeRemoteFile(vscodeApi, authority, `${remoteDataDir}/device.json`, JSON.stringify(remoteDev, null, 2) + '\n');
    }
    const cfgBuf = await readRemoteFile(vscodeApi, authority, `${remoteDataDir}/config.json`);
    const remoteCfg = readJsonBufferSafe(cfgBuf, null);
    if (remoteCfg && typeof remoteCfg === 'object') {
      remoteCfg.deviceName = cleanName;
      remoteCfg.updatedAt = Date.now();
      await writeRemoteFile(vscodeApi, authority, `${remoteDataDir}/config.json`, JSON.stringify(remoteCfg, null, 2) + '\n');
    }
    const cacheKey = `${authority}|${remoteHome}`;
    const cached = options.cachedIdentities?.get(cacheKey);
    if (cached && cached.deviceId === cleanId) {
      options.cachedIdentities.set(cacheKey, { ...cached, deviceName: cleanName });
    }
  }

  return true;
}

function createRemoteMirrorManager({ vscode, localDataDir, onSynced }) {
  const cachedHomes = new Map();
  const cachedIdentities = new Map();
  let inFlight = null;
  let lastRunAt = 0;
  let lastResult = null;

  const runSync = async ({ force = false, timeoutMs = 8000 } = {}) => {
    const enabled = vscode?.workspace
      ?.getConfiguration?.('agySyncDashboard')
      ?.get?.('remoteMirror.enabled', true);
    if (enabled === false) {
      return { active: false, reason: 'disabled' };
    }
    const configuredRemoteHome = String(
      vscode?.workspace?.getConfiguration?.('agySyncDashboard')?.get?.('remoteHome', '') || ''
    ).trim();

    if (!force && lastResult && Date.now() - lastRunAt < 5000) {
      return lastResult;
    }
    if (!inFlight) {
      inFlight = syncRemoteMirrorOnce(vscode, localDataDir, {
        cachedHomes,
        cachedIdentities,
        configuredRemoteHome,
      })
        .then(async (res) => {
          lastRunAt = Date.now();
          lastResult = res;
          if (res?.active && typeof onSynced === 'function') {
            await onSynced(res).catch(() => {});
          }
          return res;
        })
        .catch((err) => ({ active: false, error: err?.message || String(err) }))
        .finally(() => {
          inFlight = null;
        });
    }

    if (!(timeoutMs > 0)) return inFlight;
    return Promise.race([
      inFlight,
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(lastResult || { active: true, timedOut: true }), timeoutMs);
        timer.unref?.();
      }),
    ]);
  };

  return {
    syncNow: (opts = {}) => runSync({ ...opts, force: true }),
    syncIfNeeded: (opts = {}) => runSync({ ...opts, force: false }),
    renameDevice: (deviceId, newDeviceName) =>
      renameRemoteDevice(vscode, localDataDir, deviceId, newDeviceName, { cachedIdentities }),
    getLastResult: () => lastResult,
  };
}

module.exports = {
  createRemoteMirrorManager,
  detectRemoteTarget,
  extractHomeFromUriPath,
  parseHostInfoFromAuthority,
  parseSshConfigUser,
  renameRemoteDevice,
  resolveRemoteHome,
  resolveRemoteIdentity,
  syncRemoteMirrorOnce,
};
