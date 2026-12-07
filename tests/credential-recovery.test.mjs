import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SecretStore, buildWebDavSecretRef } from '../sidecars/dashboard/secrets.mjs';
import { SyncManager } from '../sidecars/dashboard/sync.mjs';

process.env.AG_SYNC_SECRET_STORE = 'file';

const WEBDAV = {
  url: 'http://198.51.100.10/webdav',
  remotePath: '/agy-sync-dashboard',
  username: 'user',
};

function fakeCollector() {
  const now = Date.now();
  return {
    async collect() {
      return {
        collectedAt: now,
        conversationCount: 0,
        totals: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          generations: 0,
          cacheHitRate: 0,
        },
        latestGeneration: null,
        byDate: {},
        byModel: {},
        bySlot: {},
        byMinute: {},
        recentConversations: [],
      };
    },
  };
}

async function seedDataDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-cred-'));
  const ref = buildWebDavSecretRef(WEBDAV);
  await fs.writeFile(
    path.join(dir, 'config.json'),
    JSON.stringify({
      syncMode: 'webdav',
      syncDir: '',
      webdav: {
        ...WEBDAV,
        password: '',
        passwordRef: ref,
        passwordStore: 'secret-service',
        encryption: 'auto',
      },
      deviceName: 'LabNode',
      language: 'zh-CN',
      syncIntervalMs: 30_000,
      checkUpdatesOnStartup: true,
      updatedAt: Date.now(),
    }),
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'device.json'),
    JSON.stringify({ deviceId: 'labnode-1', deviceName: 'LabNode', platform: process.platform, arch: process.arch }),
    'utf8'
  );
  const paths = { pluginDataDir: dir, conversationsDir: path.join(dir, 'c'), summariesDb: path.join(dir, 's.db') };
  const readConfig = async () => JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
  return { dir, ref, paths, readConfig };
}

function stubStore(handler) {
  return {
    kind: 'secret-service',
    describe() {
      return { kind: 'secret-service', secure: true, label: 'Secret Service' };
    },
    async getDetailed(ref) {
      return handler(ref);
    },
    async get(ref) {
      const result = await handler(ref);
      return result.status === 'ok' ? result.value : null;
    },
    async set() {
      return { ok: true, store: 'secret-service' };
    },
    async delete() {},
  };
}

test('secret store reports missing vs ok instead of collapsing both into null', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-secret-kind-'));
  try {
    const store = new SecretStore({ dir, kind: 'file' });
    assert.equal((await store.getDetailed('webdav:absent')).status, 'missing');
    const saved = await store.set('webdav:known', 'p@ssw0rd');
    assert.equal(saved.ok, true);
    const found = await store.getDetailed('webdav:known');
    assert.equal(found.status, 'ok');
    assert.equal(found.value, 'p@ssw0rd');
    assert.equal(await store.get('webdav:known'), 'p@ssw0rd');
    assert.equal(await store.get('webdav:absent'), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a vault that cannot be read keeps the credential reference and heals on retry', async () => {
  const { dir, ref, paths, readConfig } = await seedDataDir();
  let healthy = false;
  try {
    const manager = new SyncManager({
      dataDir: dir,
      paths,
      collector: fakeCollector(),
      secretStore: stubStore(async () =>
        healthy
          ? { status: 'ok', value: 'recovered-pass' }
          : { status: 'error', value: null, error: 'Cannot autolaunch D-Bus without X11 $DISPLAY' }
      ),
    });

    const first = await manager.ensureIdentityAndConfig();
    assert.equal(first.config.webdav.password, '');
    assert.equal(first.config.webdav.passwordRef, ref, 'reference must survive a failed read');
    assert.match(manager.credentialError, /D-Bus/);
    assert.equal((await readConfig()).webdav.passwordRef, ref, 'config.json must not be rewritten empty');

    healthy = true;
    const second = await manager.ensureIdentityAndConfig();
    assert.equal(second.config.webdav.password, 'recovered-pass');
    assert.equal(second.config.webdav.passwordRef, ref);
    assert.equal(manager.credentialError, '');
    assert.equal((await readConfig()).webdav.password, '');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a reference whose vault entry is truly gone is cleared so the UI asks again', async () => {
  const { dir, paths, readConfig } = await seedDataDir();
  try {
    const manager = new SyncManager({
      dataDir: dir,
      paths,
      collector: fakeCollector(),
      secretStore: stubStore(async () => ({ status: 'missing', value: null })),
    });

    const { config } = await manager.ensureIdentityAndConfig();
    assert.equal(config.webdav.passwordRef, '');
    assert.equal(config.webdav.passwordStore, '');
    assert.equal(manager.credentialError, '');
    const disk = await readConfig();
    assert.equal(disk.webdav.passwordRef, '');
    assert.equal(disk.webdav.password, '');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('an orphaned vault entry is re-adopted when config.json lost its reference', async () => {
  const { dir, ref, paths, readConfig } = await seedDataDir();
  try {
    // Simulate the damaged state left behind by older builds.
    const cfgPath = path.join(dir, 'config.json');
    const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
    cfg.webdav.passwordRef = '';
    cfg.webdav.passwordStore = '';
    await fs.writeFile(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

    const manager = new SyncManager({
      dataDir: dir,
      paths,
      collector: fakeCollector(),
      secretStore: stubStore(async (candidate) =>
        candidate === ref ? { status: 'ok', value: 'still-stored' } : { status: 'missing', value: null }
      ),
    });

    const { config } = await manager.ensureIdentityAndConfig();
    assert.equal(config.webdav.passwordRef, ref);
    assert.equal(config.webdav.password, 'still-stored');
    assert.equal(config.webdav.passwordStore, 'secret-service');
    assert.equal((await readConfig()).webdav.passwordRef, ref, 'the recovered reference must persist');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
