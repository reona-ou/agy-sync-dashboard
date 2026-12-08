'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

const FILE_TYPE_FILE = 1;
const FILE_TYPE_DIRECTORY = 2;
const FILE_TYPE_SYMLINK = 64;
const VALID_SYNC_MODES = ['folder', 'webdav', 'both', 'local-only'];
const DEFAULT_REMOTE_SYNC_INTERVAL_MS = 600_000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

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
  const n = Number(type || 0);
  return (n & FILE_TYPE_DIRECTORY) !== 0 || (n & FILE_TYPE_SYMLINK) !== 0;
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
    const m = line.match(/^([A-Za-z0-9_-]+)(?:\s*=\s*|\s+)(.+)$/);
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

function resolveSshIncludePaths(pattern, sshDir, baseHome) {
  const raw = String(pattern || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) return [];
  const expanded = raw.startsWith('~/') && baseHome ? path.join(baseHome, raw.slice(2)) : raw;
  const resolved = path.isAbsolute(expanded) ? expanded : path.join(sshDir, expanded);
  if (!resolved.includes('*') && !resolved.includes('?')) {
    return fs.existsSync(resolved) ? [resolved] : [];
  }
  const dir = path.dirname(resolved);
  const filePattern = path.basename(resolved);
  if (!dir || dir.includes('*') || dir.includes('?') || !fs.existsSync(dir)) return [];
  try {
    const regexStr =
      '^' +
      filePattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.') +
      '$';
    const re = new RegExp(regexStr);
    return fs
      .readdirSync(dir)
      .filter((name) => re.test(name))
      .sort()
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function readLocalSshUser(hostAlias, homeDir = os.homedir()) {
  if (!hostAlias || !homeDir) return '';
  const sshDir = path.join(homeDir, '.ssh');
  const rootCfg = path.join(sshDir, 'config');
  if (!fs.existsSync(rootCfg)) return '';

  const visited = new Set();
  const chunks = [];
  const collectConfig = (cfgPath, depth = 0) => {
    if (depth > 4) return;
    const norm = path.resolve(cfgPath);
    if (visited.has(norm)) return;
    visited.add(norm);
    let text = '';
    try {
      text = fs.readFileSync(norm, 'utf8');
    } catch {
      return;
    }
    const localLines = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const stripped = rawLine.replace(/#.*$/, '').trim();
      const incMatch = stripped.match(/^include(?:\s*=\s*|\s+)(.+)$/i);
      if (incMatch) {
        if (localLines.length) {
          chunks.push(localLines.join('\n'));
          localLines.length = 0;
        }
        const patterns = incMatch[1].match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
        for (const p of patterns) {
          for (const incFile of resolveSshIncludePaths(p, sshDir, homeDir)) {
            collectConfig(incFile, depth + 1);
          }
        }
      } else {
        localLines.push(rawLine);
      }
    }
    if (localLines.length) chunks.push(localLines.join('\n'));
  };

  collectConfig(rootCfg, 0);
  if (!chunks.length) return '';
  return parseSshConfigUser(hostAlias, chunks.join('\n'));
}

function extractHomeFromUriPath(uriPath) {
  const p = String(uriPath || '').replace(/\\/g, '/');
  let m = p.match(/^(\/(?:[^/]+\/)?home\/[^/]+)(?:\/|$)/);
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
      pushUri(tab?.input?.modified);
      pushUri(tab?.input?.original);
    }
  }
  for (const term of vscodeApi?.window?.terminals || []) {
    const cwd = term?.creationOptions?.cwd;
    if (cwd && typeof cwd === 'object') pushUri(cwd);
  }
  return uris;
}

function detectRemoteTarget(vscodeApi) {
  const env = vscodeApi?.env || {};
  const rawRemoteName = String(env.remoteName || '').trim();
  const sampleUris = collectRemoteWorkspaceUris(vscodeApi);
  if ((!rawRemoteName && sampleUris.length === 0) || isRemoteWorkspaceHost(env)) return null;

  let envAuthority = '';
  try {
    // `vscode.env.remoteAuthority` is a proposed API (`resolvers`) in VS Code and throws in
    // packaged VSIX installs unless explicitly enabled; fall back cleanly when unavailable.
    if (typeof env.remoteAuthority === 'string') {
      envAuthority = env.remoteAuthority.trim();
    }
  } catch {
    envAuthority = '';
  }
  const authority = sampleUris[0]?.authority || envAuthority;
  const hostInfo = parseHostInfoFromAuthority(authority);
  const remoteName = rawRemoteName || hostInfo.kind || 'remote';

  if (!authority) {
    return {
      remoteName,
      authority: '',
      hostAlias: '',
      user: '',
      sampleUris,
    };
  }

  return {
    remoteName,
    authority,
    hostAlias: hostInfo.hostAlias || authority,
    user: hostInfo.user,
    sampleUris,
  };
}

function makeRemoteUri(vscodeApi, authority, remotePath, baseUri = null) {
  const clean = String(remotePath || '/').replace(/\\/g, '/');
  const normPath = clean.startsWith('/') ? clean : `/${clean}`;
  if (baseUri && typeof baseUri.with === 'function' && baseUri.authority === authority) {
    return baseUri.with({ path: normPath, query: '', fragment: '' });
  }
  if (vscodeApi?.Uri?.from) {
    return vscodeApi.Uri.from({
      scheme: 'vscode-remote',
      authority,
      path: normPath,
    });
  }
  return {
    scheme: 'vscode-remote',
    authority,
    path: normPath,
    toString() {
      return `vscode-remote://${authority}${this.path}`;
    },
  };
}

async function statRemote(vscodeApi, authority, remotePath, baseUri = null) {
  try {
    return await vscodeApi.workspace.fs.stat(makeRemoteUri(vscodeApi, authority, remotePath, baseUri));
  } catch {
    return null;
  }
}

async function readRemoteFile(vscodeApi, authority, remotePath, baseUri = null) {
  try {
    const bytes = await vscodeApi.workspace.fs.readFile(makeRemoteUri(vscodeApi, authority, remotePath, baseUri));
    return Buffer.from(bytes);
  } catch {
    return null;
  }
}

async function readRemoteDir(vscodeApi, authority, remotePath, baseUri = null) {
  try {
    return await vscodeApi.workspace.fs.readDirectory(makeRemoteUri(vscodeApi, authority, remotePath, baseUri));
  } catch {
    return null;
  }
}

async function writeRemoteFile(vscodeApi, authority, remotePath, content, baseUri = null) {
  const fsApi = vscodeApi?.workspace?.fs;
  if (!fsApi?.writeFile) return false;
  try {
    const dir = path.posix.dirname(remotePath);
    if (fsApi.createDirectory && dir && dir !== '/') {
      await fsApi.createDirectory(makeRemoteUri(vscodeApi, authority, dir, baseUri));
    }
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    await fsApi.writeFile(makeRemoteUri(vscodeApi, authority, remotePath, baseUri), buf);
    return true;
  } catch {
    return false;
  }
}

async function isRemoteDirectory(vscodeApi, authority, remotePath, baseUri = null) {
  const st = await statRemote(vscodeApi, authority, remotePath, baseUri);
  if (!st) return { ok: false, mtime: 0 };
  if (isDirType(st.type)) return { ok: true, mtime: Number(st.mtime || 0) };
  // Symlink without Directory bit: probe via readDirectory.
  if ((Number(st.type || 0) & 64) !== 0) {
    const entries = await readRemoteDir(vscodeApi, authority, remotePath, baseUri);
    if (Array.isArray(entries)) return { ok: true, mtime: Number(st.mtime || 0) };
  }
  return { ok: false, mtime: 0 };
}

async function findAgyHomeInCandidates(vscodeApi, authority, candList, baseUri = null) {
  for (const cand of candList) {
    const convDir = await isRemoteDirectory(vscodeApi, authority, `${cand}/.gemini/antigravity/conversations`, baseUri);
    if (convDir.ok) return { home: cand, hasAgyDir: true, hasConversationsDir: true };
  }
  for (const cand of candList) {
    const agyDir = await isRemoteDirectory(vscodeApi, authority, `${cand}/.gemini/antigravity`, baseUri);
    if (agyDir.ok) return { home: cand, hasAgyDir: true, hasConversationsDir: false };
  }
  return null;
}

function parsePasswdHomeCandidates(passwdText, preferredUsers = []) {
  if (!passwdText) return [];
  const prefSet = new Set(preferredUsers.map((u) => String(u || '').trim()).filter(Boolean));
  const preferred = [];
  const secondary = [];
  for (const rawLine of String(passwdText).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(':');
    if (parts.length < 7) continue;
    const [uname, , uidStr, , , homeDir, shell] = parts;
    if (!homeDir || !homeDir.startsWith('/')) continue;
    if (prefSet.has(uname)) {
      preferred.push(homeDir);
      continue;
    }
    const uid = Number(uidStr);
    const nonInteractive = /(?:nologin|\/false|\/sync|\/halt|\/shutdown)$/.test(shell || '');
    if (!nonInteractive && ((Number.isFinite(uid) && uid >= 1000 && uid < 65000) || uname === 'root')) {
      secondary.push(homeDir);
    }
  }
  return [...preferred, ...secondary];
}

async function resolveRemoteHome(vscodeApi, target, options = {}) {
  const candidates = [];
  const strongCandidates = [];
  const baseUri = target.sampleUris?.[0] || null;
  const addCandidate = (p, isStrong = false) => {
    const clean = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!clean) return;
    if (!candidates.includes(clean)) candidates.push(clean);
    if (isStrong && !strongCandidates.includes(clean)) strongCandidates.push(clean);
  };

  if (options.configuredRemoteHome) {
    const raw = String(options.configuredRemoteHome).trim().replace(/\\/g, '/');
    addCandidate(raw.startsWith('/') ? raw : `/${raw}`, true);
  }

  for (const u of target.sampleUris || []) {
    addCandidate(extractHomeFromUriPath(u?.path), true);
  }

  const users = [];
  const addUser = (u) => {
    const clean = String(u || '').trim();
    if (clean && !users.includes(clean)) users.push(clean);
  };
  addUser(target.user);
  const sshUser = readLocalSshUser(target.hostAlias, options.localHome);
  addUser(sshUser);
  try {
    const localUser = os.userInfo().username;
    addUser(localUser);
    addUser(localUser ? localUser.toLowerCase() : '');
  } catch {}

  for (const u of users) {
    if (u === 'root') {
      addCandidate('/root', u === target.user || u === sshUser);
    } else {
      addCandidate(`/home/${u}`, u === target.user || u === sshUser);
      addCandidate(`/Users/${u}`, u === target.user || u === sshUser);
    }
  }
  addCandidate('/root', false);

  const directHit = await findAgyHomeInCandidates(vscodeApi, target.authority, candidates, baseUri);
  if (directHit) return { ...directHit, triedHomes: candidates };

  const homeEntries = await readRemoteDir(vscodeApi, target.authority, '/home', baseUri);
  const scannedHomes = [];
  if (Array.isArray(homeEntries)) {
    let best = null;
    for (const [name, ftype] of homeEntries) {
      if ((!isDirType(ftype) && (Number(ftype || 0) & 64) === 0) || name.startsWith('.')) continue;
      const cand = `/home/${name}`;
      scannedHomes.push(cand);
      if (candidates.includes(cand)) continue;
      candidates.push(cand);
      const convDir = await isRemoteDirectory(vscodeApi, target.authority, `${cand}/.gemini/antigravity/conversations`, baseUri);
      if (convDir.ok) {
        if (!best || convDir.mtime > best.mtime) {
          best = { home: cand, hasAgyDir: true, hasConversationsDir: true, mtime: convDir.mtime };
        }
      }
    }
    if (best) return { home: best.home, hasAgyDir: true, hasConversationsDir: true, triedHomes: candidates };

    for (const cand of scannedHomes) {
      const agyDir = await isRemoteDirectory(vscodeApi, target.authority, `${cand}/.gemini/antigravity`, baseUri);
      if (agyDir.ok) return { home: cand, hasAgyDir: true, hasConversationsDir: false, triedHomes: candidates };
    }
  }

  const passwdBuf = await readRemoteFile(vscodeApi, target.authority, '/etc/passwd', baseUri);
  const passwdHomes = [];
  if (passwdBuf) {
    for (const h of parsePasswdHomeCandidates(passwdBuf.toString('utf8'), users)) {
      if (!candidates.includes(h)) {
        candidates.push(h);
        passwdHomes.push(h);
      }
      if (!strongCandidates.includes(h)) strongCandidates.push(h);
    }
    if (passwdHomes.length) {
      const passwdHit = await findAgyHomeInCandidates(vscodeApi, target.authority, passwdHomes, baseUri);
      if (passwdHit) return { ...passwdHit, triedHomes: candidates };
    }
  }

  // Fallback: identify a real remote home directory even when ~/.gemini/antigravity hasn't been created yet
  // so the UI can report the connected SSH host and exact reason instead of silently hiding it.
  const markerCheckOrder = [...strongCandidates, ...candidates.filter((c) => !strongCandidates.includes(c))];
  for (const cand of markerCheckOrder) {
    for (const marker of ['.gemini', '.antigravity-server', '.vscode-server']) {
      const st = await isRemoteDirectory(vscodeApi, target.authority, `${cand}/${marker}`, baseUri);
      if (st.ok) return { home: cand, hasAgyDir: false, hasConversationsDir: false, triedHomes: candidates };
    }
  }
  for (const cand of strongCandidates) {
    const st = await isRemoteDirectory(vscodeApi, target.authority, cand, baseUri);
    if (st.ok) return { home: cand, hasAgyDir: false, hasConversationsDir: false, triedHomes: candidates };
  }

  return { home: null, hasAgyDir: false, hasConversationsDir: false, triedHomes: candidates };
}

function readJsonBufferSafe(buf, fallback = null) {
  if (!buf) return fallback;
  try {
    return JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function isRemoteSelfSyncActive(remoteConfig) {
  if (!remoteConfig || typeof remoteConfig !== 'object') return false;
  const syncDir = String(remoteConfig.syncDir || '').trim();
  const syncMode = VALID_SYNC_MODES.includes(remoteConfig.syncMode)
    ? remoteConfig.syncMode
    : syncDir
      ? 'folder'
      : 'local-only';
  const hasWebDav =
    (syncMode === 'webdav' || syncMode === 'both') &&
    Boolean(String(remoteConfig.webdav?.url || '').trim());
  const hasFolder =
    (syncMode === 'folder' || syncMode === 'both') &&
    Boolean(syncDir);
  return hasWebDav || hasFolder;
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

async function resolveRemoteIdentity(vscodeApi, target, remoteHome, localDataDir, baseUri = null) {
  const remoteDataDir = `${remoteHome}/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data`;
  const [devBuf, cfgBuf, hostBuf] = await Promise.all([
    readRemoteFile(vscodeApi, target.authority, `${remoteDataDir}/device.json`, baseUri),
    readRemoteFile(vscodeApi, target.authority, `${remoteDataDir}/config.json`, baseUri),
    readRemoteFile(vscodeApi, target.authority, '/etc/hostname', baseUri),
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
    JSON.stringify({ ...identity, createdAt: Date.now() }, null, 2) + '\n',
    baseUri
  );

  return identity;
}

async function syncRemoteMirrorOnce(vscodeApi, localDataDir, options = {}) {
  const target = detectRemoteTarget(vscodeApi);
  if (!target) {
    return { active: false, isRemote: false, reason: 'not-remote-ui' };
  }
  if (!target.authority) {
    return {
      active: false,
      isRemote: true,
      reason: 'authority-missing',
      remoteName: target.remoteName,
    };
  }

  const baseUri = target.sampleUris?.[0] || null;
  let remoteHome = options.cachedHomes?.get(target.authority) || null;
  let hasAgyDir = Boolean(remoteHome);
  let triedHomes = [];
  if (!remoteHome) {
    const resolved = await resolveRemoteHome(vscodeApi, target, options);
    remoteHome = resolved?.home || null;
    hasAgyDir = Boolean(resolved?.hasAgyDir);
    triedHomes = resolved?.triedHomes || [];
  }
  if (!remoteHome) {
    return {
      active: false,
      isRemote: true,
      reason: 'remote-home-not-found',
      remoteName: target.remoteName,
      authority: target.authority,
      hostAlias: target.hostAlias,
      triedHomes,
    };
  }
  if (!hasAgyDir) {
    return {
      active: false,
      isRemote: true,
      reason: 'remote-agy-dir-not-found',
      remoteName: target.remoteName,
      authority: target.authority,
      hostAlias: target.hostAlias,
      remoteHome,
      hasAgyDir: false,
      hasConversationsDir: false,
      triedHomes,
    };
  }
  options.cachedHomes?.set(target.authority, remoteHome);

  const identity =
    options.cachedIdentities?.get(`${target.authority}|${remoteHome}`) ||
    (await resolveRemoteIdentity(vscodeApi, target, remoteHome, localDataDir, baseUri));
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
  const remoteDataDir = `${remoteAgyDir}/sidecar_data/agy-sync-dashboard/dashboard/data`;
  const [dirEntries, cfgBuf] = await Promise.all([
    readRemoteDir(vscodeApi, target.authority, remoteConvDir, baseUri),
    readRemoteFile(vscodeApi, target.authority, `${remoteDataDir}/config.json`, baseUri),
  ]);
  const remoteConfig = readJsonBufferSafe(cfgBuf, null);
  const peerSelfSync = isRemoteSelfSyncActive(remoteConfig);
  let dbCount = 0;

  if (Array.isArray(dirEntries)) {
    const fileSet = new Set();
    const dbNames = [];
    for (const [name, ftype] of dirEntries) {
      if (!isFileType(ftype)) continue;
      fileSet.add(name);
      if (name.endsWith('.db')) dbNames.push(name);
    }
    dbCount = dbNames.length;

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
      const dbSt = await statRemote(vscodeApi, target.authority, `${remoteConvDir}/${dbName}`, baseUri);
      const walName = `${dbName}-wal`;
      const hasWal = fileSet.has(walName);
      const walSt = hasWal ? await statRemote(vscodeApi, target.authority, `${remoteConvDir}/${walName}`, baseUri) : null;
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
      const dbBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteConvDir}/${item.dbName}`, baseUri);
      if (!dbBuf) return;
      await writeFileAtomic(path.join(mirrorConvDir, item.dbName), dbBuf);
      if (item.hasWal) {
        const walBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteConvDir}/${item.walName}`, baseUri);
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
  const sumSt = await statRemote(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}`, baseUri);
  if (sumSt) {
    const sumWalSt = await statRemote(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}-wal`, baseUri);
    const sumSig = `${Math.floor(sumSt.mtime || 0)}:${Number(sumSt.size || 0)}|${Math.floor(sumWalSt?.mtime || 0)}:${Number(sumWalSt?.size || 0)}`;
    nextSigs[sumName] = sumSig;
    const localSum = path.join(mirrorDir, sumName);
    const localSumWal = path.join(mirrorDir, `${sumName}-wal`);
    if (prevSigs[sumName] !== sumSig || !fs.existsSync(localSum)) {
      const sumBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}`, baseUri);
      if (sumBuf) {
        await writeFileAtomic(localSum, sumBuf);
        if (sumWalSt) {
          const walBuf = await readRemoteFile(vscodeApi, target.authority, `${remoteAgyDir}/${sumName}-wal`, baseUri);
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
    prevMeta.deviceName !== identity.deviceName ||
    Boolean(prevMeta.peerSelfSync) !== peerSelfSync;
  const keepaliveNeeded = !prevMeta || now - Number(prevMeta.syncedAt || 0) >= 60_000;

  if (changedCount > 0 || identityChanged || keepaliveNeeded) {
    const nextMeta = {
      schemaVersion: 1,
      ...identity,
      authority: target.authority,
      remoteName: target.remoteName,
      remoteHome,
      peerSelfSync,
      syncedAt: now,
      fileSigs: nextSigs,
    };
    await writeFileAtomic(metaPath, JSON.stringify(nextMeta, null, 2) + '\n');
  }

  return {
    active: true,
    isRemote: true,
    remoteName: target.remoteName,
    authority: target.authority,
    hostAlias: target.hostAlias,
    deviceId: identity.deviceId,
    deviceName: identity.deviceName,
    remoteHome,
    peerSelfSync,
    hasConversationsDir: Array.isArray(dirEntries),
    dbCount,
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
  const baseUri = target?.sampleUris?.[0] || null;
  if (authority && remoteHome) {
    const remoteDataDir = `${remoteHome}/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data`;
    const devBuf = await readRemoteFile(vscodeApi, authority, `${remoteDataDir}/device.json`, baseUri);
    const remoteDev = readJsonBufferSafe(devBuf, null);
    if (remoteDev && remoteDev.deviceId === cleanId) {
      remoteDev.deviceName = cleanName;
      await writeRemoteFile(vscodeApi, authority, `${remoteDataDir}/device.json`, JSON.stringify(remoteDev, null, 2) + '\n', baseUri);
    }
    const cfgBuf = await readRemoteFile(vscodeApi, authority, `${remoteDataDir}/config.json`, baseUri);
    const remoteCfg = readJsonBufferSafe(cfgBuf, null);
    if (remoteCfg && typeof remoteCfg === 'object') {
      remoteCfg.deviceName = cleanName;
      remoteCfg.updatedAt = Date.now();
      await writeRemoteFile(vscodeApi, authority, `${remoteDataDir}/config.json`, JSON.stringify(remoteCfg, null, 2) + '\n', baseUri);
    }
    const cacheKey = `${authority}|${remoteHome}`;
    const cached = options.cachedIdentities?.get(cacheKey);
    if (cached && cached.deviceId === cleanId) {
      options.cachedIdentities.set(cacheKey, { ...cached, deviceName: cleanName });
    }
  }

  return true;
}

function normalizeRemoteWebDavConfig(raw = {}) {
  const url = String(raw?.url || '').trim().replace(/\/+$/, '');
  let remotePath = String(raw?.remotePath || '/agy-sync-dashboard').trim();
  if (!remotePath) remotePath = '/agy-sync-dashboard';
  remotePath = '/' + remotePath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (remotePath === '/') remotePath = '/agy-sync-dashboard';
  return {
    url,
    remotePath,
    username: String(raw?.username || '').trim(),
    password: typeof raw?.password === 'string' ? raw.password : '',
    // The remote sidecar strips the plaintext password from its own config.json
    // and keeps only a vault reference. Dropping these fields here made every
    // settings save look like "no password saved" on the remote host.
    passwordRef: String(raw?.passwordRef || '').trim(),
    passwordStore: String(raw?.passwordStore || '').trim(),
    encryption: raw?.encryption === 'off' ? 'off' : 'auto',
  };
}

function redactRemoteWebDavConfig(raw = {}) {
  const norm = normalizeRemoteWebDavConfig(raw);
  return {
    url: norm.url,
    remotePath: norm.remotePath,
    username: norm.username,
    hasPassword: Boolean(norm.password || norm.passwordRef),
    passwordStore: norm.passwordStore,
  };
}

function sanitizeRemoteConfig(config = {}, fallbackName = '') {
  const syncDir = String(config?.syncDir || '').trim();
  const syncMode = VALID_SYNC_MODES.includes(config?.syncMode)
    ? config.syncMode
    : syncDir
      ? 'folder'
      : 'local-only';
  return {
    syncMode,
    syncDir,
    webdav: redactRemoteWebDavConfig(config?.webdav || {}),
    deviceName: String(config?.deviceName || fallbackName || '').trim(),
    syncIntervalMs: Number(config?.syncIntervalMs || DEFAULT_REMOTE_SYNC_INTERVAL_MS),
    updatedAt: Number(config?.updatedAt || 0),
  };
}

function resolveRemoteDeviceContext(vscodeApi, localDataDir, deviceId) {
  const cleanId = String(deviceId || '').trim();
  if (!cleanId) return null;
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
  const target = detectRemoteTarget(vscodeApi);
  const authority = meta?.authority || target?.authority || '';
  const remoteHome = meta?.remoteHome || '';
  const baseUri = target?.sampleUris?.[0] || null;
  if (!authority || !remoteHome) return null;
  const remoteDataDir = `${remoteHome}/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data`;
  return {
    cleanId,
    meta,
    metaPath,
    authority,
    remoteHome,
    baseUri,
    remoteDataDir,
    configPath: `${remoteDataDir}/config.json`,
    devicePath: `${remoteDataDir}/device.json`,
  };
}

function mergeRemoteConfigDraft(baseConfig = {}, patch = {}, fallbackName = '') {
  const curWebDav = normalizeRemoteWebDavConfig(baseConfig?.webdav || {});
  const next = {
    syncMode: VALID_SYNC_MODES.includes(baseConfig?.syncMode)
      ? baseConfig.syncMode
      : baseConfig?.syncDir
        ? 'folder'
        : 'local-only',
    syncDir: String(baseConfig?.syncDir || '').trim(),
    webdav: curWebDav,
    deviceName: String(baseConfig?.deviceName || fallbackName || '').trim(),
    language: String(baseConfig?.language || 'zh-CN'),
    syncIntervalMs: Number(baseConfig?.syncIntervalMs || DEFAULT_REMOTE_SYNC_INTERVAL_MS),
    checkUpdatesOnStartup: baseConfig?.checkUpdatesOnStartup !== false,
    updatedAt: Number(baseConfig?.updatedAt || 0),
  };

  if (typeof patch?.syncMode === 'string' && VALID_SYNC_MODES.includes(patch.syncMode)) {
    next.syncMode = patch.syncMode;
  }
  if (typeof patch?.syncDir === 'string') {
    next.syncDir = patch.syncDir.trim();
    if (!patch.syncMode && next.syncDir && next.syncMode === 'local-only') {
      next.syncMode = 'folder';
    }
  }
  if (patch?.webdav && typeof patch.webdav === 'object') {
    const inc = patch.webdav;
    const targetNext = normalizeRemoteWebDavConfig({
      url: typeof inc.url === 'string' ? inc.url : curWebDav.url,
      remotePath: typeof inc.remotePath === 'string' ? inc.remotePath : curWebDav.remotePath,
      username: typeof inc.username === 'string' ? inc.username : curWebDav.username,
    });
    const targetChanged =
      targetNext.url !== curWebDav.url ||
      targetNext.remotePath !== curWebDav.remotePath ||
      targetNext.username !== curWebDav.username;
    const incomingPass = typeof inc.password === 'string' && inc.password.length > 0 ? inc.password : '';
    let password = curWebDav.password;
    let passwordRef = curWebDav.passwordRef;
    let passwordStore = curWebDav.passwordStore;
    if (inc.clearPassword === true) {
      password = '';
      passwordRef = '';
      passwordStore = '';
    } else if (incomingPass) {
      // A freshly typed password must be re-stored by the remote sidecar, so the
      // stale reference has to go — otherwise it would shadow the new value.
      password = incomingPass;
      passwordRef = '';
      passwordStore = '';
    } else if (targetChanged) {
      // Never send an old credential to a new server/account.
      password = '';
      passwordRef = '';
      passwordStore = '';
    }
    next.webdav = normalizeRemoteWebDavConfig({
      url: targetNext.url,
      remotePath: targetNext.remotePath,
      username: targetNext.username,
      password,
      passwordRef,
      passwordStore,
      encryption: inc.encryption === 'off' ? 'off' : inc.encryption === 'auto' ? 'auto' : curWebDav.encryption,
    });
  }
  if (typeof patch?.deviceName === 'string' && patch.deviceName.trim()) {
    next.deviceName = patch.deviceName.trim();
  }
  if (typeof patch?.syncIntervalMs === 'number' && Number.isFinite(patch.syncIntervalMs)) {
    next.syncIntervalMs = Math.min(86_400_000, Math.max(3000, Math.floor(patch.syncIntervalMs)));
  }
  return next;
}

async function getRemoteDeviceSettings(vscodeApi, localDataDir, deviceId) {
  const ctx = resolveRemoteDeviceContext(vscodeApi, localDataDir, deviceId);
  if (!ctx) {
    return { ok: false, error: 'Active remote device not found' };
  }
  const [cfgBuf, devBuf, timerSt] = await Promise.all([
    readRemoteFile(vscodeApi, ctx.authority, ctx.configPath, ctx.baseUri),
    readRemoteFile(vscodeApi, ctx.authority, ctx.devicePath, ctx.baseUri),
    statRemote(
      vscodeApi,
      ctx.authority,
      `${ctx.remoteHome}/.config/systemd/user/agy-sync-collector.timer`,
      ctx.baseUri
    ),
  ]);
  const rawCfg = readJsonBufferSafe(cfgBuf, {}) || {};
  const rawDev = readJsonBufferSafe(devBuf, null);
  const fallbackName = rawDev?.deviceName || ctx.meta?.deviceName || ctx.meta?.hostname || '';
  return {
    ok: true,
    deviceId: ctx.cleanId,
    authority: ctx.authority,
    remoteHome: ctx.remoteHome,
    configPath: ctx.configPath,
    hasConfigFile: Boolean(cfgBuf),
    hasSystemdTimer: Boolean(timerSt),
    settings: sanitizeRemoteConfig(rawCfg, fallbackName),
  };
}

async function buildRemoteWebDavDraft(vscodeApi, localDataDir, deviceId, patch = {}) {
  const ctx = resolveRemoteDeviceContext(vscodeApi, localDataDir, deviceId);
  if (!ctx) return null;
  const cfgBuf = await readRemoteFile(vscodeApi, ctx.authority, ctx.configPath, ctx.baseUri);
  const rawCfg = readJsonBufferSafe(cfgBuf, {}) || {};
  return mergeRemoteConfigDraft(rawCfg, patch, ctx.meta?.deviceName || '');
}

async function updateRemoteDeviceSettings(vscodeApi, localDataDir, deviceId, patch = {}, options = {}) {
  const ctx = resolveRemoteDeviceContext(vscodeApi, localDataDir, deviceId);
  if (!ctx) {
    return { ok: false, error: 'Active remote device not found' };
  }
  const [cfgBuf, devBuf] = await Promise.all([
    readRemoteFile(vscodeApi, ctx.authority, ctx.configPath, ctx.baseUri),
    readRemoteFile(vscodeApi, ctx.authority, ctx.devicePath, ctx.baseUri),
  ]);
  const rawCfg = readJsonBufferSafe(cfgBuf, {}) || {};
  const rawDev = readJsonBufferSafe(devBuf, null);
  const fallbackName = rawDev?.deviceName || ctx.meta?.deviceName || ctx.meta?.hostname || '';
  const nextConfig = mergeRemoteConfigDraft(rawCfg, patch, fallbackName);
  nextConfig.updatedAt = Date.now();

  const wroteCfg = await writeRemoteFile(
    vscodeApi,
    ctx.authority,
    ctx.configPath,
    JSON.stringify(nextConfig, null, 2) + '\n',
    ctx.baseUri
  );
  if (!wroteCfg) {
    return { ok: false, error: `Failed to write ${ctx.configPath}` };
  }

  if (nextConfig.deviceName && nextConfig.deviceName !== fallbackName) {
    await renameRemoteDevice(vscodeApi, localDataDir, ctx.cleanId, nextConfig.deviceName, options).catch(() => false);
  } else if (rawDev && !rawDev.deviceName && nextConfig.deviceName) {
    rawDev.deviceName = nextConfig.deviceName;
    await writeRemoteFile(
      vscodeApi,
      ctx.authority,
      ctx.devicePath,
      JSON.stringify(rawDev, null, 2) + '\n',
      ctx.baseUri
    ).catch(() => false);
  }

  const nextPeerSelfSync = isRemoteSelfSyncActive(nextConfig);
  try {
    if (fs.existsSync(ctx.metaPath)) {
      const latestMeta = JSON.parse(fs.readFileSync(ctx.metaPath, 'utf8'));
      if (latestMeta && typeof latestMeta === 'object' && Boolean(latestMeta.peerSelfSync) !== nextPeerSelfSync) {
        latestMeta.peerSelfSync = nextPeerSelfSync;
        await writeFileAtomic(ctx.metaPath, JSON.stringify(latestMeta, null, 2) + '\n');
      }
    }
  } catch {}

  return {
    ok: true,
    deviceId: ctx.cleanId,
    remoteHome: ctx.remoteHome,
    configPath: ctx.configPath,
    settings: sanitizeRemoteConfig(nextConfig, nextConfig.deviceName),
  };
}

async function testRemoteDeviceFolder(vscodeApi, localDataDir, deviceId, rawDir = '') {
  const ctx = resolveRemoteDeviceContext(vscodeApi, localDataDir, deviceId);
  if (!ctx) {
    return { ok: false, error: 'Active remote device not found' };
  }
  const fsApi = vscodeApi?.workspace?.fs;
  if (!fsApi) {
    return { ok: false, error: 'Remote filesystem API unavailable' };
  }

  let dir = String(rawDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (dir === '~') dir = ctx.remoteHome;
  else if (dir.startsWith('~/')) dir = `${ctx.remoteHome}/${dir.slice(2)}`;
  if (!dir) {
    return { ok: false, error: 'Sync folder path is empty' };
  }
  if (!dir.startsWith('/')) {
    return { ok: false, syncDir: dir, error: 'Remote sync folder must be an absolute POSIX path (e.g. /home/user/Sync)' };
  }

  const devicesDir = `${dir}/devices`;
  const devicesUri = makeRemoteUri(vscodeApi, ctx.authority, devicesDir, ctx.baseUri);
  const probeUri = makeRemoteUri(vscodeApi, ctx.authority, `${devicesDir}/.probe-${process.pid}-${Date.now()}.tmp`, ctx.baseUri);
  try {
    if (fsApi.createDirectory) {
      await fsApi.createDirectory(devicesUri);
    }
    await fsApi.writeFile(probeUri, Buffer.from('ok', 'utf8'));
    if (fsApi.delete) {
      await fsApi.delete(probeUri, { useTrash: false }).catch(() => {});
    }
    const entries = await fsApi.readDirectory(devicesUri);
    const deviceFiles = [];
    const conflictFiles = [];
    for (const [name, ftype] of entries || []) {
      if (!isFileType(ftype)) continue;
      if (name.startsWith('.') || name.endsWith('.tmp')) continue;
      if (name.toLowerCase().includes('sync-conflict')) {
        conflictFiles.push(name);
      } else if (name.endsWith('.json')) {
        deviceFiles.push(name);
      }
    }
    deviceFiles.sort();
    return { ok: true, syncDir: dir, deviceFiles, conflictFiles };
  } catch (err) {
    return { ok: false, syncDir: dir, error: err?.message || String(err) };
  }
}

function getRemotePickDefaultUri(vscodeApi, localDataDir, deviceId, initialDir = '') {
  const ctx = resolveRemoteDeviceContext(vscodeApi, localDataDir, deviceId);
  if (!ctx) return undefined;
  let dir = String(initialDir || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (dir === '~') dir = ctx.remoteHome;
  else if (dir.startsWith('~/')) dir = `${ctx.remoteHome}/${dir.slice(2)}`;
  const targetPath = dir && dir.startsWith('/') ? dir : ctx.remoteHome;
  return makeRemoteUri(vscodeApi, ctx.authority, targetPath, ctx.baseUri);
}

function probeForwardedRpc(endpoint, timeoutMs = 2500) {
  if (!endpoint || !endpoint.port || !endpoint.csrf) return Promise.resolve(false);
  return new Promise((resolve) => {
    const payload = '{}';
    const useHttps = endpoint.protocol === 'https:';
    const reqFn = useHttps ? https.request : http.request;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    let req;
    try {
      req = reqFn(
        {
          hostname: endpoint.host || '127.0.0.1',
          port: endpoint.port,
          method: 'POST',
          path: '/exa.language_server_pb.LanguageServerService/GetUserStatus',
          ...(useHttps ? { rejectUnauthorized: false } : {}),
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-codeium-csrf-token': endpoint.csrf,
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (raw.length < 256 * 1024) raw += chunk;
          });
          res.on('end', () => {
            if (res.statusCode !== 200) return done(false);
            try {
              const parsed = JSON.parse(raw);
              done(Boolean(parsed && typeof parsed === 'object'));
            } catch {
              done(false);
            }
          });
        }
      );
      req.on('error', () => done(false));
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        done(false);
      });
      req.end(payload);
    } catch {
      done(false);
    }
  });
}

async function readRemoteHubCandidates(vscodeApi, authority, remoteHome, baseUri = null) {
  if (!authority || !remoteHome) return [];
  const daemonDir = `${remoteHome}/.gemini/antigravity/daemon`;
  const entries = await readRemoteDir(vscodeApi, authority, daemonDir, baseUri);
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const jsonFiles = [];
  for (const [name, ftype] of entries) {
    if (!isFileType(ftype)) continue;
    if (!name.endsWith('.json') || name.startsWith('.') || name.endsWith('.tmp')) continue;
    if (name.toLowerCase().includes('sync-conflict')) continue;
    jsonFiles.push(name);
  }
  if (!jsonFiles.length) return [];

  const withStats = await mapConcurrent(jsonFiles, 6, async (name) => {
    const st = await statRemote(vscodeApi, authority, `${daemonDir}/${name}`, baseUri);
    return { name, mtime: Number(st?.mtime || 0) };
  });
  withStats.sort((a, b) => b.mtime - a.mtime);

  const parsedHubs = (
    await mapConcurrent(withStats.slice(0, 12), 6, async ({ name, mtime }) => {
      const buf = await readRemoteFile(vscodeApi, authority, `${daemonDir}/${name}`, baseUri);
      const parsed = readJsonBufferSafe(buf, null);
      const pid = Number(parsed?.pid);
      const port = Number(parsed?.httpPort);
      const csrf = typeof parsed?.csrfToken === 'string' ? parsed.csrfToken.trim() : '';
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) return null;
      if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
      if (!csrf) return null;
      return { name, pid, port, csrf, mtime };
    })
  ).filter(Boolean);

  if (!parsedHubs.length) return [];

  // When remote /proc is available (Linux), skip dead PIDs before opening port forwards.
  const procSelf = await statRemote(vscodeApi, authority, '/proc/self', baseUri);
  const procDir = procSelf ? procSelf : await statRemote(vscodeApi, authority, '/proc', baseUri);
  if (procDir) {
    const aliveFlags = await mapConcurrent(parsedHubs, 6, async (hub) => {
      const st = await statRemote(vscodeApi, authority, `/proc/${hub.pid}`, baseUri);
      return Boolean(st);
    });
    if (procSelf || aliveFlags.some(Boolean)) {
      return parsedHubs.filter((_, idx) => aliveFlags[idx]).slice(0, 6);
    }
  }

  return parsedHubs.slice(0, 6);
}

async function forwardRemoteLoopbackPort(vscodeApi, remotePort, timeoutMs = 4000) {
  if (typeof vscodeApi?.env?.asExternalUri !== 'function') return null;
  const rawStr = `http://127.0.0.1:${remotePort}`;
  const targetUri = vscodeApi.Uri?.parse
    ? vscodeApi.Uri.parse(rawStr)
    : {
        scheme: 'http',
        authority: `127.0.0.1:${remotePort}`,
        path: '/',
        toString: () => `${rawStr}/`,
      };
  let timer = null;
  try {
    const extUri = await Promise.race([
      Promise.resolve(vscodeApi.env.asExternalUri(targetUri)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('asExternalUri timeout')), timeoutMs);
        timer.unref?.();
      }),
    ]);
    const uriStr = typeof extUri === 'string' ? extUri : extUri?.toString?.(true) || extUri?.toString?.() || '';
    if (!uriStr) return null;
    const parsed = new URL(uriStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!LOOPBACK_HOSTS.has(host)) return null;
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { protocol: parsed.protocol, host, port };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolveRemoteRpcEndpoint(vscodeApi, target, remoteHome, options = {}) {
  if (!target?.authority || !remoteHome) return null;
  const baseUri = target.sampleUris?.[0] || null;
  const probeFn = options.probeRpc || probeForwardedRpc;
  const forwardFn = options.forwardPort || forwardRemoteLoopbackPort;
  const candidates = await readRemoteHubCandidates(vscodeApi, target.authority, remoteHome, baseUri);
  if (!candidates.length) return null;

  const cached = options.cached;
  if (
    cached &&
    !options.force &&
    candidates.some((c) => c.pid === cached.remotePid && c.port === cached.remotePort && c.csrf === cached.csrf)
  ) {
    if (await probeFn(cached, 2000)) {
      return cached;
    }
  }

  for (const hub of candidates) {
    const forwarded = await forwardFn(vscodeApi, hub.port);
    if (!forwarded) continue;
    const ep = {
      protocol: forwarded.protocol,
      host: forwarded.host,
      port: forwarded.port,
      csrf: hub.csrf,
      remotePid: hub.pid,
      remotePort: hub.port,
      hostAlias: target.hostAlias || '',
      deviceId: options.deviceId || '',
    };
    if (await probeFn(ep, 2500)) {
      return ep;
    }
  }

  return null;
}

function createRemoteMirrorManager({ vscode, localDataDir, onSynced, probeRpc, forwardPort }) {
  const cachedHomes = new Map();
  const cachedIdentities = new Map();
  let inFlight = null;
  let lastRunAt = 0;
  let lastResult = null;
  let cachedRpc = null;
  let inFlightRpc = null;
  let lastRpcFailAt = 0;

  const runSync = async ({ force = false, timeoutMs = 8000 } = {}) => {
    const enabled = vscode?.workspace
      ?.getConfiguration?.('agySyncDashboard')
      ?.get?.('remoteMirror.enabled', true);
    if (enabled === false) {
      const target = detectRemoteTarget(vscode);
      const disabledRes = {
        active: false,
        isRemote: Boolean(target),
        reason: 'disabled',
        remoteName: target?.remoteName || '',
        hostAlias: target?.hostAlias || '',
      };
      lastRunAt = Date.now();
      lastResult = disabledRes;
      cachedRpc = null;
      if (disabledRes.isRemote && typeof onSynced === 'function') {
        await onSynced(disabledRes).catch(() => {});
      }
      return disabledRes;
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
          if (!res?.active) cachedRpc = null;
          if ((res?.active || res?.isRemote) && typeof onSynced === 'function') {
            await onSynced(res).catch(() => {});
          }
          return res;
        })
        .catch(async (err) => {
          const errRes = {
            active: false,
            isRemote: Boolean(vscode?.env?.remoteName),
            remoteName: String(vscode?.env?.remoteName || ''),
            error: err?.message || String(err),
          };
          lastRunAt = Date.now();
          lastResult = errRes;
          cachedRpc = null;
          if (errRes.isRemote && typeof onSynced === 'function') {
            await onSynced(errRes).catch(() => {});
          }
          return errRes;
        })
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

  const ensureRpcEndpoint = async ({ force = false } = {}) => {
    if (!lastResult || lastResult.timedOut) {
      await runSync({ force: false, timeoutMs: 5000 }).catch(() => null);
    }
    if (!lastResult?.active) return null;
    const target = detectRemoteTarget(vscode);
    const remoteHome = lastResult.remoteHome || (target?.authority ? cachedHomes.get(target.authority) : '');
    if (!target?.authority || !remoteHome) return null;
    if (!force && !cachedRpc && Date.now() - lastRpcFailAt < 15_000) {
      return null;
    }
    if (!inFlightRpc) {
      inFlightRpc = resolveRemoteRpcEndpoint(vscode, target, remoteHome, {
        cached: cachedRpc,
        force,
        deviceId: lastResult.deviceId || '',
        probeRpc,
        forwardPort,
      })
        .then((ep) => {
          if (ep) {
            cachedRpc = ep;
            lastRpcFailAt = 0;
          } else {
            cachedRpc = null;
            lastRpcFailAt = Date.now();
          }
          return ep;
        })
        .catch(() => {
          cachedRpc = null;
          lastRpcFailAt = Date.now();
          return null;
        })
        .finally(() => {
          inFlightRpc = null;
        });
    }
    return inFlightRpc;
  };

  return {
    syncNow: (opts = {}) => runSync({ ...opts, force: true }),
    syncIfNeeded: (opts = {}) => runSync({ ...opts, force: false }),
    ensureRpcEndpoint,
    renameDevice: (deviceId, newDeviceName) =>
      renameRemoteDevice(vscode, localDataDir, deviceId, newDeviceName, { cachedIdentities }),
    getRemoteSettings: (deviceId) => getRemoteDeviceSettings(vscode, localDataDir, deviceId),
    updateRemoteSettings: (deviceId, patch) =>
      updateRemoteDeviceSettings(vscode, localDataDir, deviceId, patch, { cachedIdentities }),
    testRemoteFolder: (deviceId, syncDir) => testRemoteDeviceFolder(vscode, localDataDir, deviceId, syncDir),
    buildRemoteWebDavDraft: (deviceId, patch) => buildRemoteWebDavDraft(vscode, localDataDir, deviceId, patch),
    getRemotePickDefaultUri: (deviceId, initialDir) =>
      getRemotePickDefaultUri(vscode, localDataDir, deviceId, initialDir),
    getLastResult: () => lastResult,
  };
}

module.exports = {
  buildRemoteWebDavDraft,
  createRemoteMirrorManager,
  detectRemoteTarget,
  extractHomeFromUriPath,
  forwardRemoteLoopbackPort,
  getRemoteDeviceSettings,
  getRemotePickDefaultUri,
  isRemoteSelfSyncActive,
  parseHostInfoFromAuthority,
  parseSshConfigUser,
  probeForwardedRpc,
  readLocalSshUser,
  readRemoteHubCandidates,
  renameRemoteDevice,
  resolveRemoteHome,
  resolveRemoteIdentity,
  resolveRemoteRpcEndpoint,
  syncRemoteMirrorOnce,
  testRemoteDeviceFolder,
  updateRemoteDeviceSettings,
};
