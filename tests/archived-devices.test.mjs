import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SNAPSHOT_SCHEMA_VERSION, SyncManager } from '../sidecars/dashboard/sync.mjs';
import { createDashboardService, createStandaloneHttpServer } from '../sidecars/dashboard/main.mjs';

test('SyncManager archives, preserves after remote file removal, unarchives, and deletes historical devices', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-arch-'));
  const dataDir = path.join(tmpRoot, 'data');
  const syncDir = path.join(tmpRoot, 'sync');
  const devicesDir = path.join(syncDir, 'devices');
  await fs.mkdir(devicesDir, { recursive: true });

  try {
    const peerId = 'retired-peer-1';
    const peerSnapshot = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deviceId: peerId,
      deviceName: 'Retired-Laptop',
      hostname: 'Retired-Laptop',
      platform: 'linux',
      arch: 'x64',
      updatedAt: Date.now() - 10 * 86400_000,
      local: {
        collectedAt: Date.now() - 10 * 86400_000,
        conversationCount: 4,
        totals: {
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadTokens: 2500,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 4000,
          generations: 6,
          costUsd: 0.12,
          costTokens: 4000,
        },
        byDate: {},
        byModel: {
          'gemini-4-hydrogen': {
            modelId: 'gemini-4-hydrogen',
            displayName: 'Gemini 4 Hydrogen',
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 2500,
            cacheWriteTokens: 0,
            thinkingTokens: 0,
            totalTokens: 4000,
            generations: 6,
          },
        },
        recentConversations: [],
      },
    };
    const peerFile = path.join(devicesDir, `${peerId}.json`);
    await fs.writeFile(peerFile, JSON.stringify(peerSnapshot, null, 2), 'utf8');

    const fakeCollector = {
      async collect() {
        return {
          collectedAt: Date.now(),
          conversationCount: 1,
          totals: {
            inputTokens: 200,
            outputTokens: 100,
            cacheReadTokens: 700,
            cacheWriteTokens: 0,
            thinkingTokens: 0,
            totalTokens: 1000,
            generations: 2,
          },
          byDate: {},
          byModel: {},
          recentConversations: [],
        };
      },
    };

    const manager = new SyncManager({
      dataDir,
      collector: fakeCollector,
      priceBook: false,
      secretStoreKind: 'memory',
    });
    await manager.updateSettings({ syncMode: 'folder', syncDir, deviceName: 'GPU-Workstation' });

    const initial = await manager.syncOnce({ forceWebDav: false });
    assert.equal(initial.merged.deviceCount, 2);
    assert.equal(initial.merged.totals.totalTokens, 5000);

    // Cannot archive self
    await assert.rejects(() => manager.archiveDevice(initial.device.deviceId), /Cannot archive the current device/);

    // Archive retired peer
    const archRes = await manager.archiveDevice(peerId);
    assert.equal(archRes.ok, true);
    assert.equal(archRes.synced.merged.activeDeviceCount, 1);
    assert.equal(archRes.synced.merged.archivedDeviceCount, 1);
    const archivedDev = archRes.synced.merged.devices.find((d) => d.deviceId === peerId);
    assert.equal(archivedDev?.isArchived, true);
    assert.ok(archivedDev?.archivedAt > 0);
    assert.equal(archRes.synced.merged.totals.totalTokens, 5000);

    // Remove the remote file from syncDir; historical record must still be preserved!
    await fs.unlink(peerFile);
    const afterDeleteRemote = await manager.syncOnce({ forceWebDav: false });
    assert.equal(afterDeleteRemote.merged.deviceCount, 2);
    assert.equal(afterDeleteRemote.merged.archivedDeviceCount, 1);
    assert.equal(afterDeleteRemote.merged.totals.totalTokens, 5000);

    // Delete archived record permanently
    const delRes = await manager.deleteArchivedDevice(peerId);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.synced.merged.deviceCount, 1);
    assert.equal(delRes.synced.merged.archivedDeviceCount, 0);
    assert.equal(delRes.synced.merged.totals.totalTokens, 1000);

    // Re-add peer file, archive, then unarchive -> becomes active again
    await fs.writeFile(peerFile, JSON.stringify(peerSnapshot, null, 2), 'utf8');
    await manager.syncOnce({ forceWebDav: false });
    await manager.archiveDevice(peerId);
    const unarchRes = await manager.unarchiveDevice(peerId);
    assert.equal(unarchRes.synced.merged.activeDeviceCount, 2);
    assert.equal(unarchRes.synced.merged.archivedDeviceCount, 0);
    const restoredDev = unarchRes.synced.merged.devices.find((d) => d.deviceId === peerId);
    assert.equal(restoredDev?.isArchived, false);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('HTTP endpoints /api/devices/archive, unarchive, and delete-archived update dashboard', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-arch-http-'));
  const dataDir = path.join(tmpRoot, 'data');
  const syncDir = path.join(tmpRoot, 'sync');
  const devicesDir = path.join(syncDir, 'devices');
  await fs.mkdir(devicesDir, { recursive: true });
  let server = null;

  try {
    const peerId = 'retired-peer-http';
    await fs.writeFile(
      path.join(devicesDir, `${peerId}.json`),
      JSON.stringify({
        schemaVersion: SNAPSHOT_SCHEMA_VERSION,
        deviceId: peerId,
        deviceName: 'Old-Workstation',
        updatedAt: Date.now() - 5 * 86400_000,
        local: {
          collectedAt: Date.now() - 5 * 86400_000,
          conversationCount: 2,
          totals: { inputTokens: 500, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 1000, generations: 2 },
          byDate: {},
          byModel: {},
          recentConversations: [],
        },
      }),
      'utf8'
    );

    const manager = new SyncManager({
      dataDir,
      collector: {
        async collect() {
          return {
            collectedAt: Date.now(),
            conversationCount: 1,
            totals: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 50, cacheWriteTokens: 0, thinkingTokens: 0, totalTokens: 200, generations: 1 },
            byDate: {},
            byModel: {},
            recentConversations: [],
          };
        },
      },
      priceBook: false,
      secretStoreKind: 'memory',
    });
    await manager.updateSettings({ syncMode: 'folder', syncDir, deviceName: 'Current-Host' });

    const service = await createDashboardService({
      syncManager: manager,
      quotaClient: { async fetch() { return { connected: false, groups: [], fetchedAt: Date.now() }; } },
      paths: { agyDir: tmpRoot, pluginConfig: path.join(tmpRoot, 'config.json'), pluginDataDir: dataDir, conversationsDir: path.join(tmpRoot, 'c'), summariesDb: path.join(tmpRoot, 's.db') },
    });
    server = createStandaloneHttpServer(service, { controlToken: 'arch-tok' });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const base = `http://127.0.0.1:${addr.port}`;
    const postHeaders = { 'Content-Type': 'application/json', 'x-agy-sync-token': 'arch-tok' };

    // Prime dashboard so lastPeerSnapshotsById is populated
    const dash0 = await (await fetch(`${base}/api/dashboard`)).json();
    assert.equal(dash0.merged.deviceCount, 2);

    const archResp = await (
      await fetch(`${base}/api/devices/archive`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ deviceId: peerId }),
      })
    ).json();
    assert.equal(archResp.ok, true);
    assert.equal(archResp.dashboard.merged.archivedDeviceCount, 1);
    assert.equal(archResp.dashboard.merged.totals.totalTokens, 1200);

    const unarchResp = await (
      await fetch(`${base}/api/devices/unarchive`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ deviceId: peerId }),
      })
    ).json();
    assert.equal(unarchResp.ok, true);
    assert.equal(unarchResp.dashboard.merged.archivedDeviceCount, 0);

    await fetch(`${base}/api/devices/archive`, {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ deviceId: peerId }),
    });
    await fs.unlink(path.join(devicesDir, `${peerId}.json`));

    const delResp = await (
      await fetch(`${base}/api/devices/delete-archived`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ deviceId: peerId }),
      })
    ).json();
    assert.equal(delResp.ok, true);
    assert.equal(delResp.dashboard.merged.deviceCount, 1);
    assert.equal(delResp.dashboard.merged.totals.totalTokens, 200);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
