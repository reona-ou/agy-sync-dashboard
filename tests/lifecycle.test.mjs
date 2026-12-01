import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copyRuntimeTree, main as manageMain } from '../manage.mjs';

function runManage(...argv) {
  let stdoutText = '';
  let stderrText = '';
  const io = {
    stdout: {
      write(chunk) {
        stdoutText += String(chunk);
      },
    },
    stderr: {
      write(chunk) {
        stderrText += String(chunk);
      },
    },
  };
  const rc = manageMain(argv, io);
  return {
    rc,
    out: stdoutText ? JSON.parse(stdoutText) : null,
    stderr: stderrText,
  };
}

test('manage.mjs install/enable/disable/uninstall preserves host config and sync data', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-lifecycle-test-'));
  try {
    const home = path.join(tmp, 'home');
    const syncDir = path.join(tmp, 'Sync', 'agy-sync-dashboard');
    await fs.mkdir(path.join(syncDir, 'devices'), { recursive: true });
    const peerFile = path.join(syncDir, 'devices', 'peer-123456.json');
    await fs.writeFile(peerFile, '{"schemaVersion":1,"deviceId":"peer-123456"}', 'utf8');

    const hostCfgPath = path.join(home, '.gemini', 'config', 'config.json');
    await fs.mkdir(path.dirname(hostCfgPath), { recursive: true });
    await fs.writeFile(
      hostCfgPath,
      JSON.stringify({
        themeMode: 'dark',
        plugins: { 'other-plugin': { enabled: true } },
      }),
      'utf8',
    );

    const { rc, out: res } = runManage(
      '--home',
      home,
      'install',
      '--sync-dir',
      syncDir,
      '--device-name',
      'TestWinBox',
      '--language',
      'en',
    );
    assert.equal(rc, 0);
    assert.equal(res.ok, true);
    assert.equal(res.status.installed, true);
    assert.equal(res.status.enabled, true);
    assert.equal(res.status.deviceName, 'TestWinBox');
    assert.equal(res.status.language, 'en');
    assert.deepEqual(res.status.peerSnapshots, ['peer-123456.json']);
    assert.equal(res.status.nodeVersion, process.version);

    const pluginDir = path.join(home, '.gemini', 'config', 'plugins', 'agy-sync-dashboard');
    const pluginStat = await fs.stat(path.join(pluginDir, 'plugin.json'));
    const mainStat = await fs.stat(path.join(pluginDir, 'sidecars', 'dashboard', 'main.mjs'));
    const hookStat = await fs.stat(path.join(pluginDir, 'hooks', 'on-stop.mjs'));
    assert.ok(pluginStat.isFile());
    assert.ok(mainStat.isFile());
    assert.ok(hookStat.isFile());

    // Unrelated host config keys preserved
    const cfg = JSON.parse(await fs.readFile(hostCfgPath, 'utf8'));
    assert.equal(cfg.themeMode, 'dark');
    assert.deepEqual(cfg.plugins['other-plugin'], { enabled: true });
    assert.deepEqual(cfg.plugins['agy-sync-dashboard'], { enabled: true });

    // Disable -> files intact, flag false
    const dis = runManage('--home', home, 'disable');
    assert.equal(dis.rc, 0);
    assert.equal(dis.out.status.enabled, false);
    assert.ok((await fs.stat(path.join(pluginDir, 'plugin.json'))).isFile());

    // Enable -> flag true again
    const en = runManage('--home', home, 'enable');
    assert.equal(en.rc, 0);
    assert.equal(en.out.status.enabled, true);

    // Uninstall preserves local data & shared syncDir
    const un = runManage('--home', home, 'uninstall');
    assert.equal(un.rc, 0);
    assert.equal(un.out.pluginDirRemoved, true);
    assert.equal(un.out.dataPreserved, true);
    const dataDir = path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'agy-sync-dashboard', 'dashboard', 'data');
    assert.ok((await fs.stat(path.join(dataDir, 'config.json'))).isFile());
    assert.ok((await fs.stat(peerFile)).isFile());

    const cfgAfter = JSON.parse(await fs.readFile(hostCfgPath, 'utf8'));
    assert.equal('agy-sync-dashboard' in cfgAfter.plugins, false);
    assert.deepEqual(cfgAfter.plugins['other-plugin'], { enabled: true });

    // Purge data still never removes shared syncDir peer files
    const unPurge = runManage('--home', home, 'uninstall', '--purge-data');
    assert.equal(unPurge.rc, 0);
    await assert.rejects(fs.access(dataDir));
    assert.ok((await fs.stat(peerFile)).isFile());
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('manage.mjs supports trilingual ja install and reports Node runtime status', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-lifecycle-ja-'));
  try {
    const home = path.join(tmp, 'home');
    const { rc, out: res } = runManage('--home', home, 'install', '--language', 'ja');
    assert.equal(rc, 0);
    assert.equal(res.ok, true);
    assert.equal(res.status.language, 'ja');
    assert.equal(res.status.nodeVersion, process.version);
    assert.ok(res.status.nodeExecutable);
    assert.equal('condaEnvName' in res.status, false);

    const statusRes = runManage('--home', home, 'status');
    assert.equal(statusRes.rc, 0);
    assert.equal(statusRes.out.installed, true);
    assert.equal(statusRes.out.language, 'ja');

    const badRes = runManage('--home', home, 'unknown-cmd');
    assert.equal(badRes.rc, 2);
    assert.ok(badRes.stderr.includes('Unknown command'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('copyRuntimeTree updates active directories in-place and prunes stale files', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-copy-tree-'));
  try {
    const src = path.join(tmp, 'src');
    const dst = path.join(tmp, 'dst');
    await fs.mkdir(path.join(src, 'sidecars', 'dashboard'), { recursive: true });
    await fs.writeFile(path.join(src, 'plugin.json'), '{"version":"1.9.1"}\n', 'utf8');
    await fs.writeFile(path.join(src, 'sidecars', 'dashboard', 'main.mjs'), '// new\n', 'utf8');

    await fs.mkdir(path.join(dst, 'sidecars', 'dashboard'), { recursive: true });
    await fs.writeFile(path.join(dst, 'sidecars', 'dashboard', 'main.mjs'), '// old\n', 'utf8');
    await fs.writeFile(path.join(dst, 'sidecars', 'dashboard', 'stale.mjs'), '// stale\n', 'utf8');

    const beforeStat = await fs.stat(path.join(dst, 'sidecars'));
    copyRuntimeTree(src, dst);
    const afterStat = await fs.stat(path.join(dst, 'sidecars'));

    assert.equal(beforeStat.ino, afterStat.ino);
    assert.equal(await fs.readFile(path.join(dst, 'sidecars', 'dashboard', 'main.mjs'), 'utf8'), '// new\n');
    await assert.rejects(fs.access(path.join(dst, 'sidecars', 'dashboard', 'stale.mjs')));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
