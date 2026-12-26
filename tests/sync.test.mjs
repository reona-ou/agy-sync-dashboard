import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { computeCacheHitRate, toLocalDateKey } from '../sidecars/dashboard/collector.mjs';
import { discoverLanguageServer } from '../sidecars/dashboard/discovery.mjs';
import {
  MINUTE_MS,
  SLOT_MS,
  WINDOW_5H_MS,
  WINDOW_7D_MS,
  buildQuotaForecasts,
  classifyModelFamily,
  mergeCalibrationMaps,
} from '../sidecars/dashboard/forecast.mjs';
import { createDashboardService, createStandaloneHttpServer, pickNativeFolder } from '../sidecars/dashboard/main.mjs';
import {
  QuotaClient,
  normalizeQuotaSummary,
  normalizeTrajectorySummaries,
  parseRpcGeneratorContext,
} from '../sidecars/dashboard/quota.mjs';
import { SNAPSHOT_SCHEMA_VERSION, SyncManager, applyCyclePeriodsToMerged, mergeDeviceSnapshots } from '../sidecars/dashboard/sync.mjs';
import { sanitizePeerSnapshot } from '../sidecars/dashboard/snapshot-sanitizer.mjs';
import { PriceBook } from '../sidecars/dashboard/pricing.mjs';
import { compareSemver, extractTarGzBuffer, isAllowedGitHubUrl } from '../sidecars/dashboard/updater.mjs';
import { parsePropfindXml } from '../sidecars/dashboard/webdav.mjs';

test('mergeDeviceSnapshots sums multiple devices additively and computes blended cache rate', () => {
  const now = Date.now();
  const today = toLocalDateKey(now);

  const devA = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'win-aaa111',
    deviceName: 'Windows PC',
    platform: 'win32',
    updatedAt: now,
    local: {
      collectedAt: now,
      conversationCount: 3,
      totals: {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 3000,
        cacheWriteTokens: 0,
        thinkingTokens: 50,
        totalTokens: 4500,
        generations: 4,
      },
      byDate: {
        [today]: {
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
          thinkingTokens: 50,
          totalTokens: 4500,
          generations: 4,
        },
      },
      byModel: {
        'gemini-4-hydrogen': {
          modelId: 'gemini-4-hydrogen',
          displayName: 'Gemini 4 Flash',
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
          thinkingTokens: 50,
          totalTokens: 4500,
          generations: 4,
        },
      },
      recentConversations: [{ conversationId: 'c1', title: 'Task A', totalTokens: 4500, generations: 4, lastModifiedMs: now }],
    },
  };

  const devB = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'mac-bbb222',
    deviceName: 'MacBook Pro',
    platform: 'darwin',
    updatedAt: now - 10_000,
    local: {
      collectedAt: now - 10_000,
      conversationCount: 2,
      totals: {
        inputTokens: 2000,
        outputTokens: 1000,
        cacheReadTokens: 7000,
        cacheWriteTokens: 0,
        thinkingTokens: 100,
        totalTokens: 10000,
        generations: 6,
      },
      byDate: {
        [today]: {
          inputTokens: 2000,
          outputTokens: 1000,
          cacheReadTokens: 7000,
          cacheWriteTokens: 0,
          thinkingTokens: 100,
          totalTokens: 10000,
          generations: 6,
        },
      },
      byModel: {
        'gemini-4-hydrogen': {
          modelId: 'gemini-4-hydrogen',
          displayName: 'Gemini 4 Flash',
          inputTokens: 2000,
          outputTokens: 1000,
          cacheReadTokens: 7000,
          cacheWriteTokens: 0,
          thinkingTokens: 100,
          totalTokens: 10000,
          generations: 6,
        },
      },
      recentConversations: [{ conversationId: 'c2', title: 'Task B', totalTokens: 10000, generations: 6, lastModifiedMs: now - 10_000 }],
    },
  };

  const merged = mergeDeviceSnapshots([devA, devB], 'win-aaa111', now);
  assert.equal(merged.deviceCount, 2);
  assert.equal(merged.conversationCount, 5);
  assert.equal(merged.totals.totalTokens, 14500);
  assert.equal(merged.today.totalTokens, 14500);
  // Blended cache hit = (3000 + 7000) / (1000 + 2000 + 3000 + 7000) = 10000 / 13000
  assert.ok(Math.abs(merged.totals.cacheHitRate - 10000 / 13000) < 0.001);
  assert.equal(merged.devices[0].deviceId, 'win-aaa111');
  assert.equal(merged.devices[0].isCurrent, true);
  assert.equal(merged.models.length, 1);
  assert.equal(merged.models[0].totalTokens, 14500);
});

test('SyncManager writes atomic device snapshots, ignores Syncthing conflict/temp files, and keeps persistent deviceId', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-sync-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const syncDir = path.join(tmpRoot, 'sync');
    const devicesDir = path.join(syncDir, 'devices');
    await fs.mkdir(devicesDir, { recursive: true });

    const now = Date.now();
    const today = toLocalDateKey(now);

    const fakeCollector = {
      async collect() {
        return {
          collectedAt: now,
          conversationCount: 1,
          totals: {
            inputTokens: 200,
            outputTokens: 100,
            cacheReadTokens: 700,
            cacheWriteTokens: 0,
            thinkingTokens: 20,
            totalTokens: 1000,
            generations: 2,
            cacheHitRate: 700 / 900,
          },
          latestGeneration: null,
          byDate: {
            [today]: { inputTokens: 200, outputTokens: 100, cacheReadTokens: 700, cacheWriteTokens: 0, thinkingTokens: 20, totalTokens: 1000, generations: 2 },
          },
          byModel: {},
          recentConversations: [],
        };
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'convs'), summariesDb: path.join(tmpRoot, 's.db') },
      collector: fakeCollector,
      dataDir,
    });

    await manager.updateSettings({ syncDir, deviceName: 'Office Win' });
    const firstId = manager.lastMerged.device.deviceId;

    // Seed peer device + Syncthing junk files
    await fs.writeFile(
      path.join(devicesDir, 'linux-box-999999.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'linux-box-999999',
        deviceName: 'Linux Dev',
        platform: 'linux',
        updatedAt: now - 5000,
        local: {
          collectedAt: now - 5000,
          conversationCount: 4,
          totals: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 350, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 500, generations: 1 },
          byDate: {},
          byModel: {},
          recentConversations: [],
        },
      }),
      'utf8'
    );
    await fs.writeFile(path.join(devicesDir, '.syncthing.linux-box-999999.tmp'), '{}', 'utf8');
    await fs.writeFile(path.join(devicesDir, 'linux-box-999999.sync-conflict-20261118.json'), '{}', 'utf8');
    await fs.writeFile(path.join(devicesDir, 'corrupt.json'), '{not json', 'utf8');

    await manager.updateSettings({ deviceName: 'Office Win Renamed' });
    const secondId = manager.lastMerged.device.deviceId;
    assert.equal(secondId, firstId);
    assert.equal(manager.lastMerged.merged.deviceCount, 2);
    assert.equal(manager.lastMerged.merged.totals.totalTokens, 1500);
    assert.deepEqual(manager.lastMerged.syncStatus.conflictFiles, ['linux-box-999999.sync-conflict-20261118.json']);

    // Also verify standalone HTTP endpoints work cleanly
    const service = await createDashboardService({
      paths: { pluginDataDir: dataDir, pluginConfig: path.join(tmpRoot, 'cfg.json'), conversationsDir: path.join(tmpRoot, 'convs'), summariesDb: path.join(tmpRoot, 's.db') },
      syncManager: manager,
      quotaClient: { async fetch() { return { connected: false, groups: [], fetchedAt: Date.now() }; } },
    });

    const server = createStandaloneHttpServer(service, { controlToken: 'tok123' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address();
      const dashRes = await fetch(`http://127.0.0.1:${port}/api/dashboard`);
      assert.equal(dashRes.status, 200);
      const dash = await dashRes.json();
      assert.equal(dash.merged.totals.totalTokens, 1500);
      assert.match(String(dash.appVersion || ''), /^\d+\.\d+\.\d+/);
      assert.ok(dash.nodeVersion);

      const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /role="tablist"/);
      assert.match(html, /id="settings-version"/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('normalizeQuotaSummary parses RetrieveUserQuotaSummary response.groups.buckets', () => {
  const sample = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.89, resetTime: '2026-11-25T03:25:25Z' },
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.92, resetTime: '2026-11-18T13:25:25Z' },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1, resetTime: '2026-11-25T09:05:35Z' },
            { bucketId: '3p-5h', window: '5h', remainingFraction: 1, resetTime: '2026-11-18T14:05:35Z' },
          ],
        },
      ],
    },
  };

  const groups = normalizeQuotaSummary(sample);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].family, 'gemini');
  assert.equal(groups[0].windows[0].kind, '5h');
  assert.equal(groups[0].windows[1].kind, 'weekly');
  assert.equal(groups[1].family, 'claude_gpt');
});

test('parsePropfindXml extracts json entries and ignores directories, hidden files, and conflicts', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
  <D:multistatus xmlns:D="DAV:">
    <D:response>
      <D:href>/dav/agy-sync-dashboard/devices/</D:href>
      <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
    </D:response>
    <D:response>
      <D:href>/dav/agy-sync-dashboard/devices/macbook%20pro-123.json</D:href>
      <D:propstat><D:prop><D:getetag>"abc"</D:getetag></D:prop></D:propstat>
    </D:response>
    <D:response>
      <D:href>/dav/agy-sync-dashboard/devices/.hidden.json</D:href>
      <D:propstat><D:prop><D:getetag>"h"</D:getetag></D:prop></D:propstat>
    </D:response>
    <D:response>
      <D:href>/dav/agy-sync-dashboard/devices/pc.sync-conflict-20261118.json</D:href>
      <D:propstat><D:prop><D:getetag>"c"</D:getetag></D:prop></D:propstat>
    </D:response>
  </D:multistatus>`;

  const entries = parsePropfindXml(xml);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'macbook pro-123.json');
  assert.equal(entries[0].isConflict, false);
  assert.equal(entries[1].name, 'pc.sync-conflict-20261118.json');
  assert.equal(entries[1].isConflict, true);
});

test('WebDAV sync and settings endpoints handle MKCOL/PROPFIND/PUT/GET, testConnection, and password redaction', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-dav-'));
  const expectedAuth = 'Basic ' + Buffer.from('demo:secret-pass', 'utf8').toString('base64');
  const collections = new Set(['/dav', '/dav/']);
  const files = new Map();

  const now = Date.now();
  const today = toLocalDateKey(now);
  files.set(
    '/dav/agy-sync-dashboard/devices/mac-studio-888888.json',
    JSON.stringify({
      schemaVersion: 1,
      deviceId: 'mac-studio-888888',
      deviceName: 'Mac Studio',
      platform: 'darwin',
      updatedAt: now - 2000,
      local: {
        collectedAt: now - 2000,
        conversationCount: 2,
        totals: { inputTokens: 400, outputTokens: 200, cacheReadTokens: 1400, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 2000, generations: 3 },
        byDate: { [today]: { inputTokens: 400, outputTokens: 200, cacheReadTokens: 1400, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 2000, generations: 3 } },
        byModel: {},
        recentConversations: [],
      },
    })
  );

  const davServer = http.createServer(async (req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dav"' });
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const p = reqUrl.pathname;

    if (req.method === 'MKCOL') {
      const normalized = p.endsWith('/') ? p : `${p}/`;
      if (collections.has(normalized)) {
        res.writeHead(405);
        res.end();
        return;
      }
      collections.add(normalized);
      collections.add(normalized.slice(0, -1));
      res.writeHead(201);
      res.end();
      return;
    }

    if (req.method === 'PROPFIND') {
      const normalized = p.endsWith('/') ? p : `${p}/`;
      if (!collections.has(normalized) && normalized !== '/dav/agy-sync-dashboard/devices/') {
        res.writeHead(404);
        res.end();
        return;
      }
      if (normalized === '/dav/agy-sync-dashboard/devices/' && !collections.has(normalized)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const depth = req.headers.depth || '1';
      let itemsXml = `<D:response><D:href>${normalized}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`;
      if (depth !== '0') {
        for (const [fpath] of files.entries()) {
          if (fpath.startsWith(normalized)) {
            itemsXml += `<D:response><D:href>${fpath}</D:href><D:propstat><D:prop><D:getetag>"v1-${files.get(fpath).length}"</D:getetag></D:prop></D:propstat></D:response>`;
          }
        }
      }
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${itemsXml}</D:multistatus>`);
      return;
    }

    if (req.method === 'PUT') {
      let body = '';
      for await (const chunk of req) body += chunk;
      files.set(p, body);
      res.writeHead(201);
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

    res.writeHead(405);
    res.end();
  });

  await new Promise((r) => davServer.listen(0, '127.0.0.1', r));
  const davPort = davServer.address().port;

  let dashServer;
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const fakeCollector = {
      async collect() {
        return {
          collectedAt: now,
          conversationCount: 1,
          totals: { inputTokens: 300, outputTokens: 100, cacheReadTokens: 600, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 1000, generations: 1, cacheHitRate: 600 / 900 },
          latestGeneration: null,
          byDate: { [today]: { inputTokens: 300, outputTokens: 100, cacheReadTokens: 600, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 1000, generations: 1 } },
          byModel: {},
          recentConversations: [],
        };
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      collector: fakeCollector,
      dataDir,
    });
    const service = await createDashboardService({
      paths: { pluginDataDir: dataDir, pluginConfig: path.join(tmpRoot, 'cfg.json'), conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      syncManager: manager,
      quotaClient: { async fetch() { return { connected: false, groups: [], fetchedAt: now }; } },
    });

    dashServer = createStandaloneHttpServer(service, { controlToken: 'davtok' });
    await new Promise((r) => dashServer.listen(0, '127.0.0.1', r));
    const dashPort = dashServer.address().port;
    const base = `http://127.0.0.1:${dashPort}`;
    const postHeaders = { 'Content-Type': 'application/json', 'x-agy-sync-token': 'davtok' };

    // Test bad credentials first
    const badTest = await (
      await fetch(`${base}/api/settings/test`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({
          syncMode: 'webdav',
          webdav: { url: `http://127.0.0.1:${davPort}/dav`, remotePath: '/agy-sync-dashboard', username: 'demo', password: 'wrong' },
        }),
      })
    ).json();
    assert.equal(badTest.ok, false);
    assert.match(badTest.webdav.error, /401/);

    // Save valid WebDAV config
    const saved = await (
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({
          syncMode: 'webdav',
          webdav: { url: `http://127.0.0.1:${davPort}/dav`, remotePath: '/agy-sync-dashboard', username: 'demo', password: 'secret-pass' },
          deviceName: 'WinBox',
        }),
      })
    ).json();

    assert.equal(saved.settings.webdav.hasPassword, true);
    assert.equal(saved.settings.webdav.password, undefined);
    assert.equal(saved.dashboard.syncStatus.mode, 'webdav');
    assert.equal(saved.dashboard.merged.deviceCount, 2);
    assert.equal(saved.dashboard.merged.totals.totalTokens, 3000);

    // Omitting password in subsequent save keeps saved password working
    const savedAgain = await (
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({
          syncMode: 'webdav',
          webdav: { url: `http://127.0.0.1:${davPort}/dav`, remotePath: '/agy-sync-dashboard', username: 'demo' },
          deviceName: 'WinBox-Renamed',
          syncIntervalMs: 5000,
        }),
      })
    ).json();
    assert.equal(savedAgain.settings.webdav.hasPassword, true);
    assert.equal(savedAgain.settings.syncIntervalMs, 5000);
    assert.equal(savedAgain.dashboard.merged.totals.totalTokens, 3000);

    // Standalone /settings configuration page route works
    const settingsPage = await fetch(`${base}/settings`);
    assert.equal(settingsPage.status, 200);
    assert.match(await settingsPage.text(), /id="panel-settings"/);

    // Lightweight /api/version endpoint tracks revision and merged counters
    const ver1 = await (await fetch(`${base}/api/version`)).json();
    assert.equal(ver1.deviceCount, 2);
    assert.equal(ver1.totalTokens, 3000);
    assert.ok(ver1.revision >= 1);

    await fetch(`${base}/api/sync`, { method: 'POST', headers: postHeaders, body: '{}' });
    const ver2 = await (await fetch(`${base}/api/version`)).json();
    assert.ok(ver2.revision >= ver1.revision);
    // Verify language persistence for zh-CN / en / ja and fallback for invalid value
    const jaRes = await (
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ language: 'ja' }),
      })
    ).json();
    assert.equal(jaRes.settings.language, 'ja');

    const invalidLangRes = await (
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ language: 'fr' }),
      })
    ).json();
    assert.equal(invalidLangRes.settings.language, 'ja');

    // Verify HTML & frontend bundle expose trilingual options (zh-CN / en / ja)
    const htmlBody = await (await fetch(`${base}/`)).text();
    assert.match(htmlBody, /value="zh-CN"/);
    assert.match(htmlBody, /value="en"/);
    assert.match(htmlBody, /value="ja"/);
    assert.match(htmlBody, /id="btn-check-update"/);
    assert.match(htmlBody, /id="chk-auto-update-check"/);
    assert.match(htmlBody, /id="btn-update-pill"/);
    assert.match(htmlBody, /id="update-status-box"/);
    assert.match(
      htmlBody,
      /id="panel-settings"[\s\S]*?<div[^>]*class="stack">\s*<article class="card settings-card">/
    );
    const stylesBody = await (await fetch(`${base}/styles.css`)).text();
    assert.match(stylesBody, /\.settings-card\s*\{[\s\S]*?max-width:\s*var\(--agy-content-max\)/);
    const appJsBody = await (await fetch(`${base}/app.js`)).text();
    assert.match(appJsBody, /\bja:\s*\{/);
    assert.match(appJsBody, /folderPickerUnsupported:\s*'/);
    assert.match(appJsBody, /res\?\.unsupported/);

    // Verify headless Linux/SSH without DISPLAY reports unsupported cleanly
    const headlessPick = await pickNativeFolder('', 'zh-CN', { platform: 'linux', env: {} });
    assert.equal(headlessPick.cancelled, true);
    assert.equal(headlessPick.unsupported, true);

    // Verify fresh SyncManager keeps all sync configs blank (local-only) by default
    const freshDataDir = path.join(tmpRoot, 'fresh-data');
    const freshMgr = new SyncManager({
      dataDir: freshDataDir,
      paths: {
        conversationsDir: path.join(tmpRoot, 'empty-convs'),
        summariesDb: path.join(tmpRoot, 'missing.db'),
        pluginDataDir: freshDataDir,
        pluginConfig: path.join(tmpRoot, 'missing-cfg.json'),
      },
    });
    const freshInit = await freshMgr.ensureIdentityAndConfig();
    assert.equal(freshInit.config.syncMode, 'local-only');
    assert.equal(freshInit.config.syncDir, '');
    assert.equal(freshInit.config.webdav.url, '');
    assert.equal(freshInit.config.webdav.username, '');
    assert.equal(freshInit.config.webdav.password, '');
  } finally {
    if (dashServer) await new Promise((r) => dashServer.close(r));
    await new Promise((r) => davServer.close(r));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('buildQuotaForecasts computes current/previous cycle tokens, remaining estimate, and combined runway', () => {
  assert.equal(classifyModelFamily('gemini-4-hydrogen', 'Gemini 4 Hydrogen'), 'gemini');
  assert.equal(classifyModelFamily('claude-sonnet-4.6', ''), 'claude_gpt');
  assert.equal(classifyModelFamily('gpt-oss-120b', ''), 'claude_gpt');
  assert.equal(classifyModelFamily('gemini-4-argon', ''), 'argon');

  // Align cleanly on 15-minute slot boundary
  const nowMs = Math.floor(Date.now() / SLOT_MS) * SLOT_MS;
  const reset5hMs = nowMs + 3 * 3600_000; // elapsed = 2h, left = 3h
  const start5hMs = reset5hMs - WINDOW_5H_MS;
  const prev5hSlot = String(Math.floor((start5hMs - 3600_000) / SLOT_MS));
  const curr5hSlot = String(Math.floor((nowMs - 3600_000) / SLOT_MS));

  const dev1 = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'dev-1',
    deviceName: 'PC',
    updatedAt: nowMs,
    local: {
      collectedAt: nowMs,
      conversationCount: 1,
      totals: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 8800, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 10000, generations: 5 },
      byDate: {},
      byModel: {},
      bySlot: {
        [prev5hSlot]: {
          gemini: { totalTokens: 100_000, nonCacheTokens: 10_000, generations: 2 },
          claude_gpt: { totalTokens: 168_000, nonCacheTokens: 16_800, generations: 2 },
        },
        [curr5hSlot]: { gemini: { totalTokens: 60_000, nonCacheTokens: 6_000, generations: 3 } },
      },
      recentConversations: [],
    },
  };

  const merged = mergeDeviceSnapshots([dev1], 'dev-1', nowMs);
  const quota = {
    connected: true,
    accountHash: 'acc-1',
    groups: [
      {
        id: 'gemini',
        family: 'gemini',
        title: 'Gemini Models',
        windows: [
          {
            kind: '5h',
            windowId: 'gemini-5h',
            remainingFraction: 0.7, // 30% used => implied capacity = 60k / 0.3 = 200k => remaining = 140k
            resetTime: new Date(reset5hMs).toISOString(),
            disabled: false,
          },
        ],
      },
      {
        id: 'claude_gpt',
        family: 'claude_gpt',
        title: 'Claude and GPT models',
        windows: [
          {
            kind: 'weekly',
            windowId: '3p-weekly',
            remainingFraction: 1, // 100%, uses calibration fallback
            resetTime: new Date(nowMs + WINDOW_7D_MS - 3600_000).toISOString(),
            disabled: false,
          },
        ],
      },
    ],
  };

  const calibration = {
    'acc-1:claude_gpt:weekly': { capacityTokens: 500_000, updatedAt: nowMs - 86400_000 },
  };

  const { quota: enriched, calibrationUpdates } = buildQuotaForecasts({
    quota,
    merged,
    calibration,
    nowMs,
  });

  const fc5h = enriched.groups[0].windows[0].forecast;
  assert.equal(fc5h.currUsedTokens, 60_000);
  assert.equal(fc5h.prevUsedTokens, 100_000);
  assert.equal(fc5h.estimatedCapacityTokens, 200_000);
  assert.equal(fc5h.estimatedRemainingTokens, 140_000);
  assert.equal(fc5h.rateSource, 'curr+prev');
  // Combined rate = (60k + 100k) / (2h + 5h) = 160k / 7h ~= 22857 tok/h
  assert.equal(fc5h.burnRatePerHour, Math.round(160_000 / 7));
  // Runway = 140k / (160k / 7h) = 6.125h > 3h left => lasts until reset
  assert.equal(fc5h.willLastUntilReset, true);
  assert.equal(fc5h.status, 'ok');
  assert.equal(calibrationUpdates['acc-1:gemini:5h'].capacityTokens, 200_000);

  const fc7d = enriched.groups[1].windows[0].forecast;
  assert.equal(fc7d.estimatedRemainingTokens, null);
  assert.equal(fc7d.estimatedCapacityTokens, 500_000);
  assert.equal(fc7d.capacitySource, 'calibrated');
  // Runway still uses calibrated historical capacity + prior-window burn rate (168k / 168h = 1000 tok/h -> 500h)
  assert.equal(fc7d.rateSource, 'prev');
  assert.equal(fc7d.burnRatePerHour, 1000);
  assert.equal(fc7d.estimatedRunwayMs, 500 * 3600_000);
  assert.equal(fc7d.willLastUntilReset, true);
  assert.equal(fc7d.status, 'ok');
});

test('sessionContext tracks active conversation via live trajectories, hook updates, and manual selection', async () => {
  const nowMs = Date.now();
  const trajectories = [
    {
      conversationId: 'conv-1',
      title: 'Older Viewed Session',
      status: 'CASCADE_RUN_STATUS_IDLE',
      isRunning: false,
      stepCount: 10,
      lastModifiedMs: nowMs - 20_000,
      lastUserViewMs: nowMs - 15_000,
      rootConversationId: 'conv-1',
    },
    {
      conversationId: 'conv-2',
      title: 'Active Focused Session',
      status: 'CASCADE_RUN_STATUS_RUNNING',
      isRunning: true,
      stepCount: 24,
      lastModifiedMs: nowMs - 30_000,
      lastUserViewMs: nowMs - 2_000,
      rootConversationId: 'conv-2',
    },
  ];

  const normalizedTrajs = normalizeTrajectorySummaries({
    trajectorySummaries: {
      'conv-2': {
        summary: 'Active Focused Session',
        status: 'CASCADE_RUN_STATUS_RUNNING',
        stepCount: 24,
        lastModifiedTime: new Date(nowMs - 30_000).toISOString(),
        annotations: { lastUserViewTime: new Date(nowMs - 2_000).toISOString() },
      },
    },
  });
  assert.equal(normalizedTrajs.length, 1);
  assert.equal(normalizedTrajs[0].isRunning, true);

  const rpcCtx = parseRpcGeneratorContext({
    generatorMetadata: [
      {
        chatModel: {
          responseModel: 'gemini-4-hydrogen',
          modelDisplayName: 'Gemini 4 Hydrogen (High)',
          usage: {
            inputTokens: '4000',
            cacheReadTokens: '120000',
            outputTokens: '900',
            thinkingOutputTokens: '300',
            responseOutputTokens: '600',
          },
          chatStartMetadata: {
            contextWindowMetadata: {
              estimatedTokensUsed: 118000,
              maxContextTokens: 512000,
            },
          },
        },
      },
    ],
  });
  assert.equal(rpcCtx.usedTokens, 124600);
  assert.equal(rpcCtx.maxContextTokens, 512000);
  assert.equal(rpcCtx.responseTokens, 600);
  assert.equal(rpcCtx.thinkingTokens, 300);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-ctx-srv-'));
  let server;
  try {
    const dataDir = path.join(tmpRoot, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    // Pre-restart stale active-session.json (older than service startup) must not hijack live trajectories
    await fs.writeFile(
      path.join(dataDir, 'active-session.json'),
      JSON.stringify({ conversationId: 'conv-1', updatedAt: nowMs - 1000 }),
      'utf8'
    );
    const contextMap = new Map([
      [
        'conv-1',
        {
          conversationId: 'conv-1',
          title: 'Older Viewed Session',
          lastModifiedMs: nowMs - 20_000,
          contextInfo: {
            modelId: 'gemini-3.8-flash-n',
            displayName: 'Gemini 3.8 Flash (High)',
            usedTokens: 64000,
            maxContextTokens: 256000,
            promptTokens: 63500,
            responseTokens: 500,
            estimatedTokensUsed: 62000,
            source: 'usage',
            timestampMs: nowMs - 20_000,
          },
        },
      ],
      [
        'conv-2',
        {
          conversationId: 'conv-2',
          title: 'Active Focused Session',
          lastModifiedMs: nowMs - 30_000,
          contextInfo: {
            modelId: 'gemini-4-hydrogen',
            displayName: 'Gemini 4 Hydrogen (High)',
            usedTokens: 204800,
            maxContextTokens: 512000,
            promptTokens: 204000,
            responseTokens: 800,
            estimatedTokensUsed: 195000,
            source: 'usage',
            timestampMs: nowMs - 30_000,
          },
        },
      ],
    ]);

    const fakeCollector = {
      async collect() {
        return {
          collectedAt: nowMs,
          conversationCount: 2,
          totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0, cacheHitRate: 0 },
          latestGeneration: null,
          byDate: {},
          byModel: {},
          recentConversations: [],
        };
      },
      listConversationContexts() {
        return Array.from(contextMap.values());
      },
      async getConversationContext(id) {
        return contextMap.get(id) || null;
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      collector: fakeCollector,
      dataDir,
    });

    let liveTrajectories = trajectories;
    const service = await createDashboardService({
      paths: { pluginDataDir: dataDir, pluginConfig: path.join(tmpRoot, 'cfg.json'), conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      syncManager: manager,
      quotaClient: {
        async fetch() {
          return { connected: false, groups: [], fetchedAt: nowMs };
        },
        async fetchTrajectories() {
          return { connected: liveTrajectories.length > 0, trajectories: liveTrajectories, fetchedAt: nowMs };
        },
      },
    });

    server = createStandaloneHttpServer(service, { controlToken: 'tok-ctx' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    // Auto mode selects conv-2 (most recent lastUserViewMs)
    const dashAuto = await (await fetch(`${base}/api/dashboard`)).json();
    assert.equal(dashAuto.sessionContext.selectionMode, 'auto');
    assert.equal(dashAuto.sessionContext.detectionSource, 'live-view');
    assert.equal(dashAuto.sessionContext.current.conversationId, 'conv-2');
    assert.equal(dashAuto.sessionContext.runningCount, 1);
    assert.equal(dashAuto.sessionContext.activeConversations.length, 1);
    assert.equal(dashAuto.sessionContext.activeConversations[0].conversationId, 'conv-2');
    assert.equal(dashAuto.sessionContext.current.usedTokens, 204800);
    assert.equal(dashAuto.sessionContext.current.maxContextTokens, 512000);
    assert.equal(dashAuto.sessionContext.current.remainingTokens, 307200);
    assert.ok(Math.abs(dashAuto.sessionContext.current.usageRatio - 0.4) < 0.001);

    // /api/version exposes active conversation, context tokens, running state, and activeSessions
    const ver = await (await fetch(`${base}/api/version`)).json();
    assert.equal(ver.activeConvId, 'conv-2');
    assert.equal(ver.activeUsedTokens, 204800);
    assert.equal(ver.activeMaxContextTokens, 512000);
    assert.equal(ver.activeIsRunning, true);
    assert.equal(ver.runningCount, 1);
    assert.equal(ver.activeSessions.length, 1);
    assert.equal(ver.activeSessions[0].conversationId, 'conv-2');

    // Concurrent running conversations are all returned and keep stable order when timestamps flip
    liveTrajectories = [
      { ...trajectories[0], status: 'CASCADE_RUN_STATUS_RUNNING', isRunning: true },
      { ...trajectories[1] },
    ];
    const dashMulti1 = await (await fetch(`${base}/api/session-context`)).json();
    assert.equal(dashMulti1.sessionContext.runningCount, 2);
    assert.deepEqual(
      dashMulti1.sessionContext.activeConversations.map((c) => c.conversationId),
      ['conv-2', 'conv-1']
    );
    const verMulti = await (await fetch(`${base}/api/version`)).json();
    assert.equal(verMulti.runningCount, 2);
    assert.equal(verMulti.activeSessions.length, 2);

    // Simulate conv-1 receiving newer view/modified timestamps while both still run -> order must stay locked
    liveTrajectories = [
      {
        ...trajectories[0],
        status: 'CASCADE_RUN_STATUS_RUNNING',
        isRunning: true,
        lastUserViewMs: nowMs + 10_000,
        lastModifiedMs: nowMs + 10_000,
      },
      { ...trajectories[1] },
    ];
    const dashMulti2 = await (await fetch(`${base}/api/session-context`)).json();
    assert.deepEqual(
      dashMulti2.sessionContext.activeConversations.map((c) => c.conversationId),
      ['conv-2', 'conv-1']
    );

    // Restore original single-running trajectories
    liveTrajectories = trajectories;

    // Lightweight /api/session-context updates current session without full sync
    const ctxOnly = await (await fetch(`${base}/api/session-context`)).json();
    assert.equal(ctxOnly.revision, dashAuto.revision);
    assert.equal(ctxOnly.sessionContext.current.conversationId, 'conv-2');
    assert.equal(ctxOnly.sessionContext.current.usedTokens, 204800);

    // Manual convId selection switches to conv-1 (and /api/version honors convId)
    const verManual = await (await fetch(`${base}/api/version?convId=conv-1`)).json();
    assert.equal(verManual.activeConvId, 'conv-1');
    const dashManual = await (await fetch(`${base}/api/dashboard?convId=conv-1`)).json();
    assert.equal(dashManual.sessionContext.selectionMode, 'manual');
    assert.equal(dashManual.sessionContext.current.conversationId, 'conv-1');
    assert.equal(dashManual.sessionContext.current.usedTokens, 64000);
    assert.equal(dashManual.sessionContext.current.maxContextTokens, 256000);

    // Live trajectories remain authoritative even after a hook notification for conv-1
    await fetch(`${base}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agy-sync-token': 'tok-ctx' },
      body: JSON.stringify({ source: 'hook', conversationId: 'conv-1', updatedAt: nowMs + 5000 }),
    });
    const dashLive = await (await fetch(`${base}/api/dashboard`)).json();
    assert.equal(dashLive.sessionContext.detectionSource, 'live-view');
    assert.equal(dashLive.sessionContext.current.conversationId, 'conv-2');

    // Hook notification acts as fallback when live trajectories are unavailable
    liveTrajectories = [];
    const dashHookFallback = await (await fetch(`${base}/api/dashboard`)).json();
    assert.equal(dashHookFallback.sessionContext.detectionSource, 'hook');
    assert.equal(dashHookFallback.sessionContext.current.conversationId, 'conv-1');
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('mergeDeviceSnapshots computes 5h/today/7d/all periods per device and per model (including legacy fallback and active slot)', async () => {
  // Choose nowMs 3 minutes into a 15-minute slot at local 14:03 so 5h, today (00:00..14:03), 7d, and >7d are distinct.
  const baseDay = new Date(2026, 10, 21, 14, 3, 0, 0);
  const nowMs = baseDay.getTime();
  const slotNow = String(Math.floor(nowMs / SLOT_MS)); // active partial slot [14:00, 14:15)
  const slot2hAgo = String(Math.floor((nowMs - 2 * 3600_000) / SLOT_MS)); // 12:00 (inside 5h, today, 7d)
  const slot10hAgo = String(Math.floor((nowMs - 10 * 3600_000) / SLOT_MS)); // 04:00 (outside 5h, inside today & 7d)
  const slot3dAgo = String(Math.floor((nowMs - 3 * 86400_000) / SLOT_MS)); // 3d ago (inside 7d, outside today & 5h)
  const slot10dAgo = String(Math.floor((nowMs - 10 * 86400_000) / SLOT_MS)); // 10d ago (outside 7d, inside all)

  const todayKey = toLocalDateKey(nowMs);
  const day3dAgo = toLocalDateKey(nowMs - 3 * 86400_000);
  const day10dAgo = toLocalDateKey(nowMs - 10 * 86400_000);

  const devModern = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'dev-modern',
    deviceName: 'Modern Desktop',
    updatedAt: nowMs,
    local: {
      collectedAt: nowMs,
      conversationCount: 3,
      totals: {
        inputTokens: 4000,
        outputTokens: 1000,
        cacheReadTokens: 15000,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
        totalTokens: 20000,
        generations: 8,
      },
      byDate: {
        [todayKey]: { inputTokens: 1500, outputTokens: 500, cacheReadTokens: 6000, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 8000, generations: 4 },
        [day3dAgo]: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3800, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 5000, generations: 2 },
        [day10dAgo]: { inputTokens: 1500, outputTokens: 300, cacheReadTokens: 5200, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 7000, generations: 2 },
      },
      byModel: {
        'gemini-4-hydrogen': {
          modelId: 'gemini-4-hydrogen',
          displayName: 'Gemini 4 Hydrogen',
          inputTokens: 2500,
          outputTokens: 700,
          cacheReadTokens: 9800,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 13000,
          generations: 5,
        },
        'claude-sonnet-4-6': {
          modelId: 'claude-sonnet-4-6',
          displayName: 'Claude Sonnet 4.6',
          inputTokens: 1500,
          outputTokens: 300,
          cacheReadTokens: 5200,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 7000,
          generations: 3,
        },
      },
      bySlot: {
        [slotNow]: { gemini: { totalTokens: 3000, nonCacheTokens: 800, generations: 1 } },
        [slot2hAgo]: { claude_gpt: { totalTokens: 2000, nonCacheTokens: 500, generations: 1 } },
        [slot10hAgo]: { gemini: { totalTokens: 3000, nonCacheTokens: 700, generations: 2 } },
        [slot3dAgo]: { claude_gpt: { totalTokens: 5000, nonCacheTokens: 1200, generations: 2 } },
        [slot10dAgo]: { gemini: { totalTokens: 7000, nonCacheTokens: 1800, generations: 2 } },
      },
      bySlotModel: {
        [slotNow]: {
          'gemini-4-hydrogen': { inputTokens: 600, outputTokens: 200, cacheReadTokens: 2200, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 1 },
        },
        [slot2hAgo]: {
          'claude-sonnet-4-6': { inputTokens: 400, outputTokens: 100, cacheReadTokens: 1500, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 2000, generations: 1 },
        },
        [slot10hAgo]: {
          'gemini-4-hydrogen': { inputTokens: 500, outputTokens: 200, cacheReadTokens: 2300, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 2 },
        },
        [slot3dAgo]: {
          'claude-sonnet-4-6': { inputTokens: 1100, outputTokens: 200, cacheReadTokens: 3700, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 5000, generations: 2 },
        },
        [slot10dAgo]: {
          'gemini-4-hydrogen': { inputTokens: 1400, outputTokens: 300, cacheReadTokens: 5300, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 7000, generations: 2 },
        },
      },
      recentConversations: [],
    },
  };

  // Legacy v1.3.2 peer snapshot (has bySlot without bySlotModel)
  const devLegacySlots = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'dev-legacy',
    deviceName: 'Legacy Laptop',
    updatedAt: nowMs - 60_000,
    local: {
      collectedAt: nowMs - 60_000,
      conversationCount: 1,
      totals: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 4000, generations: 2 },
      byDate: {
        [todayKey]: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 4000, generations: 2 },
      },
      byModel: {
        'gemini-4-hydrogen': {
          modelId: 'gemini-4-hydrogen',
          displayName: 'Gemini 4 Hydrogen',
          inputTokens: 800,
          outputTokens: 200,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 4000,
          generations: 2,
        },
      },
      bySlot: {
        [slot2hAgo]: { gemini: { totalTokens: 4000, nonCacheTokens: 1000, generations: 2 } },
      },
      recentConversations: [],
    },
  };

  const merged = mergeDeviceSnapshots([devModern, devLegacySlots], 'dev-modern', nowMs);

  // Active current partial slot (slotNow at 14:00 when nowMs is 14:03) must count 100% (3000), not 3/15.
  const dMod = merged.devices.find((d) => d.deviceId === 'dev-modern');
  const dLeg = merged.devices.find((d) => d.deviceId === 'dev-legacy');
  assert.equal(dMod.periods['5h'].totalTokens, 5000); // slotNow (3000) + slot2hAgo (2000)
  assert.equal(dMod.periods.today.totalTokens, 8000); // + slot10hAgo (3000)
  assert.equal(dMod.periods['7d'].totalTokens, 13000); // + slot3dAgo (5000)
  assert.equal(dMod.periods.all.totalTokens, 20000); // + slot10dAgo (7000)

  assert.equal(dLeg.periods['5h'].totalTokens, 4000);
  assert.equal(dLeg.periods.today.totalTokens, 4000);
  assert.equal(dLeg.periods['7d'].totalTokens, 4000);
  assert.equal(dLeg.periods.all.totalTokens, 4000);

  assert.equal(merged.periods['5h'].totalTokens, 9000);
  assert.equal(merged.periods.today.totalTokens, 12000);
  assert.equal(merged.periods['7d'].totalTokens, 17000);
  assert.equal(merged.periods.all.totalTokens, 24000);

  assert.ok(Math.abs(dMod.periods['5h'].shareRatio - 5000 / 9000) < 0.001);
  assert.ok(Math.abs(dLeg.periods['5h'].shareRatio - 4000 / 9000) < 0.001);

  const gem = merged.models.find((m) => m.modelId === 'gemini-4-hydrogen');
  const claude = merged.models.find((m) => m.modelId === 'claude-sonnet-4-6');
  assert.equal(gem.periods['5h'].totalTokens, 7000); // 3000 (modern) + 4000 (legacy)
  assert.equal(gem.periods.today.totalTokens, 10000); // + 3000 (10h ago)
  assert.equal(gem.periods['7d'].totalTokens, 10000);
  assert.equal(gem.periods.all.totalTokens, 17000); // + 7000 (10d ago)

  assert.equal(claude.periods['5h'].totalTokens, 2000);
  assert.equal(claude.periods.today.totalTokens, 2000);
  assert.equal(claude.periods['7d'].totalTokens, 7000);
  assert.equal(claude.periods.all.totalTokens, 7000);

  // Per-device per-model period breakdown for cross-filtering
  assert.equal(dMod.models['gemini-4-hydrogen'].periods['5h'].totalTokens, 3000);
  assert.equal(dMod.models['gemini-4-hydrogen'].periods.today.totalTokens, 6000);
  assert.equal(dMod.models['gemini-4-hydrogen'].periods.all.totalTokens, 13000);
  assert.equal(dMod.models['claude-sonnet-4-6'].periods['5h'].totalTokens, 2000);
  assert.equal(dMod.models['claude-sonnet-4-6'].periods['7d'].totalTokens, 7000);
  assert.equal(dLeg.models['gemini-4-hydrogen'].periods['5h'].totalTokens, 4000);

  // Verify createDashboardService strips raw bySlotModel while exposing periods to frontend
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-periods-srv-'));
  try {
    const liveNow = Date.now();
    const liveSlot = String(Math.floor((liveNow - 60_000) / SLOT_MS));
    const liveToday = toLocalDateKey(liveNow);
    const liveLocal = {
      ...devModern.local,
      collectedAt: liveNow,
      byDate: {
        [liveToday]: { inputTokens: 600, outputTokens: 200, cacheReadTokens: 2200, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 1 },
      },
      bySlot: {
        [liveSlot]: { gemini: { totalTokens: 3000, nonCacheTokens: 800, generations: 1 } },
      },
      bySlotModel: {
        [liveSlot]: {
          'gemini-4-hydrogen': { inputTokens: 600, outputTokens: 200, cacheReadTokens: 2200, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 1 },
        },
      },
    };
    const dataDir = path.join(tmpRoot, 'data');
    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      collector: {
        async collect() {
          return liveLocal;
        },
      },
      dataDir,
    });
    const service = await createDashboardService({
      paths: { pluginDataDir: dataDir, pluginConfig: path.join(tmpRoot, 'cfg.json'), conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      syncManager: manager,
      quotaClient: { async fetch() { return { connected: false, groups: [], fetchedAt: liveNow }; } },
    });
    const dash = await service.getDashboard({ forceSync: true });
    assert.equal(dash.device.local.bySlotModel, undefined);
    assert.equal(dash.device.local.bySlot, undefined);
    assert.equal(dash.device.local.byMinute, undefined);
    assert.equal(dash.merged.fallbackBySlot, undefined);
    assert.equal(dash.merged.quotaCalibration, undefined);
    assert.equal(dash.merged.periods['5h'].totalTokens, 3000);
    assert.equal(dash.merged.devices[0].periods['7d'].totalTokens, 3000);
    assert.equal(dash.merged.devices[0].models['gemini-4-hydrogen'].periods['5h'].totalTokens, 3000);
    assert.equal(dash.merged.models[0].periods['5h'].totalTokens, 3000);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('discoverLanguageServer supports daemon hub_*.json files (v2.34+ without --csrf_token), env fallback, and legacy CLI flags', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-disc-'));
  try {
    const daemonDir = path.join(tmpRoot, 'daemon');
    const logFile = path.join(tmpRoot, 'language_server.log');
    await fs.mkdir(daemonDir, { recursive: true });
    await fs.writeFile(logFile, 'Language server listening on random port at 1874 for HTTP\n', 'utf8');

    // Stale hub file from dead PID should be skipped even if newer or older
    await fs.writeFile(
      path.join(daemonDir, 'hub_9968.json'),
      JSON.stringify({ pid: 99991, httpPort: 9968, httpsPort: 9967, csrfToken: 'stale-tok' }),
      'utf8'
    );
    await fs.writeFile(
      path.join(daemonDir, 'hub_1874.json'),
      JSON.stringify({ pid: 48168, httpPort: 1874, httpsPort: 1873, csrfToken: 'hub-live-tok' }),
      'utf8'
    );

    const paths = {
      antigravityData: tmpRoot,
      daemonDir,
      logCandidates: [logFile],
    };

    // 1) Process without --csrf_token on commandLine discovers via daemon/hub_1874.json
    const epHub = await discoverLanguageServer(paths, {
      env: {},
      listProcesses: async () => [
        { pid: 48168, commandLine: 'language_server.exe --standalone --read_host_bridge_token_from_stdin', ports: [1873, 1874] },
      ],
      probePort: async () => false,
    });
    assert.deepEqual(epHub, { pid: 48168, port: 1874, csrf: 'hub-live-tok' });

    // 2) Reachable env ANTIGRAVITY_LS_ADDRESS + ANTIGRAVITY_CSRF_TOKEN short-circuits cleanly
    const epEnv = await discoverLanguageServer(paths, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:2888', ANTIGRAVITY_CSRF_TOKEN: 'env-tok' },
      listProcesses: async () => {
        throw new Error('should not enumerate processes when env endpoint is reachable');
      },
      probePort: async (port) => port === 2888,
    });
    assert.deepEqual(epEnv, { pid: null, port: 2888, csrf: 'env-tok' });

    // 3) Unreachable env falls back to hub discovery
    const epEnvFallback = await discoverLanguageServer(paths, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:2999', ANTIGRAVITY_CSRF_TOKEN: 'dead-env-tok' },
      listProcesses: async () => [
        { pid: 48168, commandLine: 'language_server.exe --standalone --read_host_bridge_token_from_stdin', ports: [1874] },
      ],
      probePort: async () => false,
    });
    assert.deepEqual(epEnvFallback, { pid: 48168, port: 1874, csrf: 'hub-live-tok' });

    // 4) Legacy Antigravity without daemon hub files falls back to CLI --csrf_token
    const emptyDaemon = path.join(tmpRoot, 'empty-daemon');
    await fs.mkdir(emptyDaemon, { recursive: true });
    const epLegacy = await discoverLanguageServer(
      { antigravityData: tmpRoot, daemonDir: emptyDaemon, logCandidates: [logFile] },
      {
        env: {},
        listProcesses: async () => [
          { pid: 1234, commandLine: 'language_server.exe --standalone --csrf_token=legacy-cli-tok', ports: [1874] },
        ],
        probePort: async () => false,
      }
    );
    assert.deepEqual(epLegacy, { pid: 1234, port: 1874, csrf: 'legacy-cli-tok' });

    // 5) Antigravity >= 2.37 serves the RPC from `agy --hub` with no language_server
    //    process at all, so daemon/hub_*.json must resolve on its own.
    const hubOnlyDir = path.join(tmpRoot, 'hub-only');
    await fs.mkdir(hubOnlyDir, { recursive: true });
    await fs.writeFile(
      path.join(hubOnlyDir, 'hub_12814.json'),
      JSON.stringify({ pid: process.pid, httpsPort: 12817, httpPort: 12814, lsVersion: '2.37.0', csrfToken: 'agy-hub-tok' }),
      'utf8'
    );
    const epAgyHub = await discoverLanguageServer(
      { antigravityData: tmpRoot, daemonDir: hubOnlyDir, logCandidates: [logFile] },
      {
        env: {},
        listProcesses: async () => [],
        probePort: async (port) => port === 12814,
      }
    );
    assert.deepEqual(epAgyHub, { pid: process.pid, port: 12814, csrf: 'agy-hub-tok' });

    // 6) Nothing listening and no hub still reports a clear "not detected" error
    await assert.rejects(
      () =>
        discoverLanguageServer(
          { antigravityData: tmpRoot, daemonDir: emptyDaemon, logCandidates: [] },
          { env: {}, listProcesses: async () => [], probePort: async () => false }
        ),
      /未检测到运行中的 Antigravity 语言服务/
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('parseRpcGeneratorContext and mergeDeviceSnapshots distinguish High vs XHigh and prefer readable displayName', () => {
  const ctxXHigh = parseRpcGeneratorContext({
    generatorMetadata: [
      {
        chatModel: {
          responseModel: 'gemini-4-hydrogen',
          model: 'MODEL_PLACEHOLDER_M528',
          modelDisplayName: 'Gemini 4 Hydrogen (XHigh)',
          usage: { inputTokens: '1200', cacheReadTokens: '20000', outputTokens: '400', thinkingOutputTokens: '100', responseOutputTokens: '300' },
        },
      },
    ],
  });
  assert.equal(ctxXHigh.modelId, 'gemini-4-hydrogen-xhigh');
  assert.equal(ctxXHigh.displayName, 'Gemini 4 Hydrogen (XHigh)');

  const ctxPlaceholderOnly = parseRpcGeneratorContext({
    generatorMetadata: [
      {
        chatModel: {
          model: 'MODEL_PLACEHOLDER_M528',
          usage: { inputTokens: '500', cacheReadTokens: '1000', outputTokens: '100' },
        },
      },
    ],
  });
  assert.equal(ctxPlaceholderOnly.modelId, 'gemini-4-hydrogen-xhigh');
  assert.equal(ctxPlaceholderOnly.displayName, 'Gemini 4 Hydrogen (XHigh)');

  const nowMs = Date.now();
  const merged = mergeDeviceSnapshots([
    {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: 'dev-a',
      deviceName: 'Dev A',
      updatedAt: nowMs,
      local: {
        collectedAt: nowMs,
        conversationCount: 1,
        totals: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 850, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 1000, generations: 1 },
        byDate: {},
        byModel: {
          'gemini-3.8-flash-n-high': {
            modelId: 'gemini-3.8-flash-n-high',
            displayName: 'gemini-3.8-flash-n-high',
            inputTokens: 100,
            outputTokens: 50,
            cacheReadTokens: 850,
            cacheWriteTokens: 0,
            thinkingTokens: 0,
            totalTokens: 1000,
            generations: 1,
          },
        },
        recentConversations: [],
      },
    },
    {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: 'dev-b',
      deviceName: 'Dev B',
      updatedAt: nowMs,
      local: {
        collectedAt: nowMs,
        conversationCount: 1,
        totals: { inputTokens: 200, outputTokens: 100, cacheReadTokens: 1700, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 2000, generations: 2 },
        byDate: {},
        byModel: {
          'gemini-3.8-flash-n-high': {
            modelId: 'gemini-3.8-flash-n-high',
            displayName: 'Gemini 3.8 Flash (High)',
            inputTokens: 200,
            outputTokens: 100,
            cacheReadTokens: 1700,
            cacheWriteTokens: 0,
            thinkingTokens: 0,
            totalTokens: 2000,
            generations: 2,
          },
        },
        recentConversations: [],
      },
    },
  ], 'dev-b', nowMs);

  const flash = merged.models.find((m) => m.modelId === 'gemini-3.8-flash-n-high');
  assert.ok(flash);
  assert.equal(flash.displayName, 'Gemini 3.8 Flash (High)');
  assert.equal(flash.totalTokens, 3000);
});

test('buildQuotaForecasts uses rolling prior 7d / 5h window for previous usage', () => {
  const slotOf = (ms) => String(Math.floor(ms / SLOT_MS));
  const nowMs = Math.floor(Date.UTC(2026, 10, 21, 12, 0, 0) / SLOT_MS) * SLOT_MS;

  // Scenario 1: Weekly window sums rolling prior 7d [currCycleStart - 7d, currCycleStart]
  const currCycleStart = nowMs - 1 * 86400_000;
  const currCycleEnd = currCycleStart + WINDOW_7D_MS;

  const mergedWeekly = {
    bySlot: {
      // Older than [currCycleStart - 7d, currCycleStart] (10.5d ago) -> excluded
      [slotOf(nowMs - 10.5 * 86400_000)]: { gemini: { totalTokens: 400_000, nonCacheTokens: 40_000, generations: 4 } },
      // Inside rolling prior 7d (5d ago) -> included
      [slotOf(nowMs - 5 * 86400_000)]: { gemini: { totalTokens: 300_000, nonCacheTokens: 30_000, generations: 3 } },
      // Current cycle usage
      [slotOf(nowMs - 6 * 3600_000)]: { gemini: { totalTokens: 120_000, nonCacheTokens: 12_000, generations: 2 } },
    },
    legacyByDate: {},
  };

  const quotaWeekly = {
    connected: true,
    accountHash: 'acc-gap',
    groups: [
      {
        id: 'gemini',
        family: 'gemini',
        title: 'Gemini Models',
        windows: [
          {
            kind: 'weekly',
            windowId: 'gemini-weekly',
            remainingFraction: 0.88,
            resetTime: new Date(currCycleEnd).toISOString(),
            disabled: false,
          },
        ],
      },
    ],
  };

  const { quota: resWeekly } = buildQuotaForecasts({
    quota: quotaWeekly,
    merged: mergedWeekly,
    calibration: {},
    nowMs,
  });
  const fcWeekly = resWeekly.groups[0].windows[0].forecast;
  assert.equal(fcWeekly.prevCycleSource, 'adjacent');
  assert.equal(fcWeekly.prevCycleStartMs, currCycleStart - WINDOW_7D_MS);
  assert.equal(fcWeekly.prevCycleEndMs, currCycleStart);
  assert.equal(fcWeekly.prevUsedTokens, 300_000);
  assert.equal(fcWeekly.currUsedTokens, 120_000);

  // 1b) Floating idle state (quota reset to 100%, no new cycle started yet) uses [nowMs - 7d, nowMs]
  const { quota: resFloating } = buildQuotaForecasts({
    quota: {
      ...quotaWeekly,
      groups: [
        {
          id: 'gemini',
          family: 'gemini',
          title: 'Gemini Models',
          windows: [
            {
              kind: 'weekly',
              windowId: 'gemini-weekly',
              remainingFraction: 1,
              resetTime: new Date(nowMs + WINDOW_7D_MS).toISOString(),
              disabled: false,
            },
          ],
        },
      ],
    },
    merged: {
      bySlot: {
        [slotOf(nowMs - 10.5 * 86400_000)]: { gemini: { totalTokens: 400_000, nonCacheTokens: 40_000, generations: 4 } },
        [slotOf(nowMs - 5 * 86400_000)]: { gemini: { totalTokens: 300_000, nonCacheTokens: 30_000, generations: 3 } },
      },
      legacyByDate: {},
    },
    calibration: {},
    nowMs,
  });
  const fcFloat = resFloating.groups[0].windows[0].forecast;
  assert.equal(fcFloat.cycleActive, false);
  assert.equal(fcFloat.currUsedTokens, 0);
  assert.equal(fcFloat.prevCycleSource, 'adjacent');
  assert.equal(fcFloat.prevCycleStartMs, nowMs - WINDOW_7D_MS);
  assert.equal(fcFloat.prevCycleEndMs, nowMs);
  assert.equal(fcFloat.prevUsedTokens, 300_000);

  // Scenario 2: 5h window sums rolling prior 5h [curr5hStart - 5h, curr5hStart]
  const curr5hStart = nowMs - 1 * 3600_000;
  const curr5hEnd = curr5hStart + WINDOW_5H_MS;
  const merged5h = {
    bySlot: {
      [slotOf(curr5hStart - 7 * 3600_000)]: { claude_gpt: { totalTokens: 80_000, nonCacheTokens: 8_000, generations: 2 } },
      [slotOf(curr5hStart - 4 * 3600_000)]: { claude_gpt: { totalTokens: 50_000, nonCacheTokens: 5_000, generations: 1 } },
      [slotOf(curr5hStart)]: { claude_gpt: { totalTokens: 40_000, nonCacheTokens: 4_000, generations: 1 } },
    },
    legacyByDate: {},
  };
  const { quota: res5h } = buildQuotaForecasts({
    quota: {
      connected: true,
      accountHash: 'acc-gap',
      groups: [
        {
          id: 'claude_gpt',
          family: 'claude_gpt',
          title: 'Claude / GPT',
          windows: [
            {
              kind: '5h',
              windowId: '3p-5h',
              remainingFraction: 0.8,
              resetTime: new Date(curr5hEnd).toISOString(),
              disabled: false,
            },
          ],
        },
      ],
    },
    merged: merged5h,
    calibration: {},
    nowMs,
  });
  const fc5h = res5h.groups[0].windows[0].forecast;
  assert.equal(fc5h.prevCycleSource, 'adjacent');
  assert.equal(fc5h.prevCycleStartMs, curr5hStart - WINDOW_5H_MS);
  assert.equal(fc5h.prevCycleEndMs, curr5hStart);
  assert.equal(fc5h.prevUsedTokens, 50_000);
});

test('1-minute timeline precision, interrupted pre-cycle recovery, idle drift detection, windowMinutes, and cross-device cycle sync', async () => {
  const minOf = (ms) => String(Math.floor(ms / MINUTE_MS));
  // 1) 1-minute precision: cycle starts at 10:25:00, and a 5h09m idle gap (00:01 -> 05:10) exists before prev cycle [05:10, 10:10]
  const base0 = Date.UTC(2026, 10, 22, 0, 0, 0);
  const currStart = base0 + 10 * 3600_000 + 25 * 60_000; // 10:25
  const currEnd = currStart + WINDOW_5H_MS; // 15:25
  const nowMs = currStart + 30 * 60_000; // 10:55

  const tOld = base0 + 1 * 60_000; // 00:01
  const tPrevStart = base0 + 5 * 3600_000 + 10 * 60_000; // 05:10 (5h09m after 00:01 => valid reset!)
  const tPrevMid = base0 + 8 * 3600_000; // 08:00

  const mergedMin = mergeDeviceSnapshots([
    {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: 'dev-min',
      deviceName: 'Minute Device',
      updatedAt: nowMs,
      local: {
        collectedAt: nowMs,
        conversationCount: 1,
        totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 320_000, generations: 4 },
        byDate: {},
        byModel: {},
        byMinute: {
          [minOf(tOld)]: { gemini: { totalTokens: 900_000, nonCacheTokens: 90_000, generations: 5 } },
          [minOf(tPrevStart)]: { gemini: { totalTokens: 80_000, nonCacheTokens: 8_000, generations: 1 } },
          [minOf(tPrevMid)]: { gemini: { totalTokens: 70_000, nonCacheTokens: 7_000, generations: 1 } },
          [minOf(currStart)]: { gemini: { totalTokens: 60_000, nonCacheTokens: 6_000, generations: 1 } },
        },
        recentConversations: [],
      },
    },
  ], 'dev-min', nowMs);

  const { quota: resMin } = buildQuotaForecasts({
    quota: {
      connected: true,
      accountHash: 'acc-min',
      groups: [
        {
          id: 'gemini',
          family: 'gemini',
          title: 'Gemini',
          windows: [
            {
              kind: '5h',
              windowId: 'gemini-5h',
              remainingFraction: 0.7,
              resetTime: new Date(currEnd).toISOString(),
              disabled: false,
            },
          ],
        },
      ],
    },
    merged: mergedMin,
    calibration: {},
    nowMs,
  });
  const fcMin = resMin.groups[0].windows[0].forecast;
  assert.equal(fcMin.currUsedTokens, 60_000);
  assert.equal(fcMin.prevCycleSource, 'adjacent');
  assert.equal(fcMin.prevCycleStartMs, currStart - WINDOW_5H_MS);
  assert.equal(fcMin.prevCycleEndMs, currStart);
  // tPrevStart (05:10) is before currStart - 5h (05:25), so only tPrevMid (08:00) is inside rolling prior 5h
  assert.equal(fcMin.prevUsedTokens, 70_000);

  // 2) Interrupted cycle immediately before currStart is recovered instead of skipped:
  // Morning [01:00, 06:00], afternoon activity at 07:30, then early reset at 10:25 => prevCycle = [07:30, 10:25]
  const tMorning = base0 + 1 * 3600_000;
  const tAfternoon = base0 + 7 * 3600_000 + 30 * 60_000;
  const { quota: resInt } = buildQuotaForecasts({
    quota: {
      connected: true,
      accountHash: 'acc-int',
      groups: [
        {
          id: 'gemini',
          family: 'gemini',
          title: 'Gemini',
          windows: [
            {
              kind: '5h',
              windowId: 'gemini-5h',
              remainingFraction: 0.8,
              resetTime: new Date(currEnd).toISOString(),
              disabled: false,
            },
          ],
        },
      ],
    },
    merged: {
      byMinute: {
        [minOf(tMorning)]: { gemini: { totalTokens: 500_000, nonCacheTokens: 50_000, generations: 4 } },
        [minOf(tAfternoon)]: { gemini: { totalTokens: 110_000, nonCacheTokens: 11_000, generations: 2 } },
        [minOf(currStart)]: { gemini: { totalTokens: 40_000, nonCacheTokens: 4_000, generations: 1 } },
      },
      legacyByDate: {},
    },
    calibration: {},
    nowMs,
  });
  const fcInt = resInt.groups[0].windows[0].forecast;
  assert.equal(fcInt.prevCycleSource, 'adjacent');
  assert.equal(fcInt.prevCycleStartMs, currStart - WINDOW_5H_MS);
  assert.equal(fcInt.prevCycleEndMs, currStart);
  assert.equal(fcInt.prevUsedTokens, 110_000);

  // 3) Floating-idle drift detection handles local clock skew > 5 min without recording fake cycles
  const idleProbes = new Map();
  const skewedNow1 = base0 + 12 * 3600_000; // local clock 10 min fast vs server
  const serverNow1 = skewedNow1 - 10 * 60_000;
  const idleQuota1 = {
    connected: true,
    accountHash: 'acc-skew',
    groups: [
      {
        id: 'gemini',
        family: 'gemini',
        title: 'Gemini',
        windows: [
          {
            kind: '5h',
            windowId: 'gemini-5h',
            remainingFraction: 1,
            resetTime: new Date(serverNow1 + WINDOW_5H_MS).toISOString(),
            disabled: false,
          },
        ],
      },
    ],
  };
  buildQuotaForecasts({ quota: idleQuota1, merged: { byMinute: {} }, calibration: {}, idleProbes, nowMs: skewedNow1 });
  const skewedNow2 = skewedNow1 + 60_000;
  const serverNow2 = serverNow1 + 60_000;
  const { quota: resDrift, calibrationUpdates: updDrift } = buildQuotaForecasts({
    quota: {
      ...idleQuota1,
      groups: [
        {
          ...idleQuota1.groups[0],
          windows: [{ ...idleQuota1.groups[0].windows[0], resetTime: new Date(serverNow2 + WINDOW_5H_MS).toISOString() }],
        },
      ],
    },
    merged: { byMinute: {} },
    calibration: {},
    idleProbes,
    nowMs: skewedNow2,
  });
  assert.equal(resDrift.groups[0].windows[0].forecast.cycleActive, false);
  assert.equal(Object.keys(updDrift).length, 0);

  // 4) Custom windowMinutes from RPC flows through normalizeQuotaSummary into forecast.windowMs
  const parsedCustom = normalizeQuotaSummary({
    response: {
      groups: [
        {
          displayName: 'Custom Tier',
          buckets: [{ bucketId: 'custom-daily', window: 'daily', windowMinutes: 1440, remainingFraction: 0.5, resetTime: new Date(nowMs + 12 * 3600_000).toISOString() }],
        },
      ],
    },
  });
  assert.equal(parsedCustom[0].windows[0].windowMinutes, 1440);
  const { quota: resCustom } = buildQuotaForecasts({
    quota: { connected: true, accountHash: 'acc-cust', groups: parsedCustom },
    merged: { byMinute: {} },
    calibration: {},
    nowMs,
  });
  assert.equal(resCustom.groups[0].windows[0].forecast.windowMs, 24 * 3600_000);

  // 5) Cross-device quotaCalibration sync + background observeQuota
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-cal-sync-'));
  try {
    const syncDir = path.join(tmpRoot, 'shared');
    const dataA = path.join(tmpRoot, 'devA');
    const dataB = path.join(tmpRoot, 'devB');
    const prevStart = nowMs - 12 * 86400_000;
    const prevEnd = prevStart + WINDOW_7D_MS;
    const nextStart = nowMs - 1 * 86400_000;
    const nextEnd = nextStart + WINDOW_7D_MS;

    const mgrA = new SyncManager({
      paths: { pluginDataDir: dataA, conversationsDir: path.join(tmpRoot, 'cA'), summariesDb: path.join(tmpRoot, 'sA.db') },
      collector: {
        async collect() {
          return {
            collectedAt: nowMs,
            conversationCount: 1,
            totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0, cacheHitRate: 0 },
            latestGeneration: null,
            byDate: {},
            byModel: {},
            bySlot: {},
            byMinute: {},
            recentConversations: [],
          };
        },
      },
      dataDir: dataA,
    });
    await mgrA.updateSettings({ syncMode: 'folder', syncDir, deviceName: 'Dev A' });

    const svcA = await createDashboardService({
      paths: { pluginDataDir: dataA, pluginConfig: path.join(tmpRoot, 'cfgA.json'), conversationsDir: path.join(tmpRoot, 'cA'), summariesDb: path.join(tmpRoot, 'sA.db') },
      syncManager: mgrA,
      quotaClient: {
        async fetch() {
          return {
            connected: true,
            accountHash: 'acc-sync',
            groups: [
              {
                id: 'gemini',
                family: 'gemini',
                title: 'Gemini',
                windows: [{ kind: 'weekly', windowId: 'gemini-weekly', remainingFraction: 0.75, resetTime: new Date(prevEnd).toISOString(), disabled: false }],
              },
            ],
            fetchedAt: new Date().toISOString(),
          };
        },
      },
    });
    await svcA.observeQuota({ forceQuota: true });
    // Wait briefly for async calibration file flush then sync to shared folder
    await new Promise((r) => setTimeout(r, 40));
    await mgrA.syncOnce();

    // Device B (empty local calibration) syncs from shared folder and sees Device A's recorded cycle!
    const mgrB = new SyncManager({
      paths: { pluginDataDir: dataB, conversationsDir: path.join(tmpRoot, 'cB'), summariesDb: path.join(tmpRoot, 'sB.db') },
      collector: {
        async collect() {
          return {
            collectedAt: nowMs,
            conversationCount: 0,
            totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0, cacheHitRate: 0 },
            latestGeneration: null,
            byDate: {},
            byModel: {},
            bySlot: {},
            byMinute: {},
            recentConversations: [],
          };
        },
      },
      dataDir: dataB,
    });
    await mgrB.updateSettings({ syncMode: 'folder', syncDir, deviceName: 'Dev B' });
    const svcB = await createDashboardService({
      paths: { pluginDataDir: dataB, pluginConfig: path.join(tmpRoot, 'cfgB.json'), conversationsDir: path.join(tmpRoot, 'cB'), summariesDb: path.join(tmpRoot, 'sB.db') },
      syncManager: mgrB,
      quotaClient: {
        async fetch() {
          return {
            connected: true,
            accountHash: 'acc-sync',
            groups: [
              {
                id: 'gemini',
                family: 'gemini',
                title: 'Gemini',
                windows: [{ kind: 'weekly', windowId: 'gemini-weekly', remainingFraction: 0.9, resetTime: new Date(nextEnd).toISOString(), disabled: false }],
              },
            ],
            fetchedAt: new Date().toISOString(),
          };
        },
      },
    });
    const dashB = await svcB.getDashboard({ forceSync: true, forceQuota: true });
    const fcB = dashB.quota.groups[0].windows[0].forecast;
    assert.equal(fcB.prevCycleSource, 'adjacent');
    assert.ok(Math.abs(fcB.prevCycleStartMs - (nextEnd - 2 * WINDOW_7D_MS)) <= 1000);
    assert.ok(Math.abs(fcB.prevCycleEndMs - (nextEnd - WINDOW_7D_MS)) <= 1000);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('buildQuotaForecasts and computeCacheHitRate track cycle cache hit rates', () => {
  assert.equal(computeCacheHitRate(2000, 8000), 0.8);
  assert.equal(computeCacheHitRate(0, 0), 0);

  const nowMs = Date.parse('2026-11-24T05:00:00Z');
  const minCurr = Math.floor((nowMs - 30 * 60_000) / 60_000);
  const minPrev = Math.floor((nowMs - 4 * 60 * 60_000) / 60_000);

  const { quota } = buildQuotaForecasts({
    nowMs,
    quota: {
      connected: true,
      accountHash: 'acct',
      groups: [
        {
          id: 'gemini',
          title: 'Gemini',
          family: 'gemini',
          windows: [
            {
              kind: '5h',
              windowMinutes: 300,
              remainingFraction: 0.7,
              resetTime: new Date(nowMs + 3 * 60 * 60_000).toISOString(),
            },
          ],
        },
      ],
    },
    merged: {
      byMinute: {
        [String(minCurr)]: {
          gemini: { totalTokens: 10000, nonCacheTokens: 2500, inputTokens: 2000, cacheReadTokens: 7500, generations: 2 },
        },
        [String(minPrev)]: {
          gemini: { totalTokens: 8000, nonCacheTokens: 4000, inputTokens: 3000, cacheReadTokens: 4000, generations: 1 },
        },
      },
    },
  });

  const fc = quota.groups[0].windows[0].forecast;
  assert.equal(fc.currInputTokens, 2000);
  assert.equal(fc.currCacheReadTokens, 7500);
  assert.equal(fc.currCacheHitRate, 0.7895);
  assert.equal(fc.prevCacheHitRate, 0.5714);
});

test('WebDAV rate limit (503) avoids MKCOL amplification, applies cooldown, and throttles unchanged/frequent syncs', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-dav-limit-'));
  const methodCounts = { PROPFIND: 0, MKCOL: 0, PUT: 0, GET: 0 };
  let inject503 = false;
  let tokensNow = 1000;
  const now = Date.now();
  const today = toLocalDateKey(now);

  const davServer = http.createServer(async (req, res) => {
    methodCounts[req.method] = (methodCounts[req.method] || 0) + 1;
    if (inject503) {
      res.writeHead(503, { 'Retry-After': '120', 'Content-Type': 'application/xml' });
      res.end('<error>BlockedTemporarily</error>');
      return;
    }
    const p = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (req.method === 'PROPFIND') {
      const normalized = p.endsWith('/') ? p : `${p}/`;
      const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${normalized}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response></D:multistatus>`;
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }
    if (req.method === 'PUT') {
      for await (const chunk of req) void chunk;
      res.writeHead(201);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => davServer.listen(0, '127.0.0.1', r));
  try {
    const davPort = davServer.address().port;
    const dataDir = path.join(tmpRoot, 'data');
    const fakeCollector = {
      async collect() {
        return {
          collectedAt: Date.now(),
          conversationCount: 1,
          totals: { inputTokens: tokensNow, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: tokensNow, generations: 1, cacheHitRate: 0 },
          latestGeneration: null,
          byDate: { [today]: { inputTokens: tokensNow, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: tokensNow, generations: 1 } },
          byModel: {},
          recentConversations: [],
        };
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      collector: fakeCollector,
      dataDir,
      minWebDavIntervalMs: 60_000,
    });

    await manager.updateSettings({
      syncMode: 'webdav',
      webdav: { url: `http://127.0.0.1:${davPort}/dav`, remotePath: '/agy-sync-dashboard', username: 'u', password: 'p' },
    });
    assert.equal(methodCounts.PUT, 2);

    // 1. Background sync (forceWebDav: false) within 60s must throttle without hitting WebDAV
    const propfindBeforeThrottle = methodCounts.PROPFIND;
    const throttledRes = await manager.syncOnce({ forceWebDav: false });
    assert.equal(throttledRes.syncStatus.ok, true);
    assert.equal(methodCounts.PROPFIND, propfindBeforeThrottle);
    assert.equal(methodCounts.PUT, 2);

    // 2. Explicit forceWebDav with unchanged tokens skips redundant PUT
    await manager.syncOnce({ forceWebDav: true });
    assert.equal(methodCounts.PUT, 2);

    // 3. Explicit forceWebDav with changed tokens uploads PUT
    tokensNow = 2000;
    await manager.syncOnce({ forceWebDav: true });
    assert.equal(methodCounts.PUT, 3);

    // 4. Server returns 503 on PROPFIND: must NOT fall through to MKCOL, must enter cooldown
    inject503 = true;
    manager.webdavClient.ensuredKey = null;
    const errRes = await manager.syncOnce({ forceWebDav: true });
    assert.equal(errRes.syncStatus.ok, false);
    assert.match(errRes.syncStatus.error, /503/);
    assert.match(errRes.syncStatus.error, /cooldown/);
    assert.equal(methodCounts.MKCOL, 0);

    // 5. Subsequent sync during active cooldown skips network calls completely
    const hitsDuringBan = methodCounts.PROPFIND;
    const cooledRes = await manager.syncOnce({ forceWebDav: true });
    assert.equal(cooledRes.syncStatus.ok, false);
    assert.equal(methodCounts.PROPFIND, hitsDuringBan);
  } finally {
    await new Promise((r) => davServer.close(r));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

function buildTarRecord(entryName, content = '', typeFlag = '0') {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const header = Buffer.alloc(512, 0);
  header.write(entryName.slice(0, 100), 0, 'utf8');
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad, 0)]);
}

test('updater checks GitHub releases, safely extracts tar.gz, and updates installed sidecar plugin', async () => {
  assert.equal(compareSemver('1.7.2', '1.7.1'), 1);
  assert.equal(compareSemver('v1.8.0', '1.7.9'), 1);
  assert.equal(compareSemver('1.7.1', '1.7.1'), 0);
  assert.equal(compareSemver('1.6.9', '1.7.0'), -1);

  assert.equal(isAllowedGitHubUrl('https://github.com/reona-ou/agy-sync-dashboard/releases'), true);
  assert.equal(isAllowedGitHubUrl('https://codeload.github.com/reona-ou/agy-sync-dashboard/tar.gz/refs/tags/v1.8.0'), true);
  assert.equal(isAllowedGitHubUrl('https://objects.githubusercontent.com/github-production-release-asset/foo.vsix'), true);
  assert.equal(isAllowedGitHubUrl('http://github.com/foo'), false);
  assert.equal(isAllowedGitHubUrl('https://evil.example.com/archive.tar.gz'), false);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-updater-test-'));
  try {
    const tarStream = Buffer.concat([
      buildTarRecord('pax_global_header', '52 comment=abc\n', 'g'),
      buildTarRecord('reona-ou-agy-sync-dashboard-abc1234/', '', '5'),
      buildTarRecord('reona-ou-agy-sync-dashboard-abc1234/plugin.json', JSON.stringify({ name: 'agy-sync-dashboard', version: '1.8.0' })),
      buildTarRecord('reona-ou-agy-sync-dashboard-abc1234/sidecars/dashboard/new.mjs', 'export const v = 180;\n'),
      buildTarRecord('reona-ou-agy-sync-dashboard-abc1234/../escape.txt', 'bad\n'),
      Buffer.alloc(1024, 0),
    ]);
    const gzBuffer = zlib.gzipSync(tarStream);

    const extractDir = path.join(tmpRoot, 'extract-check');
    await extractTarGzBuffer(gzBuffer, extractDir, { stripComponents: 1 });
    assert.equal(JSON.parse(await fs.readFile(path.join(extractDir, 'plugin.json'), 'utf8')).version, '1.8.0');
    assert.equal(await fs.readFile(path.join(extractDir, 'sidecars', 'dashboard', 'new.mjs'), 'utf8'), 'export const v = 180;\n');
    await assert.rejects(fs.access(path.join(tmpRoot, 'escape.txt')));

    const pluginRoot = path.join(tmpRoot, 'installed-plugin');
    await fs.mkdir(path.join(pluginRoot, 'sidecars', 'dashboard'), { recursive: true });
    await fs.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'agy-sync-dashboard', version: '1.7.1' }));
    await fs.writeFile(path.join(pluginRoot, 'sidecars', 'dashboard', 'stale.mjs'), 'old');

    const dataDir = path.join(tmpRoot, 'data');
    const mockFetch = async (url) => {
      if (String(url).includes('api.github.com')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.8.0',
            html_url: 'https://github.com/reona-ou/agy-sync-dashboard/releases/tag/v1.8.0',
            tarball_url: 'https://codeload.github.com/reona-ou/agy-sync-dashboard/tar.gz/refs/tags/v1.8.0',
            body: 'Bug fixes',
            assets: [
              {
                name: 'agy-sync-dashboard-vscode-1.8.0.vsix',
                browser_download_url: 'https://github.com/reona-ou/agy-sync-dashboard/releases/download/v1.8.0/agy-sync-dashboard-vscode-1.8.0.vsix',
                size: 1234,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(gzBuffer, { status: 200 });
    };

    const service = await createDashboardService({
      dataDir,
      pluginRoot,
      fetchImpl: mockFetch,
      paths: {
        conversationsDir: path.join(tmpRoot, 'convs'),
        summariesDb: path.join(tmpRoot, 'missing.db'),
        pluginDataDir: dataDir,
        pluginConfig: path.join(tmpRoot, 'missing.json'),
      },
    });
    const server = createStandaloneHttpServer(service, { controlToken: 'upd-tok' });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const postHeaders = { 'Content-Type': 'application/json', 'x-agy-sync-token': 'upd-tok' };

    try {
      const initSettings = await (await fetch(`${base}/api/settings`)).json();
      assert.equal(initSettings.settings.checkUpdatesOnStartup, true);
      const disabledSettings = await (
        await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: postHeaders,
          body: JSON.stringify({ checkUpdatesOnStartup: false }),
        })
      ).json();
      assert.equal(disabledSettings.settings.checkUpdatesOnStartup, false);

      const checkRes = await (await fetch(`${base}/api/update/check`)).json();
      assert.equal(checkRes.hasUpdate, true);
      assert.equal(checkRes.currentVersion, '1.7.1');
      assert.equal(checkRes.latestVersion, '1.8.0');
      assert.equal(checkRes.canSelfUpdate, true);
      assert.equal(checkRes.vsixAsset.name, 'agy-sync-dashboard-vscode-1.8.0.vsix');

      const applyRes = await (await fetch(`${base}/api/update/apply`, { method: 'POST', headers: postHeaders, body: '{}' })).json();
      assert.equal(applyRes.updated, true);
      assert.equal(applyRes.version, '1.8.0');
      assert.equal(applyRes.restartRequired, true);
      assert.equal(JSON.parse(await fs.readFile(path.join(pluginRoot, 'plugin.json'), 'utf8')).version, '1.8.0');
      await assert.rejects(fs.access(path.join(pluginRoot, 'sidecars', 'dashboard', 'stale.mjs')));

      // Guard: dev repo with .git refuses self-update
      await fs.mkdir(path.join(pluginRoot, '.git'), { recursive: true });
      const devCheck = await (await fetch(`${base}/api/update/check`)).json();
      assert.equal(devCheck.isDevRepo, true);
      assert.equal(devCheck.canSelfUpdate, false);

      // Fallback: when GitHub API returns 403 rate limit, checkForUpdates falls back to web endpoints
      const { checkForUpdates } = await import('../sidecars/dashboard/updater.mjs');
      const fallbackCheck = await checkForUpdates({
        currentVersion: '1.9.1',
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('api.github.com')) {
            return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), { status: 403 });
          }
          if (u.endsWith('/releases/latest')) {
            return new Response('', {
              status: 302,
              headers: { Location: 'https://github.com/reona-ou/agy-sync-dashboard/releases/tag/v1.9.2' },
            });
          }
          if (u.includes('/releases/expanded_assets/v1.9.2')) {
            return new Response(
              '<a href="/reona-ou/agy-sync-dashboard/releases/download/v1.9.2/agy-sync-dashboard-vscode-1.9.2.vsix">vsix</a>',
              { status: 200 }
            );
          }
          if (u.endsWith('/releases.atom')) {
            return new Response(
              `<?xml version="1.0" encoding="UTF-8"?><feed><entry><link rel="alternate" href="https://github.com/reona-ou/agy-sync-dashboard/releases/tag/v1.9.2"/><title>v1.9.2</title><updated>2026-12-02T06:23:28Z</updated><content type="html">&lt;p&gt;Exclude historical data&lt;/p&gt;</content></entry></feed>`,
              { status: 200 }
            );
          }
          return new Response('', { status: 404 });
        },
      });
      assert.equal(fallbackCheck.ok, true);
      assert.equal(fallbackCheck.latestVersion, '1.9.2');
      assert.equal(fallbackCheck.hasUpdate, true);
      assert.equal(fallbackCheck.publishedAt, '2026-12-02T06:23:28Z');
      assert.equal(fallbackCheck.notes, 'Exclude historical data');
      assert.equal(fallbackCheck.vsixAsset?.name, 'agy-sync-dashboard-vscode-1.9.2.vsix');
      assert.equal(
        fallbackCheck.vsixAsset?.url,
        'https://github.com/reona-ou/agy-sync-dashboard/releases/download/v1.9.2/agy-sync-dashboard-vscode-1.9.2.vsix'
      );
      assert.equal(
        fallbackCheck.tarballUrl,
        'https://codeload.github.com/reona-ou/agy-sync-dashboard/tar.gz/refs/tags/v1.9.2'
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('SyncManager collects mirrored SSH remote devices, publishes them to syncDir/WebDAV, and merges totals', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-mirror-sync-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const syncDir = path.join(tmpRoot, 'sync');
    const mirrorId = 'gpu-workstation-a1b2c3';
    const mirrorDir = path.join(dataDir, 'remote-mirrors', mirrorId);
    const mirrorConvDir = path.join(mirrorDir, 'conversations');
    await fs.mkdir(mirrorConvDir, { recursive: true });

    // Minimal protobuf blob for gen_metadata: g1={modelId(19)="gemini-4-hydrogen", usage(4)={in(2)=300, out(3)=100, cr(5)=600, respId(11)="r-mir-1"}}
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
    const usageBuf = Buffer.concat([
      fVar(2, 300),
      fVar(3, 100),
      fVar(5, 600),
      fBytes(11, Buffer.from('r-mir-1', 'utf8')),
    ]);
    const g1Buf = Buffer.concat([fBytes(4, usageBuf), fBytes(19, Buffer.from('gemini-4-hydrogen', 'utf8'))]);
    const topBuf = fBytes(1, g1Buf);

    const dbPath = path.join(mirrorConvDir, 'conv-remote-1.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (0, ?)').run(topBuf);
    db.close();

    const now = Date.now();
    await fs.writeFile(
      path.join(mirrorDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: mirrorId,
        deviceName: 'GPU-Workstation',
        hostname: 'GPU-Workstation',
        platform: 'linux',
        syncedAt: now,
      }),
      'utf8'
    );

    const fakeLocalCollector = {
      async collect() {
        return {
          collectedAt: now,
          conversationCount: 0,
          totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0, cacheHitRate: 0 },
          latestGeneration: null,
          byDate: {},
          byModel: {},
          recentConversations: [],
        };
      },
    };

    const uploaded = [];
    const fakeWebDav = {
      async uploadSnapshot(_cfg, snap) {
        uploaded.push(snap.deviceId);
        return { url: `http://dav/devices/${snap.deviceId}.json`, hash: `h-${snap.deviceId}-${snap.local.totals.totalTokens}`, skipped: false };
      },
      async fetchPeerSnapshots() {
        return { peerSnapshots: [], conflictFiles: [] };
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'local-convs'), summariesDb: path.join(tmpRoot, 'local-s.db') },
      collector: fakeLocalCollector,
      webdavClient: fakeWebDav,
      dataDir,
    });

    await manager.updateSettings({
      syncMode: 'both',
      syncDir,
      webdav: { url: 'http://dav.local/webdav', remotePath: '/agy', username: 'u', password: 'p' },
    });

    assert.equal(manager.lastMerged.merged.deviceCount, 2);
    assert.equal(manager.lastMerged.merged.totals.totalTokens, 1000);
    const remDev = manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId);
    assert.ok(remDev);
    assert.equal(remDev.deviceName, 'GPU-Workstation');
    assert.equal(remDev.totals.totalTokens, 1000);

    // Verify mirrored remote snapshot was also published to syncDir and WebDAV
    const folderSnap = JSON.parse(await fs.readFile(path.join(syncDir, 'devices', `${mirrorId}.json`), 'utf8'));
    assert.equal(folderSnap.local.totals.totalTokens, 1000);
    assert.ok(uploaded.includes(mirrorId));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('QuotaClient falls back to remoteEndpoint when local discovery fails and notifyRemoteMirror wires it without leaking csrf', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-remote-rpc-'));
  const rpcCalls = [];
  const rpcServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    void raw;
    if (req.headers['x-codeium-csrf-token'] !== 'remote-hub-csrf') {
      res.writeHead(403);
      res.end();
      return;
    }
    const method = String(req.url || '').split('/').pop();
    rpcCalls.push(method);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (method === 'GetUserStatus') {
      res.end(JSON.stringify({ userStatus: { email: 'alice@example.com', userTier: { name: 'Pro' } } }));
    } else if (method === 'RetrieveUserQuotaSummary') {
      res.end(
        JSON.stringify({
          groups: [
            {
              groupId: 'gemini',
              displayName: 'Gemini',
              buckets: [{ bucketId: '5h', window: '5h', remainingFraction: 0.85, resetTime: new Date(Date.now() + 3600_000).toISOString() }],
            },
          ],
        })
      );
    } else if (method === 'GetAllCascadeTrajectories') {
      res.end(
        JSON.stringify({
          trajectorySummaries: {
            'remote-traj-1': {
              summary: 'Remote SSH Task',
              status: 'CASCADE_RUN_STATUS_RUNNING',
              lastModifiedTime: new Date().toISOString(),
            },
          },
        })
      );
    } else {
      res.end('{}');
    }
  });

  await new Promise((resolve) => rpcServer.listen(0, '127.0.0.1', resolve));
  const rpcPort = rpcServer.address().port;

  try {
    let localAvailable = false;
    const quotaClient = new QuotaClient(null, {
      discoverLocal: async () => {
        if (!localAvailable) throw new Error('等待 Antigravity 本地接口就绪');
        return { pid: 100, port: rpcPort, csrf: 'remote-hub-csrf' };
      },
    });

    // Reject non-loopback hosts safely
    quotaClient.setRemoteEndpoint({ host: 'evil.example.com', port: rpcPort, csrf: 'remote-hub-csrf' });
    assert.equal(quotaClient.remoteEndpoint, null);

    const dataDir = path.join(tmpRoot, 'data');
    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      collector: {
        async collect() {
          return {
            collectedAt: Date.now(),
            conversationCount: 0,
            totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0 },
            byDate: {},
            byModel: {},
            recentConversations: [],
          };
        },
      },
      dataDir,
    });

    const service = await createDashboardService({
      paths: { pluginDataDir: dataDir, pluginConfig: path.join(tmpRoot, 'cfg.json'), conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
      syncManager: manager,
      quotaClient,
    });

    // Without remote endpoint and without local Antigravity, quota stays disconnected
    const before = await service.getDashboard({ forceQuota: true });
    assert.equal(before.quota.connected, false);
    assert.match(before.quota.error, /等待 Antigravity 本地接口就绪/);

    // Notify with forwarded Remote-SSH RPC endpoint
    const notifyRes = await service.notifyRemoteMirror({
      active: true,
      isRemote: true,
      hostAlias: 'GPU-Workstation',
      remoteHome: '/home/user',
      deviceId: 'gpu-1',
      remoteRpcEndpoint: {
        protocol: 'http:',
        host: '127.0.0.1',
        port: rpcPort,
        csrf: 'remote-hub-csrf',
        remotePid: 212417,
        remotePort: 44123,
        hostAlias: 'GPU-Workstation',
      },
    });
    assert.equal(JSON.stringify(notifyRes).includes('remote-hub-csrf'), false);

    const dash = await service.getDashboard({ forceQuota: true });
    assert.equal(dash.quota.connected, true);
    assert.equal(dash.quota.source, 'remote-ssh');
    assert.equal(dash.quota.remoteHost, 'GPU-Workstation');
    assert.equal(dash.quota.groups[0].windows[0].remainingFraction, 0.85);
    assert.equal(dash.sessionContext.current.conversationId, 'remote-traj-1');
    assert.equal(dash.sessionContext.current.isRunning, true);
    assert.equal(JSON.stringify(dash).includes('remote-hub-csrf'), false);
    assert.ok(rpcCalls.includes('GetUserStatus'));
    assert.ok(rpcCalls.includes('RetrieveUserQuotaSummary'));

    // When local Antigravity becomes available, force refresh prefers local over remote fallback
    localAvailable = true;
    const localDash = await service.getDashboard({ forceQuota: true });
    assert.equal(localDash.quota.connected, true);
    assert.equal(localDash.quota.source, 'local');

    // Disconnecting remote mirror clears remoteEndpoint
    await service.notifyRemoteMirror({ active: false, isRemote: true });
    assert.equal(quotaClient.remoteEndpoint, null);
  } finally {
    await new Promise((resolve) => rpcServer.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('SyncManager keeps stale remote-mirror timestamps from overwriting fresher WebDAV peers or triggering proxy uploads', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-mirror-stale-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const mirrorId = 'gpu-workstation-a1b2c3';
    const mirrorDir = path.join(dataDir, 'remote-mirrors', mirrorId);
    const mirrorConvDir = path.join(mirrorDir, 'conversations');
    await fs.mkdir(mirrorConvDir, { recursive: true });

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
    const usageBuf = Buffer.concat([
      fVar(2, 300),
      fVar(3, 100),
      fVar(5, 600),
      fBytes(11, Buffer.from('r-stale-1', 'utf8')),
    ]);
    const g1Buf = Buffer.concat([fBytes(4, usageBuf), fBytes(19, Buffer.from('gemini-4-hydrogen', 'utf8'))]);
    const topBuf = fBytes(1, g1Buf);

    const now = Date.now();
    const staleAt = now - 3600_000;
    const dbPath = path.join(mirrorConvDir, 'conv-stale-1.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (0, ?)').run(topBuf);
    db.close();
    await fs.utimes(dbPath, staleAt / 1000, staleAt / 1000);

    await fs.writeFile(
      path.join(mirrorDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: mirrorId,
        deviceName: 'GPU-Workstation',
        hostname: 'GPU-Workstation',
        platform: 'linux',
        syncedAt: staleAt,
      }),
      'utf8'
    );

    const webdavPeerSnapshot = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: mirrorId,
      instanceId: 'remote-inst-001',
      deviceName: 'GPU-Workstation',
      hostname: 'GPU-Workstation',
      platform: 'linux',
      updatedAt: now,
      local: {
        collectedAt: now,
        conversationCount: 2,
        totals: {
          inputTokens: 1500,
          outputTokens: 500,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 5000,
          generations: 2,
          cacheHitRate: 0.6667,
        },
        latestGeneration: null,
        byDate: {},
        byModel: {},
        recentConversations: [],
      },
    };

    const fakeLocalCollector = {
      async collect() {
        return {
          collectedAt: Date.now(),
          conversationCount: 0,
          totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0, cacheHitRate: 0 },
          latestGeneration: null,
          byDate: {},
          byModel: {},
          recentConversations: [],
        };
      },
    };

    const uploadedIds = [];
    const fakeWebDav = {
      async uploadSnapshot(_cfg, snap) {
        uploadedIds.push(snap.deviceId);
        return { url: `http://198.51.100.10/webdav/devices/${snap.deviceId}.json`, hash: `h-${snap.deviceId}`, skipped: false };
      },
      async fetchPeerSnapshots() {
        return { peerSnapshots: [webdavPeerSnapshot], conflictFiles: [] };
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'local-convs'), summariesDb: path.join(tmpRoot, 'local-s.db') },
      collector: fakeLocalCollector,
      webdavClient: fakeWebDav,
      dataDir,
    });

    await manager.updateSettings({
      syncMode: 'webdav',
      webdav: { url: 'http://198.51.100.10/webdav', remotePath: '/agy', username: 'user', password: 'p' },
    });

    // 1. Stale syncedAt (T - 1h) must NOT be inflated by collector's Date.now(): WebDAV (5000) wins over mirror (1000) and no proxy PUT occurs.
    const dev = manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId);
    assert.ok(dev);
    assert.equal(dev.totals.totalTokens, 5000);
    assert.equal(uploadedIds.includes(mirrorId), false);

    // 2. Legacy meta.json without syncedAt falls back to latestGeneration.timestampMs (not collectedAt).
    uploadedIds.length = 0;
    await fs.writeFile(
      path.join(mirrorDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: mirrorId,
        deviceName: 'GPU-Workstation',
        hostname: 'GPU-Workstation',
        platform: 'linux',
      }),
      'utf8'
    );
    await manager.syncOnce({ forceWebDav: true });
    assert.equal(manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId)?.totals.totalTokens, 5000);
    assert.equal(uploadedIds.includes(mirrorId), false);

    // 3. Exact timestamp tie (updatedAt === now) must keep direct instanceId snapshot and skip proxy PUT (strict > check).
    uploadedIds.length = 0;
    await fs.writeFile(
      path.join(mirrorDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: mirrorId,
        deviceName: 'GPU-Workstation',
        hostname: 'GPU-Workstation',
        platform: 'linux',
        syncedAt: now,
      }),
      'utf8'
    );
    await manager.syncOnce({ forceWebDav: true });
    assert.equal(manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId)?.totals.totalTokens, 5000);
    assert.equal(uploadedIds.includes(mirrorId), false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('SyncManager skips proxy WebDAV uploads and trusts WebDAV when meta.peerSelfSync is true (with offline fallback)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-mirror-selfsync-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const mirrorId = 'labnode-abc123';
    const mirrorDir = path.join(dataDir, 'remote-mirrors', mirrorId);
    const mirrorConvDir = path.join(mirrorDir, 'conversations');
    await fs.mkdir(mirrorConvDir, { recursive: true });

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
    const usageBuf = Buffer.concat([
      fVar(2, 300),
      fVar(3, 100),
      fVar(5, 600),
      fBytes(11, Buffer.from('r-self-1', 'utf8')),
    ]);
    const g1Buf = Buffer.concat([fBytes(4, usageBuf), fBytes(19, Buffer.from('gemini-4-hydrogen', 'utf8'))]);
    const topBuf = fBytes(1, g1Buf);

    const db = new DatabaseSync(path.join(mirrorConvDir, 'conv-self-1.db'));
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (0, ?)').run(topBuf);
    db.close();

    const now = Date.now();
    await fs.writeFile(
      path.join(mirrorDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: mirrorId,
        deviceName: 'LabNode',
        hostname: 'lab-node',
        platform: 'linux',
        peerSelfSync: true,
        syncedAt: now,
      }),
      'utf8'
    );

    let davPeers = [
      {
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        deviceId: mirrorId,
        instanceId: 'lab-inst-99',
        deviceName: 'LabNode',
        hostname: 'lab-node',
        platform: 'linux',
        updatedAt: now - 60_000, // Even if WebDAV snapshot is 1m older than mirror keepalive, WebDAV is trusted.
        local: {
          collectedAt: now - 60_000,
          conversationCount: 2,
          totals: {
            inputTokens: 2000,
            outputTokens: 500,
            cacheReadTokens: 2500,
            cacheWriteTokens: 0,
            thinkingTokens: 0,
            totalTokens: 5000,
            generations: 2,
            cacheHitRate: 0.5556,
          },
          latestGeneration: null,
          byDate: {},
          byModel: {},
          recentConversations: [],
        },
      },
    ];

    const uploadedIds = [];
    const fakeWebDav = {
      async uploadSnapshot(_cfg, snap) {
        uploadedIds.push(snap.deviceId);
        return { url: `http://198.51.100.10/webdav/devices/${snap.deviceId}.json`, hash: `h-${snap.deviceId}`, skipped: false };
      },
      async fetchPeerSnapshots() {
        return { peerSnapshots: davPeers, conflictFiles: [] };
      },
    };

    const manager = new SyncManager({
      paths: { pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'local-convs'), summariesDb: path.join(tmpRoot, 'local-s.db') },
      collector: {
        async collect() {
          return {
            collectedAt: Date.now(),
            conversationCount: 0,
            totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 0, generations: 0, cacheHitRate: 0 },
            latestGeneration: null,
            byDate: {},
            byModel: {},
            recentConversations: [],
          };
        },
      },
      webdavClient: fakeWebDav,
      dataDir,
    });

    await manager.updateSettings({
      syncMode: 'webdav',
      webdav: { url: 'http://198.51.100.10/webdav', remotePath: '/agy', username: 'user', password: 'p' },
    });

    // Active peerSelfSync mirror must NOT trigger proxy PUT and must trust existing WebDAV peer (even on throttled cache hit).
    assert.equal(uploadedIds.includes(mirrorId), false);
    assert.equal(manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId)?.totals.totalTokens, 5000);

    await manager.syncOnce({ forceWebDav: false });
    assert.equal(manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId)?.totals.totalTokens, 5000);

    // Offline fallback: when WebDAV has no snapshot for the device yet, mirror data is still shown locally without proxy PUT.
    davPeers = [];
    uploadedIds.length = 0;
    await manager.syncOnce({ forceWebDav: true });
    assert.equal(uploadedIds.includes(mirrorId), false);
    assert.equal(manager.lastMerged.merged.devices.find((d) => d.deviceId === mirrorId)?.totals.totalTokens, 1000);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('applyCyclePeriodsToMerged switches 7d period bucket to active quota cycle per family and falls back when disconnected', () => {
  const nowMs = Date.parse('2026-12-14T12:00:00Z');
  const slotNow = Math.floor(nowMs / SLOT_MS);
  const slot1dAgo = slotNow - Math.floor((24 * 3600_000) / SLOT_MS);
  const slot4dAgo = slotNow - Math.floor((4 * 24 * 3600_000) / SLOT_MS);
  const today = toLocalDateKey(nowMs);

  const dev = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'dev-cycle',
    deviceName: 'Workstation',
    hostname: 'GPU-Workstation',
    platform: 'linux',
    arch: 'x64',
    updatedAt: nowMs,
    local: {
      collectedAt: nowMs,
      conversationCount: 2,
      totals: { inputTokens: 3000, outputTokens: 1000, cacheReadTokens: 6000, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 10000, generations: 4 },
      byDate: {
        [today]: { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 1000, generations: 1 },
      },
      byModel: {
        'gemini-3-flash': { displayName: 'Gemini 3 Flash', inputTokens: 2000, outputTokens: 500, cacheReadTokens: 4500, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 7000, generations: 3 },
        'claude-sonnet-4-6': { displayName: 'Claude Sonnet 4.6', inputTokens: 1000, outputTokens: 500, cacheReadTokens: 1500, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 1 },
      },
      bySlotModel: {
        [slot4dAgo]: {
          'gemini-3-flash': { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 3000, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 4000, generations: 1 },
        },
        [slot1dAgo]: {
          'gemini-3-flash': { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 1500, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 2 },
          'claude-sonnet-4-6': { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 1500, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 3000, generations: 1 },
        },
      },
      recentConversations: [],
    },
  };

  const merged = mergeDeviceSnapshots([dev], 'dev-cycle', nowMs);
  // Default rolling 7d includes both 4d-ago and 1d-ago slots = 10000
  assert.equal(merged.periods['7d'].totalTokens, 10000);

  // Disconnected quota keeps rolling 7d fallback
  const fallbackMerged = applyCyclePeriodsToMerged(merged, { connected: false, groups: [] }, nowMs);
  assert.equal(fallbackMerged.periods['7d'].totalTokens, 10000);

  // Active quota cycle: gemini started 2 days ago (excludes 4d-ago slot), claude is floating idle (0)
  const geminiCycleStart = nowMs - 2 * 24 * 3600_000;
  const geminiCycleEnd = geminiCycleStart + WINDOW_7D_MS;
  const enrichedQuota = {
    connected: true,
    groups: [
      {
        family: 'gemini',
        windows: [
          {
            kind: 'weekly',
            forecast: {
              cycleStartMs: geminiCycleStart,
              cycleEndMs: geminiCycleEnd,
              cycleActive: true,
            },
          },
        ],
      },
      {
        family: 'claude_gpt',
        windows: [
          {
            kind: 'weekly',
            forecast: {
              cycleStartMs: nowMs,
              cycleEndMs: nowMs + WINDOW_7D_MS,
              cycleActive: false,
            },
          },
        ],
      },
    ],
  };

  const cycleMerged = applyCyclePeriodsToMerged(merged, enrichedQuota, nowMs);
  // Only gemini 1d-ago slot (3000) is in the active cycle
  assert.equal(cycleMerged.periods['7d'].totalTokens, 3000);
  assert.equal(cycleMerged.devices[0].periods['7d'].totalTokens, 3000);
  assert.equal(cycleMerged.devices[0].models['gemini-3-flash'].periods['7d'].totalTokens, 3000);
  assert.equal(cycleMerged.devices[0].models['claude-sonnet-4-6'].periods['7d'].totalTokens, 0);
  assert.equal(cycleMerged.models.find((m) => m.modelId === 'gemini-3-flash')?.periods['7d'].totalTokens, 3000);
  assert.equal(cycleMerged.models.find((m) => m.modelId === 'claude-sonnet-4-6')?.periods['7d'].totalTokens, 0);
  // Original merged object remains unmutated
  assert.equal(merged.periods['7d'].totalTokens, 10000);
});

test('mergeDeviceSnapshots enriches legacy/partial peer snapshots using receiver PriceBook without mutating input', () => {
  const nowMs = Date.parse('2026-12-14T08:00:00Z');
  const minuteKey = String(Math.floor((nowMs - 60_000) / 60_000));
  const todayKey = new Date(nowMs).toISOString().slice(0, 10);

  // Legacy peer without costUsd/costTokens, using gemini-4-hydrogen [1.5, 0.075, 1.5, 7.5] per 1M
  const legacyPeer = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'legacy-peer',
    deviceName: 'LegacyPeer',
    updatedAt: nowMs,
    local: {
      totals: {
        totalTokens: 1_000_000,
        inputTokens: 100_000,
        cacheReadTokens: 800_000,
        cacheWriteTokens: 0,
        outputTokens: 100_000,
        nonCacheTokens: 200_000,
        generations: 1,
      },
      byDate: {
        [todayKey]: {
          totalTokens: 1_000_000,
          inputTokens: 100_000,
          cacheReadTokens: 800_000,
          outputTokens: 100_000,
          nonCacheTokens: 200_000,
          generations: 1,
        },
      },
      byMinute: {
        [minuteKey]: {
          gemini: {
            totalTokens: 1_000_000,
            inputTokens: 100_000,
            cacheReadTokens: 800_000,
            outputTokens: 100_000,
            nonCacheTokens: 200_000,
            generations: 1,
          },
        },
      },
      byModel: {
        'gemini-4-hydrogen-medium': {
          displayName: 'Gemini 4 Hydrogen (Medium)',
          totalTokens: 1_000_000,
          inputTokens: 100_000,
          cacheReadTokens: 800_000,
          cacheWriteTokens: 0,
          outputTokens: 100_000,
          nonCacheTokens: 200_000,
          generations: 1,
        },
      },
    },
  };

  // Expected: 0.1*1.5 + 0.8*0.075 + 0.1*7.5 = 0.15 + 0.06 + 0.75 = $0.96
  const priceBook = new PriceBook({ enabled: false });
  const merged = mergeDeviceSnapshots([legacyPeer], 'local-dev', nowMs, null, priceBook);

  assert.ok(Math.abs(merged.totals.costUsd - 0.96) < 1e-6);
  assert.equal(merged.totals.costTokens, 1_000_000);
  assert.ok(Math.abs(merged.models[0].costUsd - 0.96) < 1e-6);
  assert.ok(Math.abs(merged.byMinute[minuteKey].gemini.costUsd - 0.96) < 1e-6);
  assert.equal(merged.byMinute[minuteKey].gemini.costTokens, 1_000_000);
  assert.ok(Math.abs(merged.devices[0].totals.costUsd - 0.96) < 1e-6);
  // Input snapshot must remain unmutated
  assert.equal(legacyPeer.local.totals.costUsd, undefined);
});

test('mergeDeviceSnapshots and sanitizePeerSnapshot expose per-device byDate and byDateModel with legacy slot fallback', () => {
  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
  const d1 = toLocalDateKey(nowMs - 3 * 86400_000);
  const d2 = toLocalDateKey(nowMs - 1 * 86400_000);
  const slotD2 = String(Math.floor((nowMs - 1 * 86400_000) / SLOT_MS));

  const modernRaw = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'gpu-workstation',
    deviceName: 'GPU-Workstation',
    updatedAt: nowMs,
    local: {
      collectedAt: nowMs,
      conversationCount: 3,
      totals: {
        inputTokens: 100_000,
        outputTokens: 100_000,
        cacheReadTokens: 800_000,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
        totalTokens: 1_000_000,
        generations: 4,
      },
      byDate: {
        [d1]: { inputTokens: 40_000, outputTokens: 40_000, cacheReadTokens: 320_000, totalTokens: 400_000, generations: 2 },
        [d2]: { inputTokens: 60_000, outputTokens: 60_000, cacheReadTokens: 480_000, totalTokens: 600_000, generations: 2 },
      },
      byDateModel: {
        [d1]: {
          'gemini-4-hydrogen-medium': { inputTokens: 40_000, outputTokens: 40_000, cacheReadTokens: 320_000, totalTokens: 400_000, generations: 2 },
        },
        [d2]: {
          'gemini-4-hydrogen-medium': { inputTokens: 60_000, outputTokens: 60_000, cacheReadTokens: 480_000, totalTokens: 600_000, generations: 2 },
        },
      },
      byModel: {
        'gemini-4-hydrogen-medium': {
          displayName: 'Gemini 4 Hydrogen (Medium)',
          inputTokens: 100_000,
          outputTokens: 100_000,
          cacheReadTokens: 800_000,
          totalTokens: 1_000_000,
          generations: 4,
        },
      },
      recentConversations: [],
    },
  };

  const legacySlotPeer = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deviceId: 'laptop-legacy',
    deviceName: 'Laptop-Legacy',
    updatedAt: nowMs,
    local: {
      collectedAt: nowMs,
      conversationCount: 1,
      totals: {
        inputTokens: 50_000,
        outputTokens: 50_000,
        cacheReadTokens: 400_000,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
        totalTokens: 500_000,
        generations: 2,
      },
      byDate: {
        [d2]: { inputTokens: 50_000, outputTokens: 50_000, cacheReadTokens: 400_000, totalTokens: 500_000, generations: 2 },
      },
      bySlotModel: {
        [slotD2]: {
          'claude-sonnet-4-6': { inputTokens: 50_000, outputTokens: 50_000, cacheReadTokens: 400_000, totalTokens: 500_000, generations: 2 },
        },
      },
      byModel: {
        'claude-sonnet-4-6': {
          displayName: 'Claude Sonnet 4.6',
          inputTokens: 50_000,
          outputTokens: 50_000,
          cacheReadTokens: 400_000,
          totalTokens: 500_000,
          generations: 2,
        },
      },
      recentConversations: [],
    },
  };

  const sanitizedModern = sanitizePeerSnapshot(modernRaw, { now: nowMs });
  assert.ok(sanitizedModern);
  assert.equal(sanitizedModern.local.byDateModel[d1]['gemini-4-hydrogen-medium'].totalTokens, 400_000);
  assert.equal(sanitizedModern.local.byDateModel[d2]['gemini-4-hydrogen-medium'].totalTokens, 600_000);

  const priceBook = new PriceBook({ enabled: false });
  const merged = mergeDeviceSnapshots([sanitizedModern, legacySlotPeer], 'gpu-workstation', nowMs, null, priceBook);

  const devModern = merged.devices.find((d) => d.deviceId === 'gpu-workstation');
  const devLegacy = merged.devices.find((d) => d.deviceId === 'laptop-legacy');
  assert.ok(devModern && devLegacy);

  assert.equal(devModern.byDate[d1].totalTokens, 400_000);
  assert.equal(devModern.byDate[d2].totalTokens, 600_000);
  assert.equal(devModern.byDateModel[d1]['gemini-4-hydrogen-medium'].totalTokens, 400_000);
  assert.ok(devModern.byDateModel[d1]['gemini-4-hydrogen-medium'].costUsd > 0);
  assert.equal(devModern.byDateModel[d1]['gemini-4-hydrogen-medium'].costTokens, 400_000);

  // Legacy peer without byDateModel gets derived daily model buckets from bySlotModel
  assert.equal(devLegacy.byDate[d2].totalTokens, 500_000);
  assert.equal(devLegacy.byDateModel[d2]['claude-sonnet-4-6'].totalTokens, 500_000);
});

test('buildQuotaForecasts detects mid-cycle quota refills (full, partial, offline), guards capacity spikes, and syncs/expires anchors', () => {
  const minOf = (ms) => String(Math.floor(ms / MINUTE_MS));
  const resetMs = Date.UTC(2026, 11, 30, 0, 0, 0);
  const resetIso = new Date(resetMs).toISOString();
  const makeQuota = (remFrac, rIso = resetIso) => ({
    connected: true,
    accountHash: 'acc-refill',
    groups: [
      {
        id: 'gemini',
        family: 'gemini',
        title: 'Gemini',
        windows: [
          {
            kind: 'weekly',
            windowId: 'gemini-weekly',
            remainingFraction: remFrac,
            resetTime: rIso,
            disabled: false,
          },
        ],
      },
    ],
  });

  const t1 = resetMs - 3 * 86400_000; // 3 days before reset
  const tRefill = t1 + 6 * 3600_000;
  const tAfter = tRefill + 30 * 60_000;

  // 1) Normal usage before refill: 60M used -> remaining 0.40 => capacity calibrated at 100M
  const merged1 = {
    byMinute: {
      [minOf(t1 - 60_000)]: { gemini: { totalTokens: 60_000_000, nonCacheTokens: 6_000_000, generations: 50 } },
    },
    legacyByDate: {},
  };
  const step1 = buildQuotaForecasts({ quota: makeQuota(0.4), merged: merged1, calibration: {}, nowMs: t1 });
  let cal = { ...step1.calibrationUpdates };
  const calKey = 'acc-refill:gemini:weekly';
  assert.equal(cal[calKey].capacityTokens, 100_000_000);
  assert.equal(cal[calKey].lastObs.remFrac, 0.4);

  // 2) Online full refill while resetTime is unchanged: remFrac jumps 0.40 -> 1.00
  const step2 = buildQuotaForecasts({ quota: makeQuota(1.0), merged: merged1, calibration: cal, nowMs: tRefill });
  cal = { ...cal, ...step2.calibrationUpdates };
  const fc2 = step2.quota.groups[0].windows[0].forecast;
  assert.equal(fc2.midCycleRefill, true);
  assert.equal(fc2.refillAtMs, tRefill);
  assert.equal(fc2.currUsedTokens, 0);
  assert.equal(fc2.fullCycleUsedTokens, 60_000_000);
  assert.equal(cal[calKey].refillAnchor.remFrac, 1);

  // 3) Post-refill usage: 10M tokens drop remFrac 1.00 -> 0.90 => capacity stays 100M, remaining 90M
  const merged3 = {
    byMinute: {
      ...merged1.byMinute,
      [minOf(tAfter - 60_000)]: { gemini: { totalTokens: 10_000_000, nonCacheTokens: 1_000_000, generations: 8 } },
    },
    legacyByDate: {},
  };
  const step3 = buildQuotaForecasts({ quota: makeQuota(0.9), merged: merged3, calibration: cal, nowMs: tAfter });
  cal = { ...cal, ...step3.calibrationUpdates };
  const fc3 = step3.quota.groups[0].windows[0].forecast;
  assert.equal(fc3.midCycleRefill, true);
  assert.equal(fc3.currUsedTokens, 10_000_000);
  assert.equal(fc3.fullCycleUsedTokens, 70_000_000);
  assert.equal(fc3.estimatedCapacityTokens, 100_000_000);
  assert.equal(fc3.estimatedRemainingTokens, 90_000_000);

  // 4) Online partial refill in the same cycle: spend 40M more (50M total -> 0.50), server adds +0.30 -> 0.80, then spend 10M -> 0.70
  const tDrop = tAfter + 2 * 3600_000;
  const mergedDrop = {
    byMinute: {
      ...merged3.byMinute,
      [minOf(tDrop - 60_000)]: { gemini: { totalTokens: 40_000_000, nonCacheTokens: 4_000_000, generations: 20 } },
    },
    legacyByDate: {},
  };
  const stepDrop = buildQuotaForecasts({ quota: makeQuota(0.5), merged: mergedDrop, calibration: cal, nowMs: tDrop });
  cal = { ...cal, ...stepDrop.calibrationUpdates };

  const tPartial = tDrop + 30 * 60_000;
  const stepPartial = buildQuotaForecasts({ quota: makeQuota(0.8), merged: mergedDrop, calibration: cal, nowMs: tPartial });
  cal = { ...cal, ...stepPartial.calibrationUpdates };
  assert.equal(cal[calKey].refillAnchor.remFrac, 0.8);
  assert.equal(cal[calKey].refillAnchor.atMs, tPartial);

  const tPartialAfter = tPartial + 20 * 60_000;
  const mergedPartial = {
    byMinute: {
      ...mergedDrop.byMinute,
      [minOf(tPartialAfter - 60_000)]: { gemini: { totalTokens: 10_000_000, nonCacheTokens: 1_000_000, generations: 5 } },
    },
    legacyByDate: {},
  };
  const stepPartialUsed = buildQuotaForecasts({
    quota: makeQuota(0.7),
    merged: mergedPartial,
    calibration: cal,
    nowMs: tPartialAfter,
  });
  const fcPartial = stepPartialUsed.quota.groups[0].windows[0].forecast;
  assert.equal(fcPartial.midCycleRefill, true);
  assert.equal(fcPartial.currUsedTokens, 10_000_000);
  assert.equal(fcPartial.estimatedCapacityTokens, 100_000_000);
  assert.equal(fcPartial.estimatedRemainingTokens, 70_000_000);

  // 5) Offline full refill fallback: no lastObs, known capacity 100M, rawCurrUsed 60M, remFrac=1.0 -> auto-anchors
  const offlineRes = buildQuotaForecasts({
    quota: makeQuota(1.0),
    merged: merged1,
    calibration: { [calKey]: { capacityTokens: 100_000_000, updatedAt: t1 - 86400_000 } },
    nowMs: tRefill,
  });
  const fcOffline = offlineRes.quota.groups[0].windows[0].forecast;
  assert.equal(fcOffline.midCycleRefill, true);
  assert.equal(fcOffline.currUsedTokens, 0);
  assert.equal(offlineRes.calibrationUpdates[calKey].refillAnchor.atMs, tRefill);

  // 6) Capacity anti-poisoning guard: uncaptured offline refill + 2% usage with 60M pre-refill tokens (rawCap 3B > 2.5x 100M)
  const guardedRes = buildQuotaForecasts({
    quota: makeQuota(0.98),
    merged: merged1,
    calibration: { [calKey]: { capacityTokens: 100_000_000, updatedAt: t1 - 86400_000 } },
    nowMs: tRefill,
  });
  const fcGuarded = guardedRes.quota.groups[0].windows[0].forecast;
  assert.equal(fcGuarded.capacitySource, 'calibrated-guarded');
  assert.equal(fcGuarded.estimatedCapacityTokens, 100_000_000);
  // Must not overwrite historical 100M capacity with 3B spike
  assert.equal(guardedRes.calibrationUpdates[calKey].capacityTokens, 100_000_000);

  // 7) Cross-device sanitizer & mergeCalibrationMaps preserve anchor, and next resetTime expires it cleanly
  const peerSnap = sanitizePeerSnapshot(
    {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: 'gpu-workstation',
      deviceName: 'GPU-Workstation',
      updatedAt: tPartial,
      local: {
        collectedAt: tPartial,
        conversationCount: 1,
        totals: { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, totalTokens: 20, generations: 1 },
        byDate: {},
        byModel: {},
        recentConversations: [],
      },
      quotaCalibration: cal,
    },
    { now: tPartial }
  );
  assert.ok(peerSnap?.quotaCalibration?.[calKey]?.refillAnchor);
  const mergedCal = mergeCalibrationMaps({}, peerSnap.quotaCalibration);
  assert.equal(mergedCal[calKey].refillAnchor.atMs, tPartial);
  assert.equal(mergedCal[calKey].refillAnchor.remFrac, 0.8);

  const nextResetMs = resetMs + WINDOW_7D_MS;
  const nextCycleStep = buildQuotaForecasts({
    quota: makeQuota(0.95, new Date(nextResetMs).toISOString()),
    merged: { byMinute: {}, legacyByDate: {} },
    calibration: mergedCal,
    nowMs: resetMs + 3600_000,
  });
  const fcNext = nextCycleStep.quota.groups[0].windows[0].forecast;
  assert.equal(fcNext.midCycleRefill, false);
  assert.equal(nextCycleStep.calibrationUpdates[calKey].refillAnchor, undefined);
});
