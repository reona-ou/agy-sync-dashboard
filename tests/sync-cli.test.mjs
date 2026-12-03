import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const CLI = path.resolve('sidecars/dashboard/sync-cli.mjs');

async function runCli(args) {
  const { stdout } = await exec(process.execPath, ['--no-warnings', CLI, ...args], {
    env: { ...process.env, AG_SYNC_DATA_DIR: '' },
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(stdout.slice(stdout.indexOf('{')));
}

test('sync-cli configures a headless device, publishes a snapshot, and reports failures', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-cli-'));
  const dataDir = path.join(tmpRoot, 'data');
  const syncDir = path.join(tmpRoot, 'sync');
  try {
    const configured = await runCli([
      '--data-dir', dataDir,
      '--sync-mode', 'folder',
      '--sync-dir', syncDir,
      '--device-name', 'GPUWorkstation-wang',
      '--interval', '600',
    ]);

    assert.equal(configured.action, 'configure+sync');
    assert.equal(configured.deviceName, 'GPUWorkstation-wang');
    assert.equal(configured.settings.syncMode, 'folder');
    assert.equal(configured.settings.syncIntervalMs, 600_000);
    assert.equal(configured.syncStatus.ok, true);
    assert.ok(configured.deviceId);

    const snapshot = JSON.parse(
      await fs.readFile(path.join(syncDir, 'devices', `${configured.deviceId}.json`), 'utf8')
    );
    assert.equal(snapshot.deviceId, configured.deviceId);

    // No flags: reuse stored config and just publish again
    const repeated = await runCli(['--data-dir', dataDir]);
    assert.equal(repeated.action, 'sync');
    assert.equal(repeated.deviceId, configured.deviceId);
    assert.equal(repeated.syncStatus.ok, true);

    // --test only probes the transport
    const probed = await runCli(['--data-dir', dataDir, '--test']);
    assert.equal(probed.action, 'test');
    assert.equal(probed.folder.ok, true);

    // Unknown mode is rejected before any files are touched
    await assert.rejects(
      () => exec(process.execPath, ['--no-warnings', CLI, '--sync-mode', 'carrier-pigeon'], { maxBuffer: 1024 * 1024 }),
      (err) => err.code === 2 && /--sync-mode must be one of/.test(String(err.stderr))
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
