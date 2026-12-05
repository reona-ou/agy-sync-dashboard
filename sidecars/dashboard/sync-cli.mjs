#!/usr/bin/env node
/**
 * Headless scan + sync CLI.
 *
 * Used by `manage.mjs sync`, by the IDE worker, and on machines that only need to
 * publish a device snapshot — e.g. a remote workstation reached over SSH, where the
 * dashboard UI never runs but its Antigravity usage must show up in the merged view.
 *
 * Every flag is optional: with no flags it performs one scan-and-sync pass using the
 * settings already stored in `config.json`.
 */
import { SyncManager, VALID_SYNC_MODES } from './sync.mjs';

const HELP = `Usage: node sidecars/dashboard/sync-cli.mjs [options]

  --sync-mode <mode>        folder | webdav | both | local-only
  --sync-dir <path>         shared folder (Syncthing / cloud drive) to publish into
  --webdav-url <url>        WebDAV base URL, e.g. http://host/webdav
  --webdav-path <path>      Remote folder (default /agy-sync-dashboard)
  --webdav-user <name>      WebDAV username
  --webdav-password <pass>  Deprecated: prefer AG_SYNC_WEBDAV_PASSWORD env
  --device-name <name>      Display name for this machine
  --interval <seconds>      Background sync interval (3 - 86400)
  --data-dir <path>         Override config/device storage (default: plugin data dir)
  --test                    Only test the configured transport, do not publish
  --help                    Show this help

Writes/updates config.json when any setting flag is given, then runs one sync pass.
Prints a JSON summary and exits non-zero when the sync itself failed.
`;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = {};
  const webdav = {};
  const take = (flag, i) => {
    const value = argv[i];
    if (value === undefined || value.startsWith('--')) fail(`Missing value for ${flag}`);
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--sync-mode':
        out.syncMode = take(arg, ++i);
        break;
      case '--sync-dir':
        out.syncDir = take(arg, ++i);
        break;
      case '--webdav-url':
        webdav.url = take(arg, ++i);
        break;
      case '--webdav-path':
        webdav.remotePath = take(arg, ++i);
        break;
      case '--webdav-user':
        webdav.username = take(arg, ++i);
        break;
      case '--webdav-password':
        process.stderr.write('Warning: --webdav-password is visible in shell history; prefer AG_SYNC_WEBDAV_PASSWORD.\n');
        webdav.password = take(arg, ++i);
        break;
      case '--device-name':
        out.deviceName = take(arg, ++i);
        break;
      case '--interval': {
        const seconds = Number(take(arg, ++i));
        if (!Number.isFinite(seconds) || seconds <= 0) fail('--interval expects a positive number of seconds');
        out.syncIntervalMs = Math.round(seconds * 1000);
        break;
      }
      case '--data-dir':
        out.dataDir = take(arg, ++i);
        break;
      case '--test':
        out.test = true;
        break;
      case '--help':
      case '-h':
        out.help = true;
        break;
      default:
        if (arg.startsWith('--')) fail(`Unknown option: ${arg}`);
    }
  }

  if (out.syncMode && !VALID_SYNC_MODES.includes(out.syncMode)) {
    fail(`--sync-mode must be one of: ${VALID_SYNC_MODES.join(', ')}`);
  }
  // Environment keeps the password out of shell history and process listings.
  if (process.env.AG_SYNC_WEBDAV_PASSWORD) webdav.password = process.env.AG_SYNC_WEBDAV_PASSWORD;
  if (Object.keys(webdav).length > 0) out.webdav = webdav;
  return out;
}

function summarize(action, synced) {
  const { device, merged, syncStatus, settings } = synced;
  const localDevice = merged.devices.find((d) => d.isCurrent) || null;
  return {
    action,
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    syncStatus,
    settings: {
      syncMode: settings?.syncMode,
      syncDir: settings?.syncDir || '',
      deviceName: settings?.deviceName,
      syncIntervalMs: settings?.syncIntervalMs,
      webdav: settings?.webdav
        ? {
            url: settings.webdav.url,
            remotePath: settings.webdav.remotePath,
            username: settings.webdav.username,
            hasPassword: Boolean(settings.webdav.hasPassword),
          }
        : null,
    },
    local: localDevice
      ? { totalTokens: localDevice.totals.totalTokens, todayTokens: localDevice.todayTokens }
      : null,
    mergedTotals: merged.totals,
    deviceCount: merged.deviceCount,
    devices: merged.devices.map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      totalTokens: d.totals.totalTokens,
      todayTokens: d.todayTokens,
      isCurrent: d.isCurrent,
    })),
  };
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

const { dataDir, test, help: _help, ...patch } = options;
const manager = new SyncManager(dataDir ? { dataDir } : {});

if (test) {
  const result = await manager.testConnection(patch);
  process.stdout.write(`${JSON.stringify({ action: 'test', ...result }, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
}

const configured = Object.keys(patch).length > 0;
const synced = configured
  ? (await manager.updateSettings(patch)).synced
  : await manager.syncOnce({ forceWebDav: true });

process.stdout.write(`${JSON.stringify(summarize(configured ? 'configure+sync' : 'sync', synced), null, 2)}\n`);
if (!synced.syncStatus?.ok) process.exit(1);
