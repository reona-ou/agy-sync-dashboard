#!/usr/bin/env node
/**
 * Lifecycle manager for Antigravity Sync Dashboard (agy-sync-dashboard).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { detectSyncCandidates, readJsonSafe, resolvePaths } from './compat/platform.mjs';

export const PLUGIN_ID = 'agy-sync-dashboard';
export const SUPPORTED_LANGUAGES = ['zh-CN', 'en', 'ja'];
export const VALID_SYNC_MODES = ['folder', 'webdav', 'both', 'local-only'];
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

export const RUNTIME_ITEMS = [
  'plugin.json',
  'hooks.json',
  'package.json',
  'assets',
  'compat',
  'hooks',
  'sidecars',
];

export const OBSOLETE_RUNTIME_ITEMS = [
  'mcp_config.json',
  'mcp',
];

const IGNORED_NAMES = new Set(['__pycache__', '.DS_Store', 'Thumbs.db', '.git', '.scratch']);

export function resolveHome(homeOverride = null) {
  if (homeOverride) return path.resolve(expandUser(homeOverride));
  const envHome = process.env.AGY_SYNC_HOME;
  if (envHome) return path.resolve(expandUser(envHome));
  return path.resolve(os.homedir());
}

function expandUser(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

export function resolveLifecyclePaths(homeOverride = null) {
  const home = resolveHome(homeOverride);
  const env = homeOverride ? {} : process.env;
  const resolved = resolvePaths({ home, env });
  const configRoot = path.join(home, '.gemini', 'config');
  return {
    home,
    configJson: resolved.pluginConfig,
    pluginDir: path.join(configRoot, 'plugins', PLUGIN_ID),
    dataDir: resolved.pluginDataDir,
    conversationsDir: resolved.conversationsDir,
  };
}

export function isModernNodeVersion(verStr) {
  const match = String(verStr || '').trim().match(/^v?(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 22 || (major === 22 && minor >= 5);
}

function probeNodeBinary(binPath) {
  if (!binPath || !fs.existsSync(binPath)) return false;
  try {
    const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
    const out = execFileSync(binPath, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      shell: isCmd,
    });
    return isModernNodeVersion(out);
  } catch {
    return false;
  }
}

export function findNodeExecutable(home = resolveHome()) {
  const candidates = [];

  if (isModernNodeVersion(process.version) && process.execPath) {
    candidates.push(process.execPath);
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(appData, 'Antigravity', 'bin', 'agy-node.cmd'),
      path.join(localAppData, 'Programs', 'antigravity', 'resources', 'app', 'extensions', 'antigravity', 'bin', 'node.exe'),
      path.join(localAppData, 'Programs', 'antigravity', 'resources', 'app', 'node.exe'),
      path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'node.exe'),
    );
    try {
      const out = execFileSync('where.exe', ['node'], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      });
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) candidates.push(trimmed);
      }
    } catch {
      // ignore missing node on PATH
    }
  } else {
    if (process.platform === 'darwin') {
      candidates.push(
        path.join(home, 'Library', 'Application Support', 'Antigravity', 'bin', 'agy-node'),
        path.join(home, '.antigravity', 'bin', 'agy-node'),
        '/Applications/Antigravity.app/Contents/Resources/app/node',
      );
    } else {
      const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
      candidates.push(
        path.join(configHome, 'Antigravity', 'bin', 'agy-node'),
        path.join(home, '.antigravity', 'bin', 'agy-node'),
        '/opt/Antigravity/resources/app/node',
        '/opt/antigravity/resources/app/node',
        '/usr/share/antigravity/resources/app/node',
      );
    }
    candidates.push('/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node');
    try {
      const out = execFileSync('which', ['-a', 'node'], { encoding: 'utf8', timeout: 2500 });
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) candidates.push(trimmed);
      }
    } catch {
      // ignore missing node on PATH
    }
  }

  const seen = new Set();
  for (const cand of candidates) {
    if (!cand || seen.has(cand)) continue;
    seen.add(cand);
    if (probeNodeBinary(cand)) return cand;
  }
  return null;
}

export function readJsonObject(filePath, defaultVal = {}) {
  const data = readJsonSafe(filePath, null);
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data;
  }
  return { ...defaultVal };
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function shouldCopyPath(srcPath) {
  const name = path.basename(srcPath);
  if (IGNORED_NAMES.has(name) || name.endsWith('.pyc')) {
    return false;
  }
  return true;
}

function syncDirectoryTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const srcEntries = fs.readdirSync(srcDir, { withFileTypes: true }).filter((entry) => shouldCopyPath(entry.name));
  const srcNames = new Set(srcEntries.map((entry) => entry.name));

  let dstEntries = [];
  try {
    dstEntries = fs.readdirSync(dstDir, { withFileTypes: true });
  } catch {
    dstEntries = [];
  }
  for (const dstEntry of dstEntries) {
    if (!srcNames.has(dstEntry.name)) {
      try {
        fs.rmSync(path.join(dstDir, dstEntry.name), { recursive: true, force: true });
      } catch {
        // Ignore locked entries when updating an active sidecar directory.
      }
    }
  }

  for (const entry of srcEntries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      syncDirectoryTree(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export function copyRuntimeTree(srcRoot, dstRoot) {
  fs.mkdirSync(dstRoot, { recursive: true });
  for (const obsoleteName of OBSOLETE_RUNTIME_ITEMS) {
    const obsolete = path.join(dstRoot, obsoleteName);
    if (fs.existsSync(obsolete)) {
      try {
        fs.rmSync(obsolete, { recursive: true, force: true });
      } catch {
        // Ignore locked obsolete entries.
      }
    }
  }

  for (const itemName of RUNTIME_ITEMS) {
    const src = path.join(srcRoot, itemName);
    const dst = path.join(dstRoot, itemName);
    if (!fs.existsSync(src)) continue;
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      syncDirectoryTree(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

export function setPluginEnabled(configJsonPath, enabled) {
  const cfg = readJsonObject(configJsonPath, {});
  const plugins = cfg.plugins && typeof cfg.plugins === 'object' && !Array.isArray(cfg.plugins)
    ? cfg.plugins
    : {};

  if (enabled === null || enabled === undefined) {
    delete plugins[PLUGIN_ID];
  } else {
    const entry = plugins[PLUGIN_ID] && typeof plugins[PLUGIN_ID] === 'object' && !Array.isArray(plugins[PLUGIN_ID])
      ? plugins[PLUGIN_ID]
      : {};
    entry.enabled = Boolean(enabled);
    plugins[PLUGIN_ID] = entry;
  }

  cfg.plugins = plugins;
  writeJsonAtomic(configJsonPath, cfg);
}

function sanitizeSlug(raw) {
  return String(raw || 'device')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'device';
}

export function ensureLocalSettings(paths, options = {}) {
  const {
    syncDir = undefined,
    syncMode = undefined,
    webdavUrl = undefined,
    webdavPath = undefined,
    webdavUser = undefined,
    deviceName = undefined,
    language = undefined,
  } = options;

  const dataDir = paths.dataDir;
  fs.mkdirSync(dataDir, { recursive: true });

  const deviceFile = path.join(dataDir, 'device.json');
  const configFile = path.join(dataDir, 'config.json');

  let device = readJsonObject(deviceFile, {});
  if (!device.deviceId) {
    const host = os.hostname() || 'host';
    const slug = sanitizeSlug(host);
    device = {
      deviceId: `${slug}-${crypto.randomBytes(3).toString('hex')}`,
      deviceName: deviceName || host,
      hostname: host,
      platform: process.platform,
      arch: process.arch,
    };
    writeJsonAtomic(deviceFile, device);
  } else if (deviceName) {
    device.deviceName = deviceName.trim();
    writeJsonAtomic(deviceFile, device);
  }

  const cfg = readJsonObject(configFile, {});
  let changed = false;

  if (syncDir !== undefined) {
    cfg.syncDir = syncDir.trim() ? expandUser(syncDir.trim()) : '';
    changed = true;
  } else if (!('syncDir' in cfg)) {
    cfg.syncDir = '';
    changed = true;
  }

  let dav = cfg.webdav && typeof cfg.webdav === 'object' && !Array.isArray(cfg.webdav)
    ? cfg.webdav
    : null;
  if (!dav) {
    dav = { url: '', remotePath: '/agy-sync-dashboard', username: '', password: '' };
    changed = true;
  }
  if (webdavUrl !== undefined) {
    dav.url = webdavUrl.trim().replace(/\/+$/, '');
    changed = true;
  }
  if (webdavPath !== undefined) {
    const stripped = webdavPath.trim().replace(/^\/+|\/+$/g, '');
    dav.remotePath = stripped ? `/${stripped}` : '/agy-sync-dashboard';
    changed = true;
  }
  if (webdavUser !== undefined) {
    dav.username = webdavUser.trim();
    changed = true;
  }
  cfg.webdav = dav;

  if (VALID_SYNC_MODES.includes(syncMode)) {
    cfg.syncMode = syncMode;
    changed = true;
  } else if (!cfg.syncMode) {
    if (dav.url && cfg.syncDir) cfg.syncMode = 'both';
    else if (dav.url) cfg.syncMode = 'webdav';
    else if (cfg.syncDir) cfg.syncMode = 'folder';
    else cfg.syncMode = 'local-only';
    changed = true;
  }

  if (deviceName) {
    cfg.deviceName = deviceName.trim();
    changed = true;
  } else if (!cfg.deviceName) {
    cfg.deviceName = device.deviceName || os.hostname();
    changed = true;
  }

  if (SUPPORTED_LANGUAGES.includes(language)) {
    cfg.language = language;
    changed = true;
  } else if (!cfg.language) {
    cfg.language = 'zh-CN';
    changed = true;
  }

  if (!cfg.syncIntervalMs) {
    cfg.syncIntervalMs = 30000;
    changed = true;
  }

  if (changed || !fs.existsSync(configFile)) {
    writeJsonAtomic(configFile, cfg);
  }

  return { device, config: cfg };
}

export function buildStatus(paths) {
  const pluginDir = paths.pluginDir;
  const installed = fs.existsSync(path.join(pluginDir, 'plugin.json'))
    && fs.existsSync(path.join(pluginDir, 'sidecars', 'dashboard', 'main.mjs'));

  const hostCfg = readJsonObject(paths.configJson, {});
  const pluginEntry = hostCfg.plugins && typeof hostCfg.plugins === 'object'
    ? hostCfg.plugins[PLUGIN_ID]
    : null;
  const enabled = pluginEntry && typeof pluginEntry === 'object' ? Boolean(pluginEntry.enabled) : false;

  const localCfg = readJsonObject(path.join(paths.dataDir, 'config.json'), {});
  const device = readJsonObject(path.join(paths.dataDir, 'device.json'), {});
  const syncDir = localCfg.syncDir || '';
  const dav = localCfg.webdav && typeof localCfg.webdav === 'object' ? localCfg.webdav : {};

  let peerFiles = [];
  if (syncDir) {
    const devicesDir = path.join(syncDir, 'devices');
    try {
      if (fs.existsSync(devicesDir) && fs.statSync(devicesDir).isDirectory()) {
        peerFiles = fs.readdirSync(devicesDir, { withFileTypes: true })
          .filter((entry) => entry.isFile()
            && entry.name.endsWith('.json')
            && !entry.name.startsWith('.')
            && !entry.name.toLowerCase().includes('sync-conflict'))
          .map((entry) => entry.name)
          .sort();
      }
    } catch {
      peerFiles = [];
    }
  }

  const pluginMeta = installed
    ? readJsonObject(path.join(pluginDir, 'plugin.json'), {})
    : readJsonObject(path.join(REPO_ROOT, 'plugin.json'), {});

  return {
    plugin: PLUGIN_ID,
    version: pluginMeta.version || '1.11.1',
    installed,
    enabled,
    pluginDir,
    hostConfig: paths.configJson,
    dataDir: paths.dataDir,
    syncMode: localCfg.syncMode || (syncDir ? 'folder' : 'local-only'),
    syncDir,
    webdav: {
      url: dav.url || '',
      remotePath: dav.remotePath || '/agy-sync-dashboard',
      username: dav.username || '',
      hasPassword: Boolean(dav.password || dav.passwordRef),
    },
    deviceId: device.deviceId || '',
    deviceName: localCfg.deviceName || device.deviceName || '',
    language: localCfg.language || 'zh-CN',
    peerSnapshots: peerFiles,
    detectedSyncCandidates: detectSyncCandidates({ home: paths.home, env: process.env }),
    nodeExecutable: findNodeExecutable(paths.home),
    nodeVersion: process.version,
    conversationsDbExists: fs.existsSync(paths.conversationsDir),
  };
}

function removeDirBestEffort(targetDir) {
  const leftover = [];
  if (!fs.existsSync(targetDir)) return leftover;

  function removeNode(currentPath) {
    let stat;
    try {
      stat = fs.lstatSync(currentPath);
    } catch {
      return;
    }
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      for (const name of fs.readdirSync(currentPath)) {
        removeNode(path.join(currentPath, name));
      }
      try {
        fs.rmdirSync(currentPath);
      } catch {
        leftover.push(currentPath);
      }
    } else {
      try {
        fs.unlinkSync(currentPath);
      } catch {
        leftover.push(currentPath);
      }
    }
  }

  removeNode(targetDir);
  return leftover;
}

function spawnNodeScript(nodeExe, scriptPath, args, env) {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(nodeExe);
  const childEnv = { ...env };
  if (/antigravity(\.exe)?$/i.test(path.basename(nodeExe))) {
    childEnv.ELECTRON_RUN_AS_NODE = '1';
  }
  const res = spawnSync(nodeExe, [scriptPath, ...args], {
    stdio: 'inherit',
    env: childEnv,
    shell: isCmd,
  });
  return typeof res.status === 'number' ? res.status : 1;
}

function printJson(io, payload) {
  io.stdout.write(JSON.stringify(payload, null, 2) + '\n');
}

function cmdInstall(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  copyRuntimeTree(REPO_ROOT, paths.pluginDir);
  setPluginEnabled(paths.configJson, true);
  ensureLocalSettings(paths, {
    syncDir: args.syncDir,
    syncMode: args.syncMode,
    webdavUrl: args.webdavUrl,
    webdavPath: args.webdavPath,
    webdavUser: args.webdavUser,
    deviceName: args.deviceName,
    language: args.language,
  });
  printJson(io, { action: 'install', ok: true, status: buildStatus(paths) });
  return 0;
}

function cmdEnable(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  if (!fs.existsSync(path.join(paths.pluginDir, 'plugin.json'))) {
    printJson(io, { action: 'enable', ok: false, error: 'Plugin not installed yet' });
    return 1;
  }
  setPluginEnabled(paths.configJson, true);
  printJson(io, { action: 'enable', ok: true, status: buildStatus(paths) });
  return 0;
}

function cmdDisable(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  setPluginEnabled(paths.configJson, false);
  printJson(io, { action: 'disable', ok: true, status: buildStatus(paths) });
  return 0;
}

function cmdStatus(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  printJson(io, buildStatus(paths));
  return 0;
}

function cmdSync(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  const nodeExe = findNodeExecutable(paths.home);
  if (!nodeExe) {
    printJson(io, {
      action: 'sync',
      ok: false,
      error: 'Node.js 22.5+ (or Antigravity bundled node) not found',
    });
    return 1;
  }
  let script = path.join(paths.pluginDir, 'sidecars', 'dashboard', 'sync-cli.mjs');
  if (!fs.existsSync(script)) {
    script = path.join(REPO_ROOT, 'sidecars', 'dashboard', 'sync-cli.mjs');
  }
  const cmdArgs = [];
  if (args.syncDir) cmdArgs.push('--sync-dir', args.syncDir);
  if (args.deviceName) cmdArgs.push('--device-name', args.deviceName);

  const env = { ...process.env };
  if (args.home) env.AG_SYNC_DATA_DIR = paths.dataDir;
  return spawnNodeScript(nodeExe, script, cmdArgs, env);
}

function cmdPreview(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  const nodeExe = findNodeExecutable(paths.home);
  if (!nodeExe) {
    io.stderr.write('Node.js 22.5+ (or Antigravity bundled node) not found.\n');
    return 1;
  }
  let script = path.join(paths.pluginDir, 'sidecars', 'dashboard', 'main.mjs');
  if (!fs.existsSync(script)) {
    script = path.join(REPO_ROOT, 'sidecars', 'dashboard', 'main.mjs');
  }
  const env = { ...process.env, AGY_SYNC_PORT: String(args.port) };
  delete env.ANTIGRAVITY_SIDECAR_WEB_PORT;
  if (args.home) env.AG_SYNC_DATA_DIR = paths.dataDir;

  io.stdout.write(`Dashboard: http://127.0.0.1:${args.port}/\n`);
  io.stdout.write(`Settings : http://127.0.0.1:${args.port}/settings\n`);
  return spawnNodeScript(nodeExe, script, [], env);
}

function cmdUninstall(args, io) {
  const paths = resolveLifecyclePaths(args.home);
  setPluginEnabled(paths.configJson, null);

  const leftover = removeDirBestEffort(paths.pluginDir);
  if (args.purgeData && fs.existsSync(paths.dataDir)) {
    fs.rmSync(paths.dataDir, { recursive: true, force: true });
  }

  printJson(io, {
    action: 'uninstall',
    ok: leftover.length === 0,
    pluginDirRemoved: !fs.existsSync(paths.pluginDir),
    leftoverLockedPaths: leftover,
    dataPreserved: !args.purgeData,
    note: leftover.length > 0
      ? 'If Antigravity is running, restart Antigravity once to release any remaining sidecar folder handle.'
      : 'Uninstalled cleanly. Synced folder files were kept untouched.',
  });
  return 0;
}

const HELP_TEXT = `Usage: node manage.mjs [--home <dir>] <command> [options]

Commands:
  install     Install plugin into ~/.gemini/config/plugins and enable it
  enable      Enable installed plugin
  disable     Disable plugin without removing files
  status      Show plugin and sync configuration status
  sync        Run a one-shot local scan and sync pass
  preview     Run standalone HTTP preview server on 127.0.0.1
  uninstall   Disable and remove plugin from Antigravity

Options:
  --home <dir>          Override home directory (primarily for isolated tests)
  --sync-mode <mode>    folder | webdav | both | local-only (install)
  --sync-dir <dir>      Shared sync directory path (install, sync)
  --webdav-url <url>    WebDAV base server URL (install)
  --webdav-path <path>  WebDAV remote subdirectory (install)
  --webdav-user <user>  WebDAV username (install)
  --device-name <name>  Display name for this machine (install, sync)
  --language <lang>     zh-CN | en | ja (install)
  --port <port>         Loopback preview port, default 17920 (preview)
  --purge-data          Delete local device/config state on uninstall
  -h, --help            Show help
`;

export function parseCliArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      home: { type: 'string' },
      'sync-mode': { type: 'string' },
      'sync-dir': { type: 'string' },
      'webdav-url': { type: 'string' },
      'webdav-path': { type: 'string' },
      'webdav-user': { type: 'string' },
      'device-name': { type: 'string' },
      language: { type: 'string' },
      port: { type: 'string', default: '17920' },
      'purge-data': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    return { help: true };
  }

  const command = positionals[0];
  if (!command) {
    throw new Error('Missing subcommand');
  }

  if (values['sync-mode'] !== undefined && !VALID_SYNC_MODES.includes(values['sync-mode'])) {
    throw new Error(`Invalid --sync-mode: ${values['sync-mode']}`);
  }
  if (values.language !== undefined && !SUPPORTED_LANGUAGES.includes(values.language)) {
    throw new Error(`Invalid --language: ${values.language}`);
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port: ${values.port}`);
  }

  return {
    help: false,
    command,
    home: values.home,
    syncMode: values['sync-mode'],
    syncDir: values['sync-dir'],
    webdavUrl: values['webdav-url'],
    webdavPath: values['webdav-path'],
    webdavUser: values['webdav-user'],
    deviceName: values['device-name'],
    language: values.language,
    port,
    purgeData: Boolean(values['purge-data']),
  };
}

export function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    io.stderr.write(`${err.message}\n${HELP_TEXT}`);
    return 2;
  }

  if (args.help) {
    io.stdout.write(HELP_TEXT);
    return 0;
  }

  switch (args.command) {
    case 'install':
      return cmdInstall(args, io);
    case 'enable':
      return cmdEnable(args, io);
    case 'disable':
      return cmdDisable(args, io);
    case 'status':
      return cmdStatus(args, io);
    case 'sync':
      return cmdSync(args, io);
    case 'preview':
      return cmdPreview(args, io);
    case 'uninstall':
      return cmdUninstall(args, io);
    default:
      io.stderr.write(`Unknown command: ${args.command}\n${HELP_TEXT}`);
      return 2;
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exitCode = main(process.argv.slice(2));
}
