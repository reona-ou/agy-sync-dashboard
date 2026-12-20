'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vscode = require('vscode');
const { createBackendClient } = require('./backend-client.cjs');
const { createRemoteMirrorManager } = require('./remote-mirror.cjs');

const DASHBOARD_VIEW_ID = 'agySyncDashboard.sidebarView';
const DASHBOARD_CONTAINER_ID = 'agy-sync-dashboard';

const REMOTE_HOST_TEXT = {
  zh: {
    message:
      'AGY Sync Dashboard 正在远程扩展宿主中运行，无法读取本机 Antigravity 数据库与配额服务。请在本地安装该扩展，并将 remote.extensionKind 设为 ui 后重载窗口。',
    action: '打开设置',
  },
  ja: {
    message:
      'AGY Sync Dashboard はリモート拡張ホストで実行中のため、ローカルの Antigravity データベースとクォータサービスを読み取れません。拡張機能をローカルにインストールし、remote.extensionKind を ui に設定してからウィンドウを再読み込みしてください。',
    action: '設定を開く',
  },
  en: {
    message:
      'AGY Sync Dashboard is running in the remote extension host, so the local Antigravity database and quota service are unreachable. Install the extension locally, set remote.extensionKind to ui, then reload the window.',
    action: 'Open Settings',
  },
};

function remoteHostText(language) {
  const lang = String(language || '').toLowerCase();
  if (lang.startsWith('zh')) return REMOTE_HOST_TEXT.zh;
  if (lang.startsWith('ja')) return REMOTE_HOST_TEXT.ja;
  return REMOTE_HOST_TEXT.en;
}

/**
 * True only when this extension instance is the remote (workspace) half of a
 * Remote-SSH / WSL / dev-container window. `vscode.env.remoteName` alone is also
 * set for UI-kind extensions, so `env.extensionKind` is the deciding signal.
 */
function isRemoteWorkspaceHost(env = {}) {
  const remoteName = String(env?.remoteName || '').trim();
  if (!remoteName) return false;
  const kind = env?.extensionKind;
  return kind === 2 || kind === 'workspace' || kind === 'Workspace';
}

function fmtTokens(n) {
  const val = Number(n || 0);
  if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
  return String(Math.round(val));
}

function fmtPct(ratio) {
  return `${(Number(ratio || 0) * 100).toFixed(1)}%`;
}

function fmtRelative(ms) {
  if (!ms) return '--';
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ms)) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function fmtDurationMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '--';
  const totalMins = Math.round(Math.max(0, ms) / 60000);
  if (totalMins < 1) return '<1m';
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs >= 24 * 30) return '>30d';
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remH = hrs % 24;
    return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
  }
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function fmtCountdown(isoTime) {
  if (!isoTime) return '';
  const target = Date.parse(isoTime);
  if (!Number.isFinite(target)) return '';
  return fmtDurationMs(Math.max(0, target - Date.now()));
}

function shortQuotaCode(grp) {
  if (grp?.family === 'gemini') return 'G';
  if (grp?.family === 'claude_gpt') return 'C';
  if (grp?.family === 'argon') return 'A';
  return String(grp?.title || '?').trim().charAt(0).toUpperCase() || '?';
}

function escapeHtml(value) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (ch) => map[ch]);
}

function buildVscodeThemeCss() {
  const kind = vscode.window.activeColorTheme.kind;
  const isLight = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
  const mode = isLight ? 'light' : 'dark';
  const css = `:root {
  color-scheme: ${mode};
  --theme-mode: ${mode};
  --background: var(--vscode-sideBar-background, var(--vscode-editor-background));
  --theme-bg: var(--vscode-sideBar-background, var(--vscode-editor-background));
  --theme-fg: var(--vscode-foreground);
  --theme-font-sans: var(--vscode-font-family, system-ui, -apple-system, "Segoe UI", sans-serif);
  --theme-font-mono: var(--vscode-editor-font-family, ui-monospace, "Cascadia Mono", Consolas, monospace);
}`;
  return { mode, themeCss: css };
}

function buildWebviewHtml(webview, extensionPath, runtimeRoot) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const dashboardDir = path.join(runtimeRoot, 'sidecars', 'dashboard');
  const rawHtml = fs.readFileSync(path.join(dashboardDir, 'index.html'), 'utf8');

  const stylesUri = webview.asWebviewUri(vscode.Uri.file(path.join(dashboardDir, 'styles.css')));
  const appUri = webview.asWebviewUri(vscode.Uri.file(path.join(dashboardDir, 'app.js')));
  const bridgeUri = webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'webview-bridge.js')));
  const { themeCss } = buildVscodeThemeCss();

  const csp = [
    `default-src 'none'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src ${webview.cspSource} 'nonce-${nonce}'`,
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
  ].join('; ');

  return rawHtml
    .replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`)
    .replace('<script id="theme-init">', `<script id="theme-init" nonce="${nonce}">`)
    .replace('<script src="preload.js"></script>', `<script nonce="${nonce}" src="${bridgeUri}"></script>`)
    .replace(
      /<link rel="stylesheet" href="theme\.css[^"]*">/,
      `<style id="vscode-theme-vars">${themeCss}</style>`
    )
    .replace(/href="styles\.css[^"]*"/, `href="${stylesUri}"`)
    .replace(/src="app\.js[^"]*"/, `nonce="${nonce}" src="${appUri}"`);
}

function formatStatusBarCapsule(data) {
  const activeList =
    Array.isArray(data?.sessionContext?.activeConversations) && data.sessionContext.activeConversations.length
      ? data.sessionContext.activeConversations
      : data?.sessionContext?.current
        ? [data.sessionContext.current]
        : [];
  const runningList = activeList.filter((c) => c?.isRunning);
  const cur = activeList[0] || data?.sessionContext?.current || null;
  const gen = cur?.latestGeneration || data?.device?.local?.latestGeneration || null;
  const quota = data?.quota || null;

  const segs = [];
  let maxWarnLevel = 0; // 0 ok, 1 warn, 2 danger

  // 1. Context usage
  const hasMax = Number(cur?.maxContextTokens || 0) > 0;
  const ratio = hasMax ? Math.max(0, Number(cur.usageRatio || 0)) : 0;
  if (hasMax) {
    segs.push(`${(ratio * 100).toFixed(0)}% (${fmtTokens(cur.usedTokens)}/${fmtTokens(cur.maxContextTokens)})`);
    if (ratio >= 0.9) maxWarnLevel = Math.max(maxWarnLevel, 2);
    else if (ratio >= 0.75) maxWarnLevel = Math.max(maxWarnLevel, 1);
  } else if (Number(cur?.usedTokens || 0) > 0) {
    segs.push(`Ctx ${fmtTokens(cur.usedTokens)}`);
  } else {
    segs.push('Ctx --');
  }

  // 2. Multi-model quota summary
  if (quota?.connected && Array.isArray(quota.groups) && quota.groups.length) {
    const qParts = [];
    for (const grp of quota.groups) {
      const wins = grp.windows || [];
      const primary = wins.find((w) => w.kind === '5h' && !w.disabled) || wins.find((w) => !w.disabled) || wins[0];
      if (!primary || primary.remainingFraction === null || primary.remainingFraction === undefined) continue;
      const frac = Math.max(0, Math.min(1, Number(primary.remainingFraction)));
      qParts.push(`${shortQuotaCode(grp)} ${Math.round(frac * 100)}%`);
      if (frac <= 0.15) maxWarnLevel = Math.max(maxWarnLevel, 2);
      else if (frac <= 0.4) maxWarnLevel = Math.max(maxWarnLevel, 1);
    }
    segs.push(qParts.length ? qParts.slice(0, 3).join(' ') : 'Quota --');
  } else {
    segs.push('RPC --');
  }

  // 3. Cache hit rate
  const hasTurnCache = Number(cur?.inputTokens || 0) + Number(cur?.cacheReadTokens || 0) > 0;
  const hasSessCache = Number(cur?.sessionInputTokens || 0) + Number(cur?.sessionCacheReadTokens || 0) > 0;
  const cacheRate = hasTurnCache
    ? cur.cacheHitRate
    : hasSessCache
      ? cur.sessionCacheHitRate
      : null;
  segs.push(typeof cacheRate === 'number' ? `⚡${Math.round(cacheRate * 100)}%` : '⚡--');

  // 4. Generation speed / multi-session indicator
  const tps = Number(gen?.tps || 0);
  if (cur?.isRunning && !(tps > 0)) {
    segs.push('gen…');
  } else if (tps > 0) {
    segs.push(`${tps} t/s`);
  }
  if (runningList.length > 1) {
    segs.push(`${runningList.length} active`);
  }

  const icon = runningList.length > 0 || cur?.isRunning ? '$(loading~spin)' : '$(pulse)';
  const text = `${icon} ${segs.join(' · ')}`;

  // Rich hover tooltip
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = false;
  md.supportHtml = false;

  if (activeList.length > 1) {
    md.appendMarkdown(
      `**Active Sessions (${activeList.length}${runningList.length > 0 ? ` · ${runningList.length} running` : ''})**\n\n`
    );
    for (const sess of activeList) {
      const sTitle = sess?.title || sess?.conversationId || 'Session';
      const sModel = sess?.displayName || sess?.modelId || '';
      const sHasMax = Number(sess?.maxContextTokens || 0) > 0;
      const sRatio = sHasMax ? Math.max(0, Number(sess.usageRatio || 0)) : 0;
      const sCtx = sHasMax
        ? `${fmtTokens(sess.usedTokens)} / ${fmtTokens(sess.maxContextTokens)} (**${fmtPct(sRatio)}**)`
        : Number(sess?.usedTokens || 0) > 0
          ? `${fmtTokens(sess.usedTokens)} tok`
          : '--';
      md.appendMarkdown(
        `- **${sTitle}**${sModel ? ` · \`${sModel}\`` : ''}${sess?.isRunning ? ' *(running)*' : ''}: ${sCtx}\n`
      );
    }
    md.appendMarkdown('\n');
  } else {
    const title = cur?.title || 'AGY Sync Dashboard';
    const modelName = cur?.displayName || cur?.modelId || gen?.displayName || '';
    md.appendMarkdown(`**${title}**${modelName ? ` · \`${modelName}\`` : ''}\n\n`);

    if (cur && (hasMax || cur.usedTokens > 0)) {
      md.appendMarkdown(
        `- **Context**: ${fmtTokens(cur.usedTokens)}${hasMax ? ` / ${fmtTokens(cur.maxContextTokens)} (**${fmtPct(ratio)}**, left ${fmtTokens(cur.remainingTokens)})` : ''}\n`
      );
      const parts = [];
      if (cur.inputTokens > 0) parts.push(`In ${fmtTokens(cur.inputTokens)}`);
      if (cur.cacheReadTokens > 0) parts.push(`CacheR ${fmtTokens(cur.cacheReadTokens)}`);
      if (cur.cacheWriteTokens > 0) parts.push(`CacheW ${fmtTokens(cur.cacheWriteTokens)}`);
      if (cur.responseTokens > 0) parts.push(`Out ${fmtTokens(cur.responseTokens)}`);
      if (parts.length) {
        md.appendMarkdown(`  - Breakdown: ${parts.join(' · ')}\n`);
      }
    }
  }

  if (typeof cacheRate === 'number') {
    const ageStr = gen?.timestampMs ? ` (${fmtRelative(gen.timestampMs)})` : '';
    md.appendMarkdown(
      `- **Cache**: Last turn ${hasTurnCache ? fmtPct(cur.cacheHitRate) : '--'} · Session ${hasSessCache ? fmtPct(cur.sessionCacheHitRate) : '--'}${ageStr}\n`
    );
  }

  if (gen) {
    const ttftStr = gen.ttftMs > 0 ? ` · TTFT ${(gen.ttftMs / 1000).toFixed(2)}s` : '';
    md.appendMarkdown(
      `- **Speed**: ${tps > 0 ? `${tps} tok/s` : '--'}${ttftStr} · ${fmtTokens(gen.totalTokens)} tok\n`
    );
  }

  if (quota?.connected && quota.groups?.length) {
    const remoteTag = quota.source === 'remote-ssh' && quota.remoteHost ? ` · SSH: ${quota.remoteHost}` : '';
    md.appendMarkdown(`\n**Account Quotas**${quota.maskedEmail ? ` (${quota.maskedEmail}${remoteTag})` : remoteTag ? ` (${remoteTag.slice(3)})` : ''}\n`);
    for (const grp of quota.groups) {
      for (const win of grp.windows || []) {
        const frac = Math.max(0, Math.min(1, Number(win.remainingFraction || 0)));
        const winLabel = win.kind === 'weekly' ? '7d' : '5h';
        const resetStr = win.disabled ? 'Unavailable' : win.resetTime ? `resets in ${fmtCountdown(win.resetTime)}` : '';
        const runway = win.forecast?.estimatedRunwayMs != null ? ` · ~${fmtDurationMs(win.forecast.estimatedRunwayMs)} left` : '';
        md.appendMarkdown(
          `- ${grp.title} (${winLabel}): **${Math.round(frac * 100)}%**${resetStr ? ` · ${resetStr}` : ''}${runway}\n`
        );
      }
    }
  } else {
    md.appendMarkdown(`\n*Antigravity RPC offline*\n`);
  }

  md.appendMarkdown(`\n*Click to open AGY Sync Dashboard*`);

  return { text, tooltip: md, warnLevel: maxWarnLevel };
}

async function downloadAndInstallVsix(vsixAsset, latestVersion) {
  const dlRes = await fetch(vsixAsset.url, {
    headers: { 'User-Agent': 'agy-sync-dashboard' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!dlRes.ok) {
    throw new Error(`Failed to download VSIX (HTTP ${dlRes.status})`);
  }
  const tmpVsix = path.join(os.tmpdir(), `agy-sync-update-${Date.now()}-${path.basename(vsixAsset.name)}`);
  try {
    await fs.promises.writeFile(tmpVsix, Buffer.from(await dlRes.arrayBuffer()));
    await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(tmpVsix));
  } finally {
    await fs.promises.unlink(tmpVsix).catch(() => {});
  }
  void vscode.window
    .showInformationMessage(`AGY Sync Dashboard updated to v${latestVersion}. Reload window to apply.`, 'Reload Window')
    .then((choice) => {
      if (choice === 'Reload Window') {
        void vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    });
}

async function activate(context) {
  const cfg = vscode.workspace.getConfiguration('agySyncDashboard');
  const nodePath = cfg.get('nodePath', '');
  const remoteHost = isRemoteWorkspaceHost(vscode.env);
  const remoteNotice = remoteHostText(vscode.env.language);

  if (remoteHost) {
    void vscode.window.showWarningMessage(remoteNotice.message, remoteNotice.action).then((choice) => {
      if (choice === remoteNotice.action) {
        void vscode.commands.executeCommand('workbench.action.openSettings', 'remote.extensionKind');
      }
    });
  }

  let backend = null;
  let backendError = null;
  if (!remoteHost) {
    try {
      backend = await createBackendClient(context.extensionPath, { nodePath });
    } catch (err) {
      backendError = err;
    }
  }

  const buildMirrorNotifyPayload = (res, extra = {}) => ({
    active: Boolean(res?.active),
    isRemote: Boolean(res?.isRemote),
    reason: res?.reason || '',
    error: res?.error || '',
    remoteName: res?.remoteName || '',
    authority: res?.authority || '',
    hostAlias: res?.hostAlias || '',
    remoteHome: res?.remoteHome || '',
    triedHomes: Array.isArray(res?.triedHomes) ? res.triedHomes : [],
    hasConversationsDir: Boolean(res?.hasConversationsDir),
    dbCount: Number(res?.dbCount || 0),
    deviceId: res?.deviceId || '',
    changed: Boolean(res?.changed),
    ...extra,
  });

  let remoteMirror = null;
  if (!remoteHost && backend) {
    const localDataDir =
      backend.pluginDataDir ||
      path.join(os.homedir(), '.gemini', 'antigravity', 'sidecar_data', 'agy-sync-dashboard', 'dashboard', 'data');
    remoteMirror = createRemoteMirrorManager({
      vscode,
      localDataDir,
      onSynced: async (res) => {
        if (!res?.active && !res?.isRemote) return;
        await backend.handleApi(
          '/api/remote-mirror/notify',
          'POST',
          JSON.stringify(buildMirrorNotifyPayload(res))
        );
      },
    });
  }

  const webviews = new Set();

  const broadcastMessage = (msg) => {
    for (const view of webviews) {
      try {
        void view.postMessage(msg);
      } catch {}
    }
  };

  async function maybeResolveRemoteQuota(res, { reqUrl, reqMethod = 'GET', reqBody = '', force = false, notifyWebviews = false } = {}) {
    if (!remoteMirror || !backend || !res?.ok || !res?.bodyText) return res;
    if (!remoteMirror.getLastResult()?.active) return res;
    let parsedBody = null;
    try {
      parsedBody = JSON.parse(res.bodyText);
    } catch {
      return res;
    }
    if (parsedBody?.quota?.connected !== false) return res;

    const ep = await remoteMirror.ensureRpcEndpoint({ force }).catch(() => null);
    if (!ep) return res;

    const mirrorRes = remoteMirror.getLastResult() || { active: true, isRemote: true };
    await backend
      .handleApi(
        '/api/remote-mirror/notify',
        'POST',
        JSON.stringify(buildMirrorNotifyPayload(mirrorRes, { changed: false, remoteRpcEndpoint: ep }))
      )
      .catch(() => {});

    const nextRes = await backend.handleApi(reqUrl, reqMethod, reqBody);
    if (notifyWebviews && nextRes?.ok) {
      broadcastMessage({ type: 'agy-refresh' });
    }
    return nextRes;
  }

  const wireWebview = (webview) => {
    webviews.add(webview);
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.file(context.extensionPath),
        ...(backend ? [vscode.Uri.file(backend.runtimeRoot)] : []),
      ],
    };

    if (remoteHost) {
      webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground);"><h3>AGY Sync Dashboard</h3><p>${escapeHtml(remoteNotice.message)}</p></body></html>`;
      return;
    }

    if (!backend) {
      webview.html = `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:16px;"><h3>AGY Sync Dashboard</h3><p>${escapeHtml(
        backendError?.message || 'Backend initialization failed'
      )}</p></body></html>`;
      return;
    }

    webview.html = buildWebviewHtml(webview, context.extensionPath, backend.runtimeRoot);

    webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object' || msg.type !== 'agy-api') return;
      const { id, url, method, body } = msg;
      try {
        const parsed = new URL(url || '/', 'http://127.0.0.1');
        const upperMethod = String(method || 'GET').toUpperCase();
        if (parsed.pathname === '/api/settings/pick-folder' && upperMethod === 'POST') {
          let initialDir = '';
          try {
            initialDir = JSON.parse(body || '{}')?.initialDir || '';
          } catch {}
          const defaultUri = initialDir && fs.existsSync(initialDir) ? vscode.Uri.file(initialDir) : undefined;
          const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri,
          });
          const respBody =
            picked && picked.length > 0
              ? { cancelled: false, path: picked[0].fsPath }
              : { cancelled: true, path: '' };
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: 200,
            ok: true,
            bodyText: JSON.stringify(respBody),
          });
          return;
        }

        if (parsed.pathname === '/api/remote/settings/pick-folder' && upperMethod === 'POST') {
          let payload = {};
          try {
            payload = JSON.parse(body || '{}') || {};
          } catch {}
          const deviceId = String(payload?.deviceId || remoteMirror?.getLastResult()?.deviceId || '').trim();
          const defaultUri =
            remoteMirror && deviceId
              ? remoteMirror.getRemotePickDefaultUri(deviceId, payload?.initialDir || '')
              : undefined;
          const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri,
          });
          const pickedUri = picked && picked.length > 0 ? picked[0] : null;
          const pickedPath = pickedUri ? pickedUri.path || pickedUri.fsPath || '' : '';
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: 200,
            ok: true,
            bodyText: JSON.stringify(
              pickedUri ? { cancelled: false, path: pickedPath } : { cancelled: true, path: '' }
            ),
          });
          return;
        }

        if (parsed.pathname === '/api/remote/settings' && upperMethod === 'GET') {
          const deviceId = String(
            parsed.searchParams.get('deviceId') || remoteMirror?.getLastResult()?.deviceId || ''
          ).trim();
          const result =
            remoteMirror && deviceId
              ? await remoteMirror.getRemoteSettings(deviceId)
              : { ok: false, error: 'Active remote device not found' };
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: result.ok ? 200 : 400,
            ok: Boolean(result.ok),
            bodyText: JSON.stringify(result),
          });
          return;
        }

        if (parsed.pathname === '/api/remote/settings' && upperMethod === 'POST') {
          let payload = {};
          try {
            payload = JSON.parse(body || '{}') || {};
          } catch {}
          const deviceId = String(payload?.deviceId || remoteMirror?.getLastResult()?.deviceId || '').trim();
          const result =
            remoteMirror && deviceId
              ? await remoteMirror.updateRemoteSettings(deviceId, payload)
              : { ok: false, error: 'Active remote device not found' };
          if (result.ok) {
            await backend.handleApi(
              '/api/remote-mirror/notify',
              'POST',
              JSON.stringify({ deviceId, changed: true, forceSync: false })
            ).catch(() => {});
          }
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: result.ok ? 200 : 400,
            ok: Boolean(result.ok),
            bodyText: JSON.stringify(result),
          });
          return;
        }

        if (parsed.pathname === '/api/remote/settings/test' && upperMethod === 'POST') {
          let payload = {};
          try {
            payload = JSON.parse(body || '{}') || {};
          } catch {}
          const deviceId = String(payload?.deviceId || remoteMirror?.getLastResult()?.deviceId || '').trim();
          const target = String(payload?.target || payload?.syncMode || 'folder');
          const out = { ok: true, target, folder: null, webdav: null };

          if (!remoteMirror || !deviceId) {
            void webview.postMessage({
              type: 'agy-api-res',
              id,
              status: 400,
              ok: false,
              bodyText: JSON.stringify({ ok: false, error: 'Active remote device not found' }),
            });
            return;
          }

          if (target === 'folder' || target === 'both') {
            out.folder = await remoteMirror.testRemoteFolder(deviceId, payload?.syncDir || '');
            if (!out.folder.ok) out.ok = false;
          }

          if (target === 'webdav' || target === 'both') {
            const draft = await remoteMirror.buildRemoteWebDavDraft(deviceId, payload);
            const davPayload = draft?.webdav
              ? {
                  url: draft.webdav.url,
                  remotePath: draft.webdav.remotePath,
                  username: draft.webdav.username,
                  ...(draft.webdav.password ? { password: draft.webdav.password } : { clearPassword: true }),
                }
              : payload?.webdav || {};
            const testRes = await backend.handleApi(
              '/api/settings/test',
              'POST',
              JSON.stringify({ target: 'webdav', webdav: davPayload })
            );
            const parsedTest = testRes.bodyText ? JSON.parse(testRes.bodyText) : {};
            out.webdav = parsedTest?.webdav || { ok: false, error: parsedTest?.error || 'WebDAV test failed' };
            if (!out.webdav.ok) out.ok = false;
          }

          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: 200,
            ok: true,
            bodyText: JSON.stringify(out),
          });
          return;
        }

        if (parsed.pathname === '/api/update/check' && upperMethod === 'GET') {
          const updaterPath = path.join(backend.runtimeRoot, 'sidecars', 'dashboard', 'updater.mjs');
          const { checkForUpdates } = await import(pathToFileURL(updaterPath).href);
          const currentVersion = String(context.extension?.packageJSON?.version || require('./package.json').version || '0.0.0');
          const info = await checkForUpdates({ currentVersion });
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: 200,
            ok: true,
            bodyText: JSON.stringify({
              ...info,
              mode: 'vscode-extension',
              isDevRepo: false,
              canSelfUpdate: Boolean(info.vsixAsset),
              canReloadWindow: true,
            }),
          });
          return;
        }

        if (parsed.pathname === '/api/update/apply' && upperMethod === 'POST') {
          const updaterPath = path.join(backend.runtimeRoot, 'sidecars', 'dashboard', 'updater.mjs');
          const { checkForUpdates, isAllowedGitHubUrl } = await import(pathToFileURL(updaterPath).href);
          const currentVersion = String(context.extension?.packageJSON?.version || require('./package.json').version || '0.0.0');
          const info = await checkForUpdates({ currentVersion });
          if (!info.hasUpdate) {
            void webview.postMessage({
              type: 'agy-api-res',
              id,
              status: 200,
              ok: true,
              bodyText: JSON.stringify({
                ok: true,
                updated: false,
                mode: 'vscode-extension',
                currentVersion,
                version: info.latestVersion,
                releaseUrl: info.releaseUrl,
              }),
            });
            return;
          }
          if (!info.vsixAsset?.url || !isAllowedGitHubUrl(info.vsixAsset.url)) {
            await vscode.env.openExternal(vscode.Uri.parse(info.releaseUrl));
            void webview.postMessage({
              type: 'agy-api-res',
              id,
              status: 200,
              ok: true,
              bodyText: JSON.stringify({
                ok: false,
                openedExternal: true,
                mode: 'vscode-extension',
                releaseUrl: info.releaseUrl,
                error: 'No VSIX asset found; opened release page',
              }),
            });
            return;
          }
          await downloadAndInstallVsix(info.vsixAsset, info.latestVersion);
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: 200,
            ok: true,
            bodyText: JSON.stringify({
              ok: true,
              updated: true,
              mode: 'vscode-extension',
              previousVersion: currentVersion,
              version: info.latestVersion,
              restartRequired: true,
              canReloadWindow: true,
            }),
          });
          return;
        }

        if (parsed.pathname === '/api/update/reload' && upperMethod === 'POST') {
          void webview.postMessage({
            type: 'agy-api-res',
            id,
            status: 200,
            ok: true,
            bodyText: JSON.stringify({ ok: true }),
          });
          void vscode.commands.executeCommand('workbench.action.reloadWindow');
          return;
        }

        let apiBody = body;
        if (remoteMirror) {
          if (
            parsed.pathname === '/api/sync' ||
            (parsed.pathname === '/api/dashboard' && parsed.searchParams.get('force') === '1')
          ) {
            const timeoutMs = parsed.pathname === '/api/sync' ? 5000 : 2500;
            const mirrorRes = await remoteMirror.syncNow({ timeoutMs }).catch(() => null);
            const resolvedRemoteId = mirrorRes?.deviceId || remoteMirror.getLastResult()?.deviceId || '';
            if (parsed.pathname === '/api/sync' && resolvedRemoteId) {
              try {
                const parsedBody = body && body.trim() ? JSON.parse(body) : {};
                apiBody = JSON.stringify({ ...parsedBody, activeRemoteDeviceId: resolvedRemoteId });
              } catch {
                apiBody = JSON.stringify({ activeRemoteDeviceId: resolvedRemoteId });
              }
            }
          } else if (
            (parsed.pathname === '/api/dashboard' || parsed.pathname === '/api/settings') &&
            upperMethod === 'GET'
          ) {
            if (!remoteMirror.getLastResult()?.active) {
              await remoteMirror.syncIfNeeded({ timeoutMs: 2500 }).catch(() => null);
            }
          } else if (parsed.pathname === '/api/settings' && upperMethod === 'POST') {
            try {
              const parsedBody = body && body.trim() ? JSON.parse(body) : {};
              if (parsedBody?.remoteDeviceId && typeof parsedBody?.remoteDeviceName === 'string' && parsedBody.remoteDeviceName.trim()) {
                await remoteMirror.renameDevice(parsedBody.remoteDeviceId, parsedBody.remoteDeviceName.trim()).catch(() => {});
              }
            } catch {}
          }
        }

        let res = await backend.handleApi(url, method, apiBody);
        if (parsed.pathname === '/api/dashboard' || parsed.pathname === '/api/sync') {
          res = await maybeResolveRemoteQuota(res, {
            reqUrl: url,
            reqMethod: method,
            reqBody: apiBody,
            force: parsed.pathname === '/api/sync' || parsed.searchParams.get('force') === '1',
          });
        }
        void webview.postMessage({
          type: 'agy-api-res',
          id,
          status: res.status,
          ok: res.ok,
          bodyText: res.bodyText,
        });
        if (parsed.pathname === '/api/sync' || parsed.pathname === '/api/settings') {
          void refreshStatusBar(true);
        }
      } catch (err) {
        void webview.postMessage({
          type: 'agy-api-res',
          id,
          status: 500,
          ok: false,
          error: err?.message || 'Bridge error',
        });
      }
    });
  };

  let sidebarViewRef = null;
  let editorPanelRef = null;

  const sidebarProvider = {
    resolveWebviewView(webviewView) {
      sidebarViewRef = webviewView;
      wireWebview(webviewView.webview);
      webviewView.onDidDispose(() => {
        webviews.delete(webviewView.webview);
        if (sidebarViewRef === webviewView) sidebarViewRef = null;
      });
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DASHBOARD_VIEW_ID, sidebarProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  // Bottom Status Bar Capsule
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'agySyncDashboard.openDashboard';
  statusBarItem.text = '$(pulse) AGY --';
  statusBarItem.tooltip = 'AGY Sync Dashboard';
  context.subscriptions.push(statusBarItem);

  let statusTimer = null;
  let inFlightStatus = false;

  async function refreshStatusBar(forceQuota = false) {
    const enabled = vscode.workspace.getConfiguration('agySyncDashboard').get('statusBar.enabled', true);
    if (!enabled) {
      statusBarItem.hide();
      return;
    }
    if (remoteHost) {
      statusBarItem.text = '$(remote) AGY remote';
      statusBarItem.tooltip = remoteNotice.message;
      statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      statusBarItem.show();
      return;
    }
    if (!backend) {
      statusBarItem.text = '$(warning) AGY offline';
      statusBarItem.tooltip = backendError?.message || 'Backend unavailable';
      statusBarItem.show();
      return;
    }
    if (inFlightStatus) return;
    inFlightStatus = true;
    try {
      if (remoteMirror && forceQuota) {
        await remoteMirror.syncNow({ timeoutMs: 2500 }).catch(() => {});
      }
      const q = forceQuota ? '?quotaRefresh=1' : '';
      const reqUrl = `/api/dashboard${q}`;
      let res = await backend.handleApi(reqUrl, 'GET', '');
      res = await maybeResolveRemoteQuota(res, {
        reqUrl: '/api/dashboard?quotaRefresh=1',
        reqMethod: 'GET',
        reqBody: '',
        force: forceQuota,
        notifyWebviews: true,
      });
      if (res.ok && res.bodyText) {
        const data = JSON.parse(res.bodyText);
        const formatted = formatStatusBarCapsule(data);
        statusBarItem.text = formatted.text;
        statusBarItem.tooltip = formatted.tooltip;
        if (formatted.warnLevel === 2) {
          statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        } else if (formatted.warnLevel === 1) {
          statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        } else {
          statusBarItem.backgroundColor = undefined;
        }
        statusBarItem.show();
      }
    } catch {
      // Keep previous status bar value on transient errors
    } finally {
      inFlightStatus = false;
    }
  }

  function scheduleStatusTimer() {
    if (statusTimer) clearInterval(statusTimer);
    const secs = Math.max(3, Math.min(300, Number(vscode.workspace.getConfiguration('agySyncDashboard').get('statusBar.refreshSeconds', 5))));
    statusTimer = setInterval(() => {
      if (!vscode.window.state.focused) return;
      void refreshStatusBar(false);
    }, secs * 1000);
  }

  scheduleStatusTimer();
  void refreshStatusBar(false);

  context.subscriptions.push({
    dispose() {
      if (statusTimer) clearInterval(statusTimer);
    },
  });

  let remoteTimer = null;
  if (remoteMirror) {
    void remoteMirror
      .syncNow({ timeoutMs: 8000 })
      .then((r) => {
        if (r?.changed || r?.active) void refreshStatusBar(false);
      })
      .catch(() => {});

    remoteTimer = setInterval(() => {
      if (!vscode.window.state.focused) return;
      void remoteMirror
        .syncIfNeeded({ timeoutMs: 8000 })
        .then((r) => {
          if (r?.changed) void refreshStatusBar(false);
        })
        .catch(() => {});
    }, 10_000);
    remoteTimer.unref?.();

    context.subscriptions.push({
      dispose() {
        if (remoteTimer) clearInterval(remoteTimer);
      },
    });
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme(() => {
      const { mode, themeCss } = buildVscodeThemeCss();
      broadcastMessage({ type: 'agy-theme', mode, themeCss });
    }),
    vscode.window.onDidChangeWindowState((e) => {
      if (e.focused) {
        if (remoteMirror) {
          void remoteMirror.syncIfNeeded({ timeoutMs: 4000 }).catch(() => {});
        }
        void refreshStatusBar(false);
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (remoteMirror) {
        void remoteMirror.syncNow({ timeoutMs: 5000 }).catch(() => {});
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (remoteMirror && editor?.document?.uri?.scheme === 'vscode-remote' && !remoteMirror.getLastResult()?.active) {
        void remoteMirror.syncNow({ timeoutMs: 5000 }).catch(() => {});
      }
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (remoteMirror && doc?.uri?.scheme === 'vscode-remote' && !remoteMirror.getLastResult()?.active) {
        void remoteMirror.syncIfNeeded({ timeoutMs: 5000 }).catch(() => {});
      }
    }),
    vscode.window.onDidOpenTerminal(() => {
      if (remoteMirror && remoteMirror.getLastResult()?.reason === 'authority-missing') {
        void remoteMirror.syncNow({ timeoutMs: 5000 }).catch(() => {});
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('agySyncDashboard.statusBar')) {
        scheduleStatusTimer();
        void refreshStatusBar(false);
      }
      if (e.affectsConfiguration('agySyncDashboard.remoteMirror') || e.affectsConfiguration('agySyncDashboard.remoteHome')) {
        if (remoteMirror) {
          void remoteMirror.syncNow({ timeoutMs: 5000 }).catch(() => {});
        }
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('agySyncDashboard.openDashboard', async () => {
      try {
        await vscode.commands.executeCommand(`workbench.view.extension.${DASHBOARD_CONTAINER_ID}`);
      } catch {}
      if (sidebarViewRef) {
        sidebarViewRef.show(false);
      }
      void refreshStatusBar(true);
    }),
    vscode.commands.registerCommand('agySyncDashboard.openPanel', () => {
      if (editorPanelRef) {
        editorPanelRef.reveal(vscode.ViewColumn.Beside);
        return;
      }
      const panel = vscode.window.createWebviewPanel(
        'agySyncDashboard.panel',
        'AGY Sync Dashboard',
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      editorPanelRef = panel;
      wireWebview(panel.webview);
      panel.onDidDispose(() => {
        webviews.delete(panel.webview);
        if (editorPanelRef === panel) editorPanelRef = null;
      });
    }),
    vscode.commands.registerCommand('agySyncDashboard.syncNow', async () => {
      broadcastMessage({ type: 'agy-refresh' });
      await refreshStatusBar(true);
    }),
    vscode.commands.registerCommand('agySyncDashboard.toggleStatusBar', async () => {
      const conf = vscode.workspace.getConfiguration('agySyncDashboard');
      const curVal = conf.get('statusBar.enabled', true);
      await conf.update('statusBar.enabled', !curVal, vscode.ConfigurationTarget.Global);
      void refreshStatusBar(false);
    })
  );

  context.subscriptions.push({
    dispose() {
      if (backend) void backend.dispose();
    },
  });

  if (backend) {
    const startupTimer = setTimeout(async () => {
      try {
        const settingsRes = await backend.handleApi('/api/settings', 'GET', '');
        if (!settingsRes.ok) return;
        const parsedSettings = JSON.parse(settingsRes.bodyText || '{}');
        if (parsedSettings?.settings?.checkUpdatesOnStartup === false) return;

        const updaterPath = path.join(backend.runtimeRoot, 'sidecars', 'dashboard', 'updater.mjs');
        const { checkForUpdates, isAllowedGitHubUrl } = await import(pathToFileURL(updaterPath).href);
        const currentVersion = String(context.extension?.packageJSON?.version || require('./package.json').version || '0.0.0');
        const info = await checkForUpdates({ currentVersion });
        if (!info.hasUpdate) return;
        if (context.globalState?.get('agySync.lastPromptedVersion') === info.latestVersion) return;
        await context.globalState?.update('agySync.lastPromptedVersion', info.latestVersion);

        const actionLabel = info.vsixAsset ? 'Update Now' : 'View Release';
        const choice = await vscode.window.showInformationMessage(
          `AGY Sync Dashboard v${info.latestVersion} is available (current v${currentVersion}).`,
          actionLabel,
          'Disable Startup Check'
        );
        if (choice === 'Disable Startup Check') {
          await backend.handleApi('/api/settings', 'POST', JSON.stringify({ checkUpdatesOnStartup: false }));
          broadcastMessage({ type: 'agy-refresh' });
        } else if (choice === 'View Release') {
          await vscode.env.openExternal(vscode.Uri.parse(info.releaseUrl));
        } else if (choice === 'Update Now' && info.vsixAsset?.url && isAllowedGitHubUrl(info.vsixAsset.url)) {
          await downloadAndInstallVsix(info.vsixAsset, info.latestVersion);
        }
      } catch {
        // Ignore offline/network errors during silent startup update check
      }
    }, 3000);
    startupTimer.unref?.();
    context.subscriptions.push({ dispose: () => clearTimeout(startupTimer) });
  }
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  formatStatusBarCapsule,
  isRemoteWorkspaceHost,
  remoteHostText,
};
