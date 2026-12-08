import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildVsix } from '../vscode-extension/scripts/build.mjs';

const require = createRequire(import.meta.url);

test('vscode-extension backend-client helpers and in-process API handle dashboard & settings', async () => {
  const { createBackendClient, isModernNodeVersion, resolveRuntimeRoot } = require('../vscode-extension/backend-client.cjs');

  assert.equal(isModernNodeVersion('v22.5.0'), true);
  assert.equal(isModernNodeVersion('v24.1.0'), true);
  assert.equal(isModernNodeVersion('v20.18.1'), false);
  assert.equal(isModernNodeVersion('v22.4.9'), false);

  const extDir = path.resolve('vscode-extension');
  const runtimeRoot = resolveRuntimeRoot(extDir);
  assert.ok(runtimeRoot);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-vscode-test-'));
  const prevDataDir = process.env.AG_SYNC_DATA_DIR;
  process.env.AG_SYNC_DATA_DIR = tmpDir;
  let client;
  try {
    client = await createBackendClient(extDir);
    assert.equal(client.mode, 'in-process');

    const verRes = await client.handleApi('/api/version', 'GET', '');
    assert.equal(verRes.status, 200);
    const ver = JSON.parse(verRes.bodyText);
    assert.equal(typeof ver.revision, 'number');

    const dashRes = await client.handleApi('/api/dashboard', 'GET', '');
    assert.equal(dashRes.status, 200);
    const dash = JSON.parse(dashRes.bodyText);
    assert.ok(dash.merged);
    assert.ok(dash.settings);

    const setRes = await client.handleApi('/api/settings', 'GET', '');
    assert.equal(setRes.status, 200);
    const setObj = JSON.parse(setRes.bodyText);
    assert.ok(setObj.device?.deviceId);
  } finally {
    if (client) await client.dispose();
    if (prevDataDir === undefined) delete process.env.AG_SYNC_DATA_DIR;
    else process.env.AG_SYNC_DATA_DIR = prevDataDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('vscode-extension formatStatusBarCapsule renders context, quota, cache, speed, and warn levels', () => {
  const origLoad = Module._load;
  class FakeMarkdownString {
    constructor() {
      this.value = '';
    }
    appendMarkdown(s) {
      this.value += s;
    }
  }
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        MarkdownString: FakeMarkdownString,
        StatusBarAlignment: { Right: 2 },
        ThemeColor: class {
          constructor(id) {
            this.id = id;
          }
        },
        ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const extPath = require.resolve('../vscode-extension/extension.cjs');
    delete require.cache[extPath];
    const { formatStatusBarCapsule, isRemoteWorkspaceHost, remoteHostText } = require('../vscode-extension/extension.cjs');

    // Remote-SSH: only the workspace-kind instance is unable to reach local Antigravity paths.
    assert.equal(isRemoteWorkspaceHost({ remoteName: 'ssh-remote+ws', extensionKind: 2 }), true);
    assert.equal(isRemoteWorkspaceHost({ remoteName: 'ssh-remote+ws', extensionKind: 'workspace' }), true);
    assert.equal(isRemoteWorkspaceHost({ remoteName: 'ssh-remote+ws', extensionKind: 1 }), false);
    assert.equal(isRemoteWorkspaceHost({ remoteName: '', extensionKind: 2 }), false);
    assert.equal(isRemoteWorkspaceHost({}), false);
    assert.ok(remoteHostText('zh-cn').message.includes('remote.extensionKind'));
    assert.ok(remoteHostText('ja').message.includes('remote.extensionKind'));
    assert.ok(remoteHostText('de').message.includes('remote.extensionKind'));

    const normal = formatStatusBarCapsule({
      sessionContext: {
        current: {
          title: 'Refactor UI',
          displayName: 'Gemini 4 Hydrogen (High)',
          usedTokens: 150000,
          maxContextTokens: 500000,
          remainingTokens: 350000,
          usageRatio: 0.3,
          inputTokens: 1000,
          cacheReadTokens: 148000,
          cacheWriteTokens: 0,
          responseTokens: 1000,
          cacheHitRate: 0.993,
          sessionInputTokens: 2000,
          sessionCacheReadTokens: 200000,
          sessionCacheHitRate: 0.99,
          isRunning: false,
          latestGeneration: { tps: 42.3, ttftMs: 410, totalTokens: 150000, timestampMs: Date.now() - 30000 },
        },
      },
      quota: {
        connected: true,
        maskedEmail: 'te***t@example.com',
        groups: [
          {
            title: 'Gemini',
            family: 'gemini',
            windows: [{ kind: '5h', remainingFraction: 0.85, resetTime: new Date(Date.now() + 3600_000).toISOString() }],
          },
          {
            title: 'Claude',
            family: 'claude_gpt',
            windows: [{ kind: '5h', remainingFraction: 0.92, resetTime: new Date(Date.now() + 3600_000).toISOString() }],
          },
        ],
      },
    });

    assert.equal(normal.warnLevel, 0);
    assert.ok(normal.text.includes('30% (150.0K/500.0K)'));
    assert.ok(normal.text.includes('G 85% C 92%'));
    assert.ok(normal.text.includes('⚡99%'));
    assert.ok(normal.text.includes('42.3 t/s'));
    assert.ok(normal.tooltip.value.includes('Refactor UI'));
    assert.ok(normal.tooltip.value.includes('Gemini 4 Hydrogen (High)'));

    const critical = formatStatusBarCapsule({
      sessionContext: {
        current: {
          usedTokens: 470000,
          maxContextTokens: 500000,
          remainingTokens: 30000,
          usageRatio: 0.94,
          isRunning: true,
        },
      },
      quota: { connected: false, groups: [] },
    });
    assert.equal(critical.warnLevel, 2);
    assert.ok(critical.text.includes('$(loading~spin)'));
    assert.ok(critical.text.includes('gen…'));

    const multi = formatStatusBarCapsule({
      sessionContext: {
        current: {
          conversationId: 'c1',
          title: 'Session One',
          displayName: 'Gemini 4 Hydrogen (High)',
          usedTokens: 100000,
          maxContextTokens: 500000,
          remainingTokens: 400000,
          usageRatio: 0.2,
          isRunning: true,
        },
        activeConversations: [
          {
            conversationId: 'c1',
            title: 'Session One',
            displayName: 'Gemini 4 Hydrogen (High)',
            usedTokens: 100000,
            maxContextTokens: 500000,
            remainingTokens: 400000,
            usageRatio: 0.2,
            isRunning: true,
          },
          {
            conversationId: 'c2',
            title: 'Session Two',
            displayName: 'Gemini 3.8 Flash (High)',
            usedTokens: 64000,
            maxContextTokens: 256000,
            remainingTokens: 192000,
            usageRatio: 0.25,
            isRunning: true,
          },
        ],
      },
      quota: { connected: false, groups: [] },
    });
    assert.ok(multi.text.includes('$(loading~spin)'));
    assert.ok(multi.text.includes('2 active'));
    assert.ok(multi.tooltip.value.includes('Active Sessions (2 · 2 running)'));
    assert.ok(multi.tooltip.value.includes('Session One'));
    assert.ok(multi.tooltip.value.includes('Session Two'));
  } finally {
    Module._load = origLoad;
  }
});

test('vscode-extension buildVsix packages a valid VSIX archive with runtime and manifest', async () => {
  const extPkg = JSON.parse(await fs.readFile(path.resolve('vscode-extension', 'package.json'), 'utf8'));
  assert.deepEqual(extPkg.extensionKind, ['ui']);
  const res = await buildVsix();
  assert.equal(res.version, extPkg.version);
  assert.ok(res.fileCount > 10);

  const buf = await fs.readFile(res.vsixPath);
  assert.equal(buf[0], 0x50); // 'P'
  assert.equal(buf[1], 0x4b); // 'K'
  const latin = buf.toString('latin1');
  assert.ok(latin.includes('[Content_Types].xml'));
  assert.ok(latin.includes('extension.vsixmanifest'));
  assert.ok(latin.includes('extension/package.json'));
  assert.ok(latin.includes('extension/extension.cjs'));
  assert.ok(latin.includes('extension/LICENSE.txt'));
  assert.ok(latin.includes('extension/runtime/sidecars/dashboard/main.mjs'));
  assert.ok(latin.includes('extension/assets/icon.png'));
});

test('remote-mirror incrementally mirrors Remote-SSH SQLite DBs via vscode.workspace.fs and updates backend sessionContext', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const {
    extractHomeFromUriPath,
    parseHostInfoFromAuthority,
    parseSshConfigUser,
    renameRemoteDevice,
    syncRemoteMirrorOnce,
  } = require('../vscode-extension/remote-mirror.cjs');
  const { createBackendClient } = require('../vscode-extension/backend-client.cjs');

  assert.deepEqual(parseHostInfoFromAuthority('ssh-remote+GPU-Workstation'), {
    kind: 'ssh-remote',
    user: '',
    hostAlias: 'GPU-Workstation',
  });
  assert.deepEqual(parseHostInfoFromAuthority('ssh-remote+user@192.0.2.34'), {
    kind: 'ssh-remote',
    user: 'user',
    hostAlias: '192.0.2.34',
  });
  const hexJson = Buffer.from(JSON.stringify({ hostName: 'gpu-box', user: 'alice' }), 'utf8').toString('hex');
  assert.deepEqual(parseHostInfoFromAuthority(`ssh-remote+${hexJson}`), {
    kind: 'ssh-remote',
    user: 'alice',
    hostAlias: 'gpu-box',
  });
  assert.equal(
    parseSshConfigUser('GPU-Workstation', 'Host GPU-Workstation\n  HostName 192.0.2.34\n  User user\n'),
    'user'
  );
  assert.equal(extractHomeFromUriPath('/home/user/project'), '/home/user');
  assert.equal(extractHomeFromUriPath('/Users/user/dev/app'), '/Users/user');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-mirror-'));
  const remoteDiskRoot = path.join(tmpRoot, 'remote-fs');
  const localDataDir = path.join(tmpRoot, 'local-data');
  const remoteHome = '/home/user';
  const remoteConvRealDir = path.join(remoteDiskRoot, 'home', 'user', '.gemini', 'antigravity', 'conversations');
  const remoteDataRealDir = path.join(
    remoteDiskRoot,
    'home',
    'user',
    '.gemini',
    'antigravity',
    'sidecar_data',
    'agy-sync-dashboard',
    'dashboard',
    'data'
  );
  await fs.mkdir(remoteConvRealDir, { recursive: true });
  await fs.mkdir(remoteDataRealDir, { recursive: true });

  await fs.writeFile(
    path.join(remoteDataRealDir, 'device.json'),
    JSON.stringify({
      deviceId: 'gpu-workstation-f00ba7',
      deviceName: 'GPU-Workstation',
      hostname: 'GPU-Workstation',
      platform: 'linux',
      arch: 'x64',
    }),
    'utf8'
  );

  // Build real SQLite conversation DB on the mocked remote host
  const encVar = (n) => {
    let v = BigInt(n);
    const out = [];
    while (v >= 0x80n) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v));
    return Buffer.from(out);
  };
  const fVar = (f, val) => Buffer.concat([encVar((f << 3) | 0), encVar(val)]);
  const fBytes = (f, buf) => Buffer.concat([encVar((f << 3) | 2), encVar(buf.length), buf]);
  const makeBlob = (inTok, outTok, crTok, respId) => {
    const usage = Buffer.concat([fVar(2, inTok), fVar(3, outTok), fVar(5, crTok), fBytes(11, Buffer.from(respId))]);
    const ctxWin = Buffer.concat([fVar(1, inTok + crTok + outTok), fVar(4, 512000)]);
    const chatStart = fBytes(10, ctxWin);
    const g1 = Buffer.concat([fBytes(4, usage), fBytes(9, chatStart), fBytes(19, Buffer.from('gemini-4-hydrogen'))]);
    return fBytes(1, g1);
  };

  const remoteDbFile = path.join(remoteConvRealDir, 'remote-conv-1.db');
  const rdb = new DatabaseSync(remoteDbFile);
  rdb.exec('PRAGMA journal_mode = WAL; CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
  rdb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (0, ?)').run(makeBlob(400, 100, 1500, 'r-1'));
  rdb.close();

  const mapRemoteToDisk = (uri) => path.join(remoteDiskRoot, ...String(uri.path || '/').split('/').filter(Boolean));
  const fakeVscode = {
    env: { remoteName: 'ssh-remote', extensionKind: 1 },
    Uri: {
      from({ scheme, authority, path: p }) {
        return { scheme, authority, path: p };
      },
    },
    workspace: {
      workspaceFolders: [{ uri: { scheme: 'vscode-remote', authority: 'ssh-remote+GPU-Workstation', path: '/home/user/project' } }],
      fs: {
        async stat(uri) {
          const st = await fs.stat(mapRemoteToDisk(uri));
          return { type: st.isDirectory() ? 2 : 1, mtime: Math.floor(st.mtimeMs), size: st.size };
        },
        async readDirectory(uri) {
          const entries = await fs.readdir(mapRemoteToDisk(uri), { withFileTypes: true });
          return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
        },
        async readFile(uri) {
          return fs.readFile(mapRemoteToDisk(uri));
        },
        async createDirectory(uri) {
          await fs.mkdir(mapRemoteToDisk(uri), { recursive: true });
        },
        async writeFile(uri, buf) {
          await fs.writeFile(mapRemoteToDisk(uri), buf);
        },
      },
    },
  };

  const prevDataDir = process.env.AG_SYNC_DATA_DIR;
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const fakeHome = path.join(tmpRoot, 'home');
  await fs.mkdir(fakeHome, { recursive: true });
  process.env.HOME = fakeHome;
  process.env.USERPROFILE = fakeHome;
  process.env.AG_SYNC_DATA_DIR = localDataDir;
  let client;
  try {
    const first = await syncRemoteMirrorOnce(fakeVscode, localDataDir);
    assert.equal(first.active, true);
    assert.equal(first.deviceId, 'gpu-workstation-f00ba7');
    assert.equal(first.remoteHome, remoteHome);
    assert.equal(first.changed, true);
    assert.equal(first.changedCount, 1);

    // Second run with unchanged remote files must not re-download
    const second = await syncRemoteMirrorOnce(fakeVscode, localDataDir);
    assert.equal(second.active, true);
    assert.equal(second.changed, false);
    assert.equal(second.changedCount, 0);

    // Connect backend and notify remote mirror
    client = await createBackendClient(path.resolve('vscode-extension'));
    const notifyRes = await client.handleApi(
      '/api/remote-mirror/notify',
      'POST',
      JSON.stringify({ deviceId: first.deviceId, changed: true })
    );
    assert.equal(notifyRes.status, 200);

    const dashRes = await client.handleApi('/api/dashboard', 'GET', '');
    assert.equal(dashRes.status, 200);
    const dash = JSON.parse(dashRes.bodyText);
    assert.equal(dash.merged.deviceCount, 2);
    assert.equal(dash.merged.totals.totalTokens, 2000);
    const remDev = dash.merged.devices.find((d) => d.deviceId === 'gpu-workstation-f00ba7');
    assert.ok(remDev);
    assert.equal(remDev.deviceName, 'GPU-Workstation');
    assert.ok(
      dash.sessionContext?.activeConversations?.some((c) => c.conversationId === 'remote-conv-1') ||
        dash.sessionContext?.conversations?.some((c) => c.conversationId === 'remote-conv-1')
    );

    // When local host has only older idle trajectories, active SSH remote mirror becomes current
    const { createDashboardService } = await import('../sidecars/dashboard/main.mjs');
    const idleSvc = await createDashboardService({
      paths: {
        pluginDataDir: localDataDir,
        pluginConfig: path.join(tmpRoot, 'cfg.json'),
        conversationsDir: path.join(tmpRoot, 'empty-local-convs'),
        summariesDb: path.join(tmpRoot, 'empty-s.db'),
      },
      quotaClient: {
        async fetch() {
          return { connected: false, groups: [], fetchedAt: Date.now() };
        },
        async fetchTrajectories() {
          return {
            trajectories: [
              {
                conversationId: 'old-local-conv',
                title: 'Old Local Task',
                isRunning: false,
                lastModifiedMs: Date.now() - 4 * 3600_000,
                lastUserViewMs: Date.now() - 4 * 3600_000,
              },
            ],
          };
        },
      },
    });
    await idleSvc.notifyRemoteMirror({ deviceId: first.deviceId, changed: true });
    const idleDash = await idleSvc.getDashboard();
    assert.equal(idleDash.sessionContext?.current?.conversationId, 'remote-conv-1');
    assert.equal(idleDash.sessionContext?.detectionSource, 'remote-mirror');
    assert.equal(idleDash.activeRemoteDevice?.deviceId, 'gpu-workstation-f00ba7');
    assert.equal(idleDash.activeRemoteDevice?.deviceName, 'GPU-Workstation');
    assert.equal(idleDash.activeRemoteDevice?.remoteHome, '/home/user');
    const idleSettings = await idleSvc.getSettings();
    assert.equal(idleSettings.activeRemoteDevice?.deviceId, 'gpu-workstation-f00ba7');

    // Renaming remote device updates mirror meta, remote device.json, and merged dashboard
    const renamed = await renameRemoteDevice(fakeVscode, localDataDir, first.deviceId, 'GPU-Workstation-Renamed');
    assert.equal(renamed, true);
    const savedRemoteDev = JSON.parse(await fs.readFile(path.join(remoteDataRealDir, 'device.json'), 'utf8'));
    assert.equal(savedRemoteDev.deviceName, 'GPU-Workstation-Renamed');
    const updatedSet = await idleSvc.updateSettings({
      remoteDeviceId: first.deviceId,
      remoteDeviceName: 'GPU-Workstation-Renamed',
    });
    assert.equal(updatedSet.activeRemoteDevice?.deviceName, 'GPU-Workstation-Renamed');
    assert.equal(
      updatedSet.dashboard.merged.devices.find((d) => d.deviceId === first.deviceId)?.deviceName,
      'GPU-Workstation-Renamed'
    );

    // Mutate remote DB -> incremental sync detects change and updates totalTokens
    const rdb2 = new DatabaseSync(remoteDbFile);
    rdb2.prepare('INSERT INTO gen_metadata (idx, data) VALUES (1, ?)').run(makeBlob(200, 50, 750, 'r-2'));
    rdb2.close();

    const third = await syncRemoteMirrorOnce(fakeVscode, localDataDir);
    assert.equal(third.changed, true);
    assert.equal(third.changedCount, 1);

    await client.handleApi(
      '/api/remote-mirror/notify',
      'POST',
      JSON.stringify({ deviceId: third.deviceId, changed: true })
    );
    const dash2 = JSON.parse((await client.handleApi('/api/dashboard', 'GET', '')).bodyText);
    assert.equal(dash2.merged.totals.totalTokens, 3000);
  } finally {
    if (client) await client.dispose();
    if (prevDataDir === undefined) delete process.env.AG_SYNC_DATA_DIR;
    else process.env.AG_SYNC_DATA_DIR = prevDataDir;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('remote-mirror resolves SSH Include, /etc/passwd custom homes, and reports remote-agy-dir-not-found diagnostics', async () => {
  const { readLocalSshUser, syncRemoteMirrorOnce } = require('../vscode-extension/remote-mirror.cjs');
  const { createDashboardService } = await import('../sidecars/dashboard/main.mjs');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-diag-'));
  const fakeLocalHome = path.join(tmpRoot, 'local-home');
  const sshDir = path.join(fakeLocalHome, '.ssh');
  const sshConfDir = path.join(sshDir, 'conf.d');
  const remoteDiskRoot = path.join(tmpRoot, 'remote-fs');
  const localDataDir = path.join(tmpRoot, 'local-data');

  await fs.mkdir(sshConfDir, { recursive: true });
  await fs.writeFile(path.join(sshDir, 'config'), 'Include conf.d/*.conf\n', 'utf8');
  await fs.writeFile(path.join(sshConfDir, 'lab.conf'), 'Host lab-node\n  HostName 192.0.2.88\n  User user\n', 'utf8');
  assert.equal(readLocalSshUser('lab-node', fakeLocalHome), 'user');

  // Custom home outside /home (e.g. /data/users/user) with workspace in /data/projects/agents
  const customHomeRel = path.join('data', 'users', 'user');
  await fs.mkdir(path.join(remoteDiskRoot, customHomeRel, '.antigravity-server'), { recursive: true });
  await fs.mkdir(path.join(remoteDiskRoot, 'data', 'projects', 'agents'), { recursive: true });
  await fs.mkdir(path.join(remoteDiskRoot, 'etc'), { recursive: true });
  await fs.writeFile(
    path.join(remoteDiskRoot, 'etc', 'passwd'),
    'root:x:0:0:root:/root:/bin/bash\nuser:x:1001:1001::/data/users/user:/bin/bash\n',
    'utf8'
  );

  const mapRemoteToDisk = (uri) => path.join(remoteDiskRoot, ...String(uri.path || '/').split('/').filter(Boolean));
  const fakeVscode = {
    env: { remoteName: 'ssh-remote', extensionKind: 1 },
    Uri: {
      from({ scheme, authority, path: p }) {
        return { scheme, authority, path: p };
      },
    },
    workspace: {
      workspaceFolders: [{ uri: { scheme: 'vscode-remote', authority: 'ssh-remote+lab-node', path: '/data/projects/agents' } }],
      fs: {
        async stat(uri) {
          const st = await fs.stat(mapRemoteToDisk(uri));
          return { type: st.isDirectory() ? 2 : 1, mtime: Math.floor(st.mtimeMs), size: st.size };
        },
        async readDirectory(uri) {
          const entries = await fs.readdir(mapRemoteToDisk(uri), { withFileTypes: true });
          return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
        },
        async readFile(uri) {
          return fs.readFile(mapRemoteToDisk(uri));
        },
        async createDirectory(uri) {
          await fs.mkdir(mapRemoteToDisk(uri), { recursive: true });
        },
        async writeFile(uri, buf) {
          await fs.writeFile(mapRemoteToDisk(uri), buf);
        },
      },
    },
  };

  try {
    // Before ~/.gemini/antigravity exists: locates /data/users/user via /etc/passwd and reports remote-agy-dir-not-found
    const missingAgy = await syncRemoteMirrorOnce(fakeVscode, localDataDir, { localHome: fakeLocalHome });
    assert.equal(missingAgy.active, false);
    assert.equal(missingAgy.isRemote, true);
    assert.equal(missingAgy.reason, 'remote-agy-dir-not-found');
    assert.equal(missingAgy.hostAlias, 'lab-node');
    assert.equal(missingAgy.remoteHome, '/data/users/user');

    const svc = await createDashboardService({
      paths: {
        pluginDataDir: localDataDir,
        pluginConfig: path.join(tmpRoot, 'cfg.json'),
        conversationsDir: path.join(tmpRoot, 'empty-local-convs'),
        summariesDb: path.join(tmpRoot, 'empty-s.db'),
      },
    });
    const notify1 = await svc.notifyRemoteMirror(missingAgy);
    assert.equal(notify1.remoteMirrorStatus?.reason, 'remote-agy-dir-not-found');
    assert.equal(notify1.remoteMirrorStatus?.remoteHome, '/data/users/user');
    const settings1 = await svc.getSettings();
    assert.equal(settings1.activeRemoteDevice, null);
    assert.equal(settings1.remoteMirrorStatus?.hostAlias, 'lab-node');

    // Once ~/.gemini/antigravity exists under /data/users/user, mirroring activates seamlessly
    await fs.mkdir(path.join(remoteDiskRoot, customHomeRel, '.gemini', 'antigravity', 'conversations'), { recursive: true });
    const activeRes = await syncRemoteMirrorOnce(fakeVscode, localDataDir, { localHome: fakeLocalHome });
    assert.equal(activeRes.active, true);
    assert.equal(activeRes.remoteHome, '/data/users/user');

    const notify2 = await svc.notifyRemoteMirror(activeRes);
    assert.ok(notify2.revision > notify1.revision);
    const settings2 = await svc.getSettings();
    assert.equal(settings2.activeRemoteDevice?.deviceId, activeRes.deviceId);
    assert.equal(settings2.remoteMirrorStatus?.active, true);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('remote-mirror reads, updates, and tests remote device config.json independently from local config', async () => {
  const {
    buildRemoteWebDavDraft,
    getRemoteDeviceSettings,
    syncRemoteMirrorOnce,
    testRemoteDeviceFolder,
    updateRemoteDeviceSettings,
  } = require('../vscode-extension/remote-mirror.cjs');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-cfg-'));
  const remoteDiskRoot = path.join(tmpRoot, 'remote-fs');
  const localDataDir = path.join(tmpRoot, 'local-data');
  const remoteHomeRel = path.join('home', 'user');
  await fs.mkdir(path.join(remoteDiskRoot, remoteHomeRel, '.gemini', 'antigravity', 'conversations'), { recursive: true });
  await fs.mkdir(path.join(remoteDiskRoot, remoteHomeRel, 'Sync', 'agy', 'devices'), { recursive: true });
  await fs.writeFile(
    path.join(remoteDiskRoot, remoteHomeRel, 'Sync', 'agy', 'devices', 'peer-a.json'),
    '{"deviceId":"peer-a"}\n',
    'utf8'
  );

  const mapRemoteToDisk = (uri) => path.join(remoteDiskRoot, ...String(uri.path || '/').split('/').filter(Boolean));
  const fakeVscode = {
    env: { remoteName: 'ssh-remote', extensionKind: 1 },
    Uri: {
      from({ scheme, authority, path: p }) {
        return { scheme, authority, path: p };
      },
    },
    workspace: {
      workspaceFolders: [{ uri: { scheme: 'vscode-remote', authority: 'ssh-remote+lab-node', path: '/home/user/agents' } }],
      fs: {
        async stat(uri) {
          const st = await fs.stat(mapRemoteToDisk(uri));
          return { type: st.isDirectory() ? 2 : 1, mtime: Math.floor(st.mtimeMs), size: st.size };
        },
        async readDirectory(uri) {
          const entries = await fs.readdir(mapRemoteToDisk(uri), { withFileTypes: true });
          return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
        },
        async readFile(uri) {
          return fs.readFile(mapRemoteToDisk(uri));
        },
        async createDirectory(uri) {
          await fs.mkdir(mapRemoteToDisk(uri), { recursive: true });
        },
        async writeFile(uri, buf) {
          await fs.writeFile(mapRemoteToDisk(uri), buf);
        },
        async delete(uri) {
          await fs.unlink(mapRemoteToDisk(uri));
        },
      },
    },
  };

  try {
    const synced = await syncRemoteMirrorOnce(fakeVscode, localDataDir);
    assert.equal(synced.active, true);

    const initial = await getRemoteDeviceSettings(fakeVscode, localDataDir, synced.deviceId);
    assert.equal(initial.ok, true);
    assert.equal(initial.settings.syncMode, 'local-only');

    const updated = await updateRemoteDeviceSettings(fakeVscode, localDataDir, synced.deviceId, {
      syncMode: 'both',
      syncDir: '/home/user/Sync/agy',
      webdav: {
        url: 'http://198.51.100.10/webdav',
        remotePath: '/agy-sync-dashboard',
        username: 'user',
        password: 'remote-secret',
      },
      deviceName: 'Workstation-A',
      syncIntervalMs: 300000,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.settings.syncMode, 'both');
    assert.equal(updated.settings.webdav.hasPassword, true);
    assert.equal(updated.settings.deviceName, 'Workstation-A');

    // Blank password in draft preserves existing remote password for testing/saving
    const draft = await buildRemoteWebDavDraft(fakeVscode, localDataDir, synced.deviceId, {
      webdav: { url: 'http://198.51.100.10/webdav', remotePath: '/agy-sync-dashboard', username: 'user' },
    });
    assert.equal(draft.webdav.password, 'remote-secret');

    // Test remote folder probe + peer discovery
    const folderRes = await testRemoteDeviceFolder(fakeVscode, localDataDir, synced.deviceId, '~/Sync/agy');
    assert.equal(folderRes.ok, true);
    assert.deepEqual(folderRes.deviceFiles, ['peer-a.json']);

    // Clear password removes saved remote credential
    const cleared = await updateRemoteDeviceSettings(fakeVscode, localDataDir, synced.deviceId, {
      webdav: { clearPassword: true },
    });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.settings.webdav.hasPassword, false);

    // Proposed-API remoteAuthority getter throwing in packaged VSIX must degrade cleanly to authority-missing
    const emptyWindowVscode = {
      env: {
        remoteName: 'ssh-remote',
        extensionKind: 1,
        get remoteAuthority() {
          throw new Error("Extension 'reona-ou.agy-sync-dashboard' CANNOT use API proposal: resolvers.");
        },
      },
      workspace: { workspaceFolders: [] },
    };
    const emptyRes = await syncRemoteMirrorOnce(emptyWindowVscode, localDataDir);
    assert.equal(emptyRes.active, false);
    assert.equal(emptyRes.isRemote, true);
    assert.equal(emptyRes.reason, 'authority-missing');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('remote-mirror discovers remote daemon hub_*.json, skips dead PIDs, forwards port via asExternalUri, and caches verified RPC endpoint', async () => {
  const http = require('node:http');
  const { createRemoteMirrorManager } = require('../vscode-extension/remote-mirror.cjs');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-rpc-ext-'));
  const remoteDiskRoot = path.join(tmpRoot, 'remote-fs');
  const localDataDir = path.join(tmpRoot, 'local-data');
  const homeRel = path.join('home', 'user');
  const daemonDir = path.join(remoteDiskRoot, homeRel, '.gemini', 'antigravity', 'daemon');
  await fs.mkdir(path.join(remoteDiskRoot, homeRel, '.gemini', 'antigravity', 'conversations'), { recursive: true });
  await fs.mkdir(daemonDir, { recursive: true });
  await fs.mkdir(path.join(remoteDiskRoot, 'proc', 'self'), { recursive: true });
  await fs.mkdir(path.join(remoteDiskRoot, 'proc', '22222'), { recursive: true });

  await fs.writeFile(
    path.join(daemonDir, 'hub_11111.json'),
    JSON.stringify({ pid: 11111, httpPort: 11111, httpsPort: 11112, csrfToken: 'dead-tok' }),
    'utf8'
  );
  await fs.writeFile(
    path.join(daemonDir, 'hub_44123.json'),
    JSON.stringify({ pid: 22222, httpPort: 44123, httpsPort: 35013, lsVersion: '2.37.0', csrfToken: 'ssh-live-tok' }),
    'utf8'
  );

  const server = http.createServer((req, res) => {
    if (req.headers['x-codeium-csrf-token'] !== 'ssh-live-tok') {
      res.writeHead(403);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ userStatus: { email: 'ssh@example.com' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const forwardedPort = server.address().port;

  let forwardCalls = [];
  const mapRemoteToDisk = (uri) => path.join(remoteDiskRoot, ...String(uri.path || '/').split('/').filter(Boolean));
  const fakeVscode = {
    env: {
      remoteName: 'ssh-remote',
      extensionKind: 1,
      async asExternalUri(uri) {
        const s = uri.toString();
        forwardCalls.push(s);
        if (s.includes(':44123')) {
          return { toString: () => `http://127.0.0.1:${forwardedPort}/` };
        }
        return uri;
      },
    },
    Uri: {
      from({ scheme, authority, path: p }) {
        return { scheme, authority, path: p };
      },
      parse(str) {
        return { toString: () => str };
      },
    },
    workspace: {
      workspaceFolders: [{ uri: { scheme: 'vscode-remote', authority: 'ssh-remote+GPU-Workstation', path: '/home/user/work' } }],
      fs: {
        async stat(uri) {
          const st = await fs.stat(mapRemoteToDisk(uri));
          return { type: st.isDirectory() ? 2 : 1, mtime: Math.floor(st.mtimeMs), size: st.size };
        },
        async readDirectory(uri) {
          const entries = await fs.readdir(mapRemoteToDisk(uri), { withFileTypes: true });
          return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
        },
        async readFile(uri) {
          return fs.readFile(mapRemoteToDisk(uri));
        },
        async writeFile(uri, buf) {
          await fs.mkdir(path.dirname(mapRemoteToDisk(uri)), { recursive: true });
          await fs.writeFile(mapRemoteToDisk(uri), buf);
        },
      },
    },
  };

  try {
    const manager = createRemoteMirrorManager({ vscode: fakeVscode, localDataDir });
    const syncRes = await manager.syncNow();
    assert.equal(syncRes.active, true);

    const ep1 = await manager.ensureRpcEndpoint();
    assert.ok(ep1);
    assert.equal(ep1.host, '127.0.0.1');
    assert.equal(ep1.port, forwardedPort);
    assert.equal(ep1.csrf, 'ssh-live-tok');
    assert.equal(ep1.remotePid, 22222);
    assert.equal(ep1.remotePort, 44123);
    assert.equal(ep1.hostAlias, 'GPU-Workstation');
    assert.deepEqual(forwardCalls, ['http://127.0.0.1:44123']);

    // Second call reuses verified forwarded port without re-invoking asExternalUri
    const ep2 = await manager.ensureRpcEndpoint();
    assert.deepEqual(ep2, ep1);
    assert.deepEqual(forwardCalls, ['http://127.0.0.1:44123']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('remote settings keep the vault reference the remote sidecar wrote instead of asking again', async () => {
  const { getRemoteDeviceSettings, updateRemoteDeviceSettings } = require('../vscode-extension/remote-mirror.cjs');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-cred-'));
  const remoteDiskRoot = path.join(tmpRoot, 'remote-fs');
  const localDataDir = path.join(tmpRoot, 'local-data');
  const remoteHome = '/home/user';
  const remoteDataDir = path.join(remoteDiskRoot, 'home', 'user', '.gemini', 'antigravity', 'sidecar_data', 'agy-sync-dashboard', 'dashboard', 'data');
  const deviceId = 'labnode-abc123';

  try {
    await fs.mkdir(remoteDataDir, { recursive: true });
    // Shape written by the remote sidecar: plaintext stripped, reference kept.
    await fs.writeFile(
      path.join(remoteDataDir, 'device.json'),
      JSON.stringify({ deviceId, deviceName: 'LabNode', hostname: 'lab-node', platform: 'linux', arch: 'x64' }, null, 2),
      'utf8'
    );
    await fs.writeFile(
      path.join(remoteDataDir, 'config.json'),
      JSON.stringify(
        {
          syncMode: 'webdav',
          syncDir: '',
          deviceName: 'LabNode',
          language: 'zh-CN',
          syncIntervalMs: 600_000,
          webdav: {
            url: 'http://198.51.100.10/webdav',
            remotePath: '/agy-sync-dashboard',
            username: 'user',
            password: '',
            passwordRef: 'webdav:deadbeefdeadbeefdead',
            passwordStore: 'secret-service',
            encryption: 'auto',
          },
          updatedAt: 1,
        },
        null,
        2
      ),
      'utf8'
    );
    await fs.mkdir(path.join(localDataDir, 'remote-mirrors', deviceId), { recursive: true });
    await fs.writeFile(
      path.join(localDataDir, 'remote-mirrors', deviceId, 'meta.json'),
      JSON.stringify({ deviceId, deviceName: 'LabNode', authority: 'ssh-remote+lab-node', remoteHome }, null, 2),
      'utf8'
    );

    const mapRemoteToDisk = (uri) => path.join(remoteDiskRoot, ...String(uri.path || '/').split('/').filter(Boolean));
    const fakeVscode = {
      env: { remoteName: 'ssh-remote', extensionKind: 1 },
      Uri: {
        from({ scheme, authority, path: p }) {
          return { scheme, authority, path: p };
        },
      },
      workspace: {
        workspaceFolders: [{ uri: { scheme: 'vscode-remote', authority: 'ssh-remote+lab-node', path: '/home/user/agents' } }],
        fs: {
          async stat(uri) {
            const st = await fs.stat(mapRemoteToDisk(uri));
            return { type: st.isDirectory() ? 2 : 1, mtime: Math.floor(st.mtimeMs), size: st.size };
          },
          async readDirectory(uri) {
            const entries = await fs.readdir(mapRemoteToDisk(uri), { withFileTypes: true });
            return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
          },
          async readFile(uri) {
            return fs.readFile(mapRemoteToDisk(uri));
          },
          async createDirectory(uri) {
            await fs.mkdir(mapRemoteToDisk(uri), { recursive: true });
          },
          async writeFile(uri, buf) {
            await fs.writeFile(mapRemoteToDisk(uri), buf);
          },
          async delete(uri) {
            await fs.unlink(mapRemoteToDisk(uri));
          },
        },
      },
    };
    const readRemoteConfig = async () =>
      JSON.parse(await fs.readFile(path.join(remoteDataDir, 'config.json'), 'utf8'));

    const initial = await getRemoteDeviceSettings(fakeVscode, localDataDir, deviceId);
    assert.equal(initial.ok, true);
    assert.equal(initial.settings.webdav.hasPassword, true, 'a vault reference is a saved password');
    assert.equal(initial.settings.webdav.passwordStore, 'secret-service');
    assert.equal(initial.settings.webdav.password, undefined, 'reference must never leak to the webview');

    // Editing anything unrelated must not drop the credential handoff.
    const renamed = await updateRemoteDeviceSettings(fakeVscode, localDataDir, deviceId, { deviceName: 'LabNode-2' });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.settings.webdav.hasPassword, true);
    let disk = await readRemoteConfig();
    assert.equal(disk.webdav.passwordRef, 'webdav:deadbeefdeadbeefdead');
    assert.equal(disk.webdav.passwordStore, 'secret-service');
    assert.equal(disk.webdav.password, '');

    // A newly typed password must invalidate the stale reference so the remote re-stores it.
    const retyped = await updateRemoteDeviceSettings(fakeVscode, localDataDir, deviceId, {
      webdav: { url: 'http://198.51.100.10/webdav', remotePath: '/agy-sync-dashboard', username: 'user', password: 'brand-new' },
    });
    assert.equal(retyped.ok, true);
    assert.equal(retyped.settings.webdav.hasPassword, true);
    disk = await readRemoteConfig();
    assert.equal(disk.webdav.password, 'brand-new');
    assert.equal(disk.webdav.passwordRef, '');

    // Changing the target server drops both the plaintext and the reference.
    const retargeted = await updateRemoteDeviceSettings(fakeVscode, localDataDir, deviceId, {
      webdav: { url: 'http://203.0.113.20/webdav' },
    });
    assert.equal(retargeted.ok, true);
    assert.equal(retargeted.settings.webdav.hasPassword, false);
    disk = await readRemoteConfig();
    assert.equal(disk.webdav.password, '');
    assert.equal(disk.webdav.passwordRef, '');
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('remote-mirror detects peer self-sync from remote config.json and persists peerSelfSync in meta.json', async () => {
  const {
    isRemoteSelfSyncActive,
    syncRemoteMirrorOnce,
    updateRemoteDeviceSettings,
  } = require('../vscode-extension/remote-mirror.cjs');

  assert.equal(isRemoteSelfSyncActive(null), false);
  assert.equal(isRemoteSelfSyncActive({ syncMode: 'local-only' }), false);
  assert.equal(isRemoteSelfSyncActive({ syncMode: 'webdav', webdav: { url: '' } }), false);
  assert.equal(isRemoteSelfSyncActive({ syncMode: 'webdav', webdav: { url: 'http://198.51.100.10/webdav' } }), true);
  assert.equal(isRemoteSelfSyncActive({ syncMode: 'folder', syncDir: '/home/user/Sync' }), true);
  assert.equal(isRemoteSelfSyncActive({ syncMode: 'both', syncDir: '/home/user/Sync' }), true);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-selfsync-'));
  const remoteDiskRoot = path.join(tmpRoot, 'remote-fs');
  const localDataDir = path.join(tmpRoot, 'local-data');
  const remoteDataDir = path.join(
    remoteDiskRoot,
    'home',
    'user',
    '.gemini',
    'antigravity',
    'sidecar_data',
    'agy-sync-dashboard',
    'dashboard',
    'data'
  );
  const deviceId = 'labnode-self11';

  try {
    await fs.mkdir(path.join(remoteDiskRoot, 'home', 'user', '.gemini', 'antigravity', 'conversations'), { recursive: true });
    await fs.mkdir(remoteDataDir, { recursive: true });
    await fs.writeFile(
      path.join(remoteDataDir, 'device.json'),
      JSON.stringify({ deviceId, deviceName: 'LabNode', hostname: 'lab-node', platform: 'linux', arch: 'x64' }, null, 2),
      'utf8'
    );
    await fs.writeFile(
      path.join(remoteDataDir, 'config.json'),
      JSON.stringify({ syncMode: 'local-only', syncDir: '', webdav: { url: '' } }, null, 2),
      'utf8'
    );

    const mapRemoteToDisk = (uri) => path.join(remoteDiskRoot, ...String(uri.path || '/').split('/').filter(Boolean));
    const fakeVscode = {
      env: { remoteName: 'ssh-remote', extensionKind: 1 },
      Uri: {
        from({ scheme, authority, path: p }) {
          return { scheme, authority, path: p };
        },
      },
      workspace: {
        workspaceFolders: [{ uri: { scheme: 'vscode-remote', authority: 'ssh-remote+lab-node', path: '/home/user/work' } }],
        fs: {
          async stat(uri) {
            const st = await fs.stat(mapRemoteToDisk(uri));
            return { type: st.isDirectory() ? 2 : 1, mtime: Math.floor(st.mtimeMs), size: st.size };
          },
          async readDirectory(uri) {
            const entries = await fs.readdir(mapRemoteToDisk(uri), { withFileTypes: true });
            return entries.map((e) => [e.name, e.isDirectory() ? 2 : 1]);
          },
          async readFile(uri) {
            return fs.readFile(mapRemoteToDisk(uri));
          },
          async createDirectory(uri) {
            await fs.mkdir(mapRemoteToDisk(uri), { recursive: true });
          },
          async writeFile(uri, buf) {
            await fs.writeFile(mapRemoteToDisk(uri), buf);
          },
        },
      },
    };

    const metaFile = path.join(localDataDir, 'remote-mirrors', deviceId, 'meta.json');
    const cachedIdentities = new Map();
    const res1 = await syncRemoteMirrorOnce(fakeVscode, localDataDir, { cachedIdentities });
    assert.equal(res1.active, true);
    assert.equal(res1.peerSelfSync, false);
    assert.equal(JSON.parse(await fs.readFile(metaFile, 'utf8')).peerSelfSync, false);

    // Enabling WebDAV on the remote host must update meta.json immediately even with cached identity and <60s elapsed.
    await fs.writeFile(
      path.join(remoteDataDir, 'config.json'),
      JSON.stringify({ syncMode: 'webdav', syncDir: '', webdav: { url: 'http://198.51.100.10/webdav' } }, null, 2),
      'utf8'
    );
    const res2 = await syncRemoteMirrorOnce(fakeVscode, localDataDir, { cachedIdentities });
    assert.equal(res2.peerSelfSync, true);
    assert.equal(JSON.parse(await fs.readFile(metaFile, 'utf8')).peerSelfSync, true);

    // Turning off sync via updateRemoteDeviceSettings also flips peerSelfSync in local meta.json right away.
    const upd = await updateRemoteDeviceSettings(fakeVscode, localDataDir, deviceId, { syncMode: 'local-only' });
    assert.equal(upd.ok, true);
    assert.equal(JSON.parse(await fs.readFile(metaFile, 'utf8')).peerSelfSync, false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
