import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SyncManager } from '../sidecars/dashboard/sync.mjs';
import { WebDavSyncClient } from '../sidecars/dashboard/webdav.mjs';
import {
  decryptSnapshot,
  encryptSnapshot,
  generateDeviceKeyPair,
  isEncryptedEnvelope,
} from '../sidecars/dashboard/e2e.mjs';
import { sanitizePeerSnapshot, sanitizeSnapshotForRemote } from '../sidecars/dashboard/snapshot-sanitizer.mjs';
import { describeWebDavTransport } from '../sidecars/dashboard/transport.mjs';
import { createDashboardService, createStandaloneHttpServer } from '../sidecars/dashboard/main.mjs';
import { extractTarGzBuffer } from '../sidecars/dashboard/updater.mjs';
import zlib from 'node:zlib';

process.env.AG_SYNC_SECRET_STORE = 'file';

function fakeCollector(title = 'Local title') {
  const now = Date.now();
  return {
    async collect() {
      return {
        collectedAt: now,
        conversationCount: 1,
        totals: {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 15,
          generations: 1,
          cacheHitRate: 0,
        },
        latestGeneration: null,
        byDate: {},
        byModel: {},
        recentConversations: [
          {
            conversationId: `c-${title}`,
            title,
            totalTokens: 15,
            generations: 1,
            lastModifiedMs: now,
            modelId: 'm',
            displayName: 'M',
          },
        ],
      };
    },
  };
}

function validSnapshot(overrides = {}) {
  const now = Date.now();
  return {
    schemaVersion: 1,
    deviceId: 'peer-1',
    deviceName: 'Peer',
    updatedAt: now,
    local: {
      collectedAt: now,
      conversationCount: 1,
      totals: { totalTokens: 100, generations: 1 },
      recentConversations: [],
    },
    ...overrides,
  };
}

test('E2E envelope encrypts for recipients, rejects tampering and non-recipients', () => {
  const alice = generateDeviceKeyPair();
  const bob = generateDeviceKeyPair();
  const eve = generateDeviceKeyPair();
  const snapshot = validSnapshot({ deviceId: 'alice-1' });
  const envelope = encryptSnapshot(snapshot, {
    senderId: 'alice-1',
    privateKey: alice.privateKey,
    publicKey: alice.publicKey,
    recipients: [{ deviceId: 'bob-1', publicKey: bob.publicKey }],
  });
  assert.equal(isEncryptedEnvelope(envelope), true);
  assert.ok(envelope.recipients['alice-1']);
  assert.ok(envelope.recipients['bob-1']);
  assert.equal(JSON.stringify(envelope).includes('Peer'), false);

  const decoded = decryptSnapshot(envelope, { recipientId: 'bob-1', privateKey: bob.privateKey });
  assert.equal(decoded.deviceId, 'alice-1');

  const tampered = { ...envelope, data: Buffer.from('tampered').toString('base64') };
  assert.throws(() => decryptSnapshot(tampered, { recipientId: 'bob-1', privateKey: bob.privateKey }));

  assert.throws(
    () => decryptSnapshot(envelope, { recipientId: 'eve-1', privateKey: eve.privateKey }),
    (err) => err.code === 'not-recipient'
  );
});

test('snapshot sanitizer bounds peer data and redacts titles for plaintext uploads', () => {
  const now = Date.now();
  assert.equal(sanitizePeerSnapshot(validSnapshot({ updatedAt: now + 10 * 60_000 })), null);
  const huge = sanitizePeerSnapshot(
    validSnapshot({
      local: {
        collectedAt: now,
        conversationCount: 1e20,
        totals: { totalTokens: -5 },
        recentConversations: [{ conversationId: 'c1', title: 'x'.repeat(1000) }],
      },
    })
  );
  assert.equal(huge.local.totals.totalTokens, 0);
  assert.equal(huge.local.conversationCount, 0);
  assert.equal(huge.local.recentConversations[0].title.length, 240);

  const redacted = sanitizeSnapshotForRemote(validSnapshot({ local: { ...validSnapshot().local, recentConversations: [{ conversationId: 'secret', title: 'Very secret' }] } }), { redactTitles: true });
  assert.equal(redacted.local.recentConversations[0].title, '');
  assert.equal(redacted.local.recentConversations[0].titleRedacted, true);
  assert.match(redacted.local.recentConversations[0].conversationId, /^ref-[a-f0-9]{8}$/);
});

test('transport classifier warns on plain HTTP but allows loopback and Tailscale', () => {
  assert.equal(describeWebDavTransport('https://dav.example.com/dav').kind, 'https');
  assert.equal(describeWebDavTransport('http://127.0.0.1:5244/dav').kind, 'loopback');
  assert.equal(describeWebDavTransport('http://100.64.1.2/webdav').kind, 'tailscale');
  assert.equal(describeWebDavTransport('http://nas.local/webdav').warning, true);
});

test('secret store migrates a legacy plaintext config and keeps the password out of config.json', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-secret-'));
  try {
    const now = Date.now();
    await fs.writeFile(
      path.join(dir, 'config.json'),
      JSON.stringify({
        syncMode: 'webdav',
        webdav: {
          url: 'http://127.0.0.1:9/dav',
          remotePath: '/agy-sync-dashboard',
          username: 'u',
          password: 'legacy-pass',
        },
        deviceName: 'Test',
        language: 'zh-CN',
        syncIntervalMs: 30_000,
        checkUpdatesOnStartup: true,
        updatedAt: now,
      }),
      'utf8'
    );
    await fs.writeFile(
      path.join(dir, 'device.json'),
      JSON.stringify({ deviceId: 'test-device-1', deviceName: 'Test', platform: process.platform, arch: process.arch }),
      'utf8'
    );
    const manager = new SyncManager({
      dataDir: dir,
      paths: { pluginDataDir: dir, conversationsDir: path.join(dir, 'c'), summariesDb: path.join(dir, 's.db') },
      collector: fakeCollector(),
    });
    const { config, device } = await manager.ensureIdentityAndConfig();
    assert.equal(config.webdav.password, 'legacy-pass');
    assert.ok(config.webdav.passwordRef);
    assert.ok(device.instanceId);
    assert.ok(device.encPrivateKey);
    assert.ok(device.encPublicKey);
    const disk = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(disk.webdav.password, '');
    assert.ok(disk.webdav.passwordRef);
    assert.equal(disk.webdav.encryption, 'auto');
    assert.equal(await manager.secretStore.get(disk.webdav.passwordRef), 'legacy-pass');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function createDavServer(initialFiles = new Map()) {
  const files = new Map(initialFiles);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    if (req.method === 'MKCOL') {
      res.writeHead(201);
      res.end();
      return;
    }
    if (req.method === 'PROPFIND') {
      const norm = p.endsWith('/') ? p : `${p}/`;
      let xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${norm}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`;
      if ((req.headers.depth || '1') !== '0') {
        for (const [filePath, body] of files.entries()) {
          if (!filePath.startsWith(norm)) continue;
          const etag = `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 12)}"`;
          xml += `<D:response><D:href>${filePath}</D:href><D:propstat><D:prop><D:getetag>${etag}</D:getetag><D:getlastmodified>${new Date().toUTCString()}</D:getlastmodified></D:prop></D:propstat></D:response>`;
        }
      }
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }
    if (req.method === 'HEAD') {
      if (!files.has(p)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const body = files.get(p);
      res.writeHead(200, {
        etag: `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 12)}"`,
        'Content-Length': Buffer.byteLength(body),
      });
      res.end();
      return;
    }
    if (req.method === 'GET') {
      if (!files.has(p)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(files.get(p));
      return;
    }
    if (req.method === 'PUT') {
      let body = '';
      for await (const chunk of req) body += chunk;
      files.set(p, body);
      res.writeHead(201, {
        etag: `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 12)}"`,
      });
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });
  return { server, files };
}

function makeManager(tmpRoot, name, title) {
  const dir = path.join(tmpRoot, name);
  return new SyncManager({
    dataDir: dir,
    paths: { pluginDataDir: dir, conversationsDir: path.join(dir, 'c'), summariesDb: path.join(dir, 's.db') },
    collector: fakeCollector(title),
    minWebDavIntervalMs: 0,
  });
}

test('WebDAV upload uses If-Match and skips overwrite on a 412 device conflict', async () => {
  let putHeaders = null;
  const client = new WebDavSyncClient({
    fetchImpl: async (url, options = {}) => {
      if (options.method === 'PROPFIND') {
        return new Response('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/agy-sync-dashboard/devices/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response></D:multistatus>', {
          status: 207,
          headers: { 'Content-Type': 'application/xml' },
        });
      }
      if (options.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { etag: '"v1"' } });
      }
      if (options.method === 'PUT') {
        putHeaders = options.headers;
        return new Response('precondition failed', { status: 412 });
      }
      return new Response('', { status: 404 });
    },
  });
  const result = await client.uploadSnapshot(
    { url: 'http://127.0.0.1:9/dav', remotePath: '/agy-sync-dashboard', username: 'u', password: 'p' },
    validSnapshot({ deviceId: 'local-1' }),
    {
      forceUpload: true,
      onPreconditionFailed: async () => ({ skip: true }),
    }
  );
  assert.equal(putHeaders['If-Match'], '"v1"');
  assert.equal(result.conflict, true);
  assert.equal(result.skipped, true);
});

test('two devices converge with zero-config E2E and keep titles out of remote files', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-e2e-test-'));
  const { server, files } = createDavServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const cfg = {
      syncMode: 'webdav',
      webdav: {
        url: `http://127.0.0.1:${port}/dav`,
        remotePath: '/agy-sync-dashboard',
        username: 'u',
        password: 'p',
      },
    };
    const a = makeManager(tmpRoot, 'a', 'Secret A');
    const b = makeManager(tmpRoot, 'b', 'Secret B');
    await a.updateSettings(cfg);
    await b.updateSettings(cfg);
    for (let i = 0; i < 3; i += 1) {
      await a.syncOnce({ forceWebDav: true });
      await b.syncOnce({ forceWebDav: true });
    }
    const aFinal = await a.syncOnce({ forceWebDav: true });
    const bFinal = await b.syncOnce({ forceWebDav: true });
    assert.equal(aFinal.merged.deviceCount, 2);
    assert.equal(bFinal.merged.deviceCount, 2);
    assert.ok(aFinal.merged.recentConversations.some((c) => c.title === 'Secret B'));
    assert.ok(bFinal.merged.recentConversations.some((c) => c.title === 'Secret A'));

    const snapshots = [...files.entries()].filter(([name]) => name.endsWith('.json'));
    assert.equal(snapshots.length, 2);
    for (const [, body] of snapshots) {
      assert.equal(body.includes('Secret A') || body.includes('Secret B'), false);
      assert.match(body, /"v":\s*2/);
    }
    const pubFiles = [...files.keys()].filter((name) => name.endsWith('.pub'));
    assert.equal(pubFiles.length, 2);
    assert.equal(aFinal.syncStatus.encryption, 'auto');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('disabling E2E uploads redacted plaintext instead of conversation titles', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-redact-test-'));
  const { server, files } = createDavServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const manager = makeManager(tmpRoot, 'local', 'Sensitive local title');
    await manager.updateSettings({
      syncMode: 'webdav',
      webdav: {
        url: `http://127.0.0.1:${port}/dav`,
        remotePath: '/agy-sync-dashboard',
        username: 'u',
        password: 'p',
        encryption: 'off',
      },
    });
    const synced = await manager.syncOnce({ forceWebDav: true });
    assert.ok(synced.merged.recentConversations.some((c) => c.title === 'Sensitive local title'));
    const own = [...files.entries()].find(([name]) => name.endsWith('.json'));
    assert.ok(own);
    assert.equal(own[1].includes('Sensitive local title'), false);
    assert.match(own[1], /"titleRedacted":\s*true/);
    assert.equal(/"v":\s*2/.test(own[1]), false);
    assert.equal(files.size, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('legacy plaintext peer snapshots remain readable after the encrypted upgrade', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-legacy-test-'));
  const now = Date.now();
  const legacyPath = '/dav/agy-sync-dashboard/devices/legacy-peer-1.json';
  const { server, files } = createDavServer(
    new Map([
      [
        legacyPath,
        JSON.stringify({
          schemaVersion: 1,
          deviceId: 'legacy-peer-1',
          deviceName: 'Legacy Peer',
          updatedAt: now,
          local: {
            collectedAt: now,
            conversationCount: 1,
            totals: { totalTokens: 500, generations: 1 },
            recentConversations: [{ conversationId: 'legacy-c1', title: 'Legacy title', totalTokens: 500 }],
          },
        }),
      ],
    ])
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const manager = makeManager(tmpRoot, 'local', 'Local title');
    await manager.updateSettings({
      syncMode: 'webdav',
      webdav: {
        url: `http://127.0.0.1:${port}/dav`,
        remotePath: '/agy-sync-dashboard',
        username: 'u',
        password: 'p',
      },
    });
    const synced = await manager.syncOnce({ forceWebDav: true });
    assert.equal(synced.merged.deviceCount, 2);
    assert.ok(synced.merged.recentConversations.some((c) => c.title === 'Legacy title'));
    assert.ok(files.get(legacyPath).includes('Legacy title'));
    const own = [...files.entries()].find(([name]) => name.endsWith('.json') && !name.endsWith('legacy-peer-1.json'));
    assert.ok(own);
    assert.match(own[1], /"v":\s*2/);
    assert.equal(own[1].includes('Local title'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('E2E rejects forged envelopes claiming a pinned sender publicKey without sender privateKey', () => {
  const alice = generateDeviceKeyPair();
  const bob = generateDeviceKeyPair();
  const eve = generateDeviceKeyPair();
  const snapshot = validSnapshot({ deviceId: 'alice-1' });
  const forged = encryptSnapshot(snapshot, {
    senderId: 'alice-1',
    privateKey: eve.privateKey,
    publicKey: eve.publicKey,
    recipients: [{ deviceId: 'bob-1', publicKey: bob.publicKey }],
  });
  // Attacker replaces sender.publicKey with Alice's pinned key.
  forged.sender.publicKey = alice.publicKey;
  assert.throws(() =>
    decryptSnapshot(forged, {
      recipientId: 'bob-1',
      privateKey: bob.privateKey,
      knownSenderPublicKey: alice.publicKey,
    })
  );

  // Stripping senderAuth must be rejected by default to prevent downgrade.
  const downgraded = { ...forged };
  delete downgraded.senderAuth;
  assert.throws(
    () =>
      decryptSnapshot(downgraded, {
        recipientId: 'bob-1',
        privateKey: bob.privateKey,
        knownSenderPublicKey: alice.publicKey,
      }),
    (err) => err.code === 'unauthenticated-sender'
  );
});

test('standalone HTTP server blocks unauthenticated POST requests without same-origin or controlToken', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-auth-test-'));
  const manager = makeManager(tmpRoot, 'local', 'Auth test');
  const service = await createDashboardService({
    syncManager: manager,
    quotaClient: { async fetch() { return { connected: false, groups: [], fetchedAt: Date.now() }; } },
    paths: {
      pluginDataDir: path.join(tmpRoot, 'local'),
      pluginConfig: path.join(tmpRoot, 'cfg.json'),
      conversationsDir: path.join(tmpRoot, 'c'),
      summariesDb: path.join(tmpRoot, 's.db'),
    },
  });
  const server = createStandaloneHttpServer(service, { controlToken: 'secret-tok' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    // Missing both Origin and x-agy-sync-token must be rejected on all POST routes.
    for (const route of ['/api/sync', '/api/settings', '/api/settings/test', '/api/devices/archive']) {
      const res = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 403, `${route} must reject missing token`);
    }

    // Wrong token must be rejected.
    const badTok = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agy-sync-token': 'wrong' },
      body: '{}',
    });
    assert.equal(badTok.status, 403);

    // Valid token succeeds.
    const okTok = await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agy-sync-token': 'secret-tok' },
      body: '{}',
    });
    assert.equal(okTok.status, 200);

    // Browser same-origin succeeds.
    const okOrigin = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ language: 'en' }),
    });
    assert.equal(okOrigin.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('updateRemoteMirrorDeviceName rejects path traversal deviceIds', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-trav-test-'));
  try {
    const manager = makeManager(tmpRoot, 'local', 'Traversal test');
    await assert.rejects(() => manager.updateRemoteMirrorDeviceName('../outside', 'Evil'), /Invalid remote deviceId/);
    await assert.rejects(() => manager.updateRemoteMirrorDeviceName('a/b', 'Evil'), /Invalid remote deviceId/);
    await assert.rejects(() => manager.updateRemoteMirrorDeviceName('..', 'Evil'), /Invalid remote deviceId/);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('extractTarGzBuffer enforces maxBytes against oversized uncompressed payloads', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-tar-limit-'));
  try {
    const hugeZeros = Buffer.alloc(1024 * 64, 0);
    const gz = zlib.gzipSync(hugeZeros);
    await assert.rejects(() => extractTarGzBuffer(gz, tmpRoot, { maxBytes: 1024 }));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('WebDAV PROPFIND enforces response size limit', async () => {
  const client = new WebDavSyncClient({
    fetchImpl: async () =>
      new Response('x'.repeat(5 * 1024 * 1024), {
        status: 207,
        headers: { 'Content-Type': 'application/xml' },
      }),
  });
  client.ensuredKey = 'http://127.0.0.1:9/dav|/agy-sync-dashboard|u';
  await assert.rejects(
    () =>
      client.listRemoteDeviceFiles({
        url: 'http://127.0.0.1:9/dav',
        remotePath: '/agy-sync-dashboard',
        username: 'u',
        password: 'p',
      }),
    /Response too large/
  );
});
