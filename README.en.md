# Antigravity Sync Dashboard (`agy-sync-dashboard`)

[简体中文](README.md) | [English](README.en.md) | [日本語](README.ja.md)

A native Antigravity Auxiliary Pane plugin that reads local `~/.gemini/antigravity` SQLite conversation databases (read-only) and local `language_server` RPC quotas, exchanges per-device snapshots safely via **Syncthing / shared cloud folders** or **WebDAV (Jianguoyun / Alist / Nextcloud, etc.)**, displays **additive multi-device usage (Today / 14-day trend / All-time / Models / Recent chats / 5h & Weekly quota runway forecasts)**, and includes a built-in trilingual configuration UI.

## Key Features

- **Native Auxiliary Pane Integration**: Follows Antigravity plugin and sidecar specifications (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`) without modifying `app.asar` or injecting editor DOM.
- **Active Sessions Context Monitor**: Displays all currently running conversations simultaneously (falling back to the most recent session when idle) with their context window limits (`maxContextTokens`) and current usage (exact measured `promptTokens + responseTokens` with local pre-flight estimate fallback during streaming), keeping concurrent sessions stably ordered without jumping and showing color-coded capacity meters.
- **Multi-Period Usage & Cross-Filtering**: Both **Devices** and **Models** views break down usage across `5h` / `Today` / `7d` / `All` windows (using local 15-minute `bySlotModel` slices with fallbacks for older snapshots), let you cross-filter devices by active models or models by device, and distinguish reasoning tiers cleanly (`High`, `XHigh`, `Medium`, `Low`).
- **Cohesive Visual Hierarchy & Branded Controls (pure CSS, zero dependencies, no build step)**: Midnight Nocturne dark and Opal Pearl light palettes built with `in oklab` layered tokens and native `@supports (appearance: base-select)` top-layer dropdowns. The 14-day trend uses a square-root scale plus peak and midpoint guide lines, and bars are keyboard-focusable. Text contrast meets WCAG AA (>=4.5:1), with `prefers-reduced-motion`, `forced-colors`, and a fluid narrow-pane layout verified down to 200px with zero horizontal overflow.
- **Zero Python / Conda Dependencies**: Both the installers (`install.ps1` / `install.sh`) and lifecycle manager (`manage.mjs`) run purely on Node.js standard built-ins, automatically reusing Antigravity's bundled Node (`agy-node` / `v22.5+`) without touching system Python, Conda, or installing `node_modules`.
- **Trilingual UI & Config (`zh-CN` / `en` / `ja`)**: Full Simplified Chinese, English, and Japanese support across the frontend UI, settings persistence, and native folder picker dialogs, with instant live preview when switching languages.
- **Built-In Visual Settings Page (Blank Out-of-the-Box)**: Fresh installs ship with all personal sync paths, device overrides, and WebDAV credentials left blank (`local-only` mode by default). Configure anytime in the **Settings** tab (or `http://127.0.0.1:17920/settings`):
  - **Sync Folder (Syncthing / Cloud Drive)**: Native OS folder picker button and one-click read/write test.
  - **WebDAV Cloud Sync**: Zero-dependency WebDAV client with quick presets (Jianguoyun / Alist / Nextcloud), connection testing, automatic remote collection creation, and password redaction.
  - **Folder + WebDAV Dual Transport**, or **Local Only** mode when offline.
  - **Custom Refresh Interval**: Configurable `3s – 86400s` refresh cycle combined with local DB/sync-folder watchers and a lightweight `/api/version` heartbeat.
- **5h / Weekly Quota Capacity & Runway Forecast**: Aggregates current- and previous-cycle usage across all synced devices per model family (`Gemini`, `Claude / GPT`, `Argon`), estimating remaining token capacity and combined burn-rate runway.
- **Zero External Runtime Dependencies**: Uses only Antigravity's bundled Node.js (`node:sqlite` + built-in `fetch`)—no `npm install`, Python, or Conda required.
- **Append-Only Per-Device Snapshots (No Overwrite Conflicts)**:
  - Each machine only writes its own `devices/<deviceId>.json` (atomic `.syncthing.*.tmp` rename for folders; `PUT` + ETag caching for WebDAV).
  - Automatically ignores temporary and `.sync-conflict` files, and deduplicates locally by `responseId` / `messageId`.
- **Turn-End Auto Sync**: Includes a `Stop` hook (`hooks/on-stop.mjs`) to trigger background sync at the end of every agent turn.

---

## Requirements

1. **Antigravity Desktop Client** (bundles Node.js `v22.5+` / `v24+`; or standalone Node.js `v22.5+` if running outside Antigravity)
2. **Syncthing / Cloud Drive folder or WebDAV server** (Optional; starts cleanly in `local-only` mode without any configuration)

---

## 🤖 AI Agent One-Click Deployment Prompt (Copy & Paste)

Send the following prompt to an AI Agent on any new machine to deploy cleanly with **zero Python / Conda dependencies** (reusing Antigravity's bundled Node or Node.js `v22.5+`) and **all personal settings left blank**:

```text
Please deploy the agy-sync-dashboard plugin for me by following these exact rules:
1. Zero Python / Conda setup: This project installs and runs purely on Node.js (reusing Antigravity's bundled `agy-node` or system Node.js 22.5+); do NOT create any Python/Conda environment or install global packages.
2. Clone the repository into a clean local directory (or pull latest `main` if already present):
   - Prefer `gh repo clone reona-ou/agy-sync-dashboard` or `git clone https://github.com/reona-ou/agy-sync-dashboard.git`
3. Keep all personal configuration blank: Do NOT pass any personal syncDir, deviceName override, or WebDAV credentials; install with default `local-only` settings.
   - Windows (PowerShell): `.\install.ps1`
   - macOS / Linux (Bash): `chmod +x install.sh && ./install.sh`
4. Run the full test suite and status check:
   - `npm test`
   - `node manage.mjs status`
5. Report back with the test results, plugin install path, and Node runtime info from `status`, and remind me to restart the Antigravity desktop client once and configure my Sync Folder / WebDAV and preferred language (`zh-CN` / `en` / `ja`) in the sidecar Settings tab.
```

---

## Manual Multi-Device Setup

### Step 1: Clone the Repository

```bash
# Option A: GitHub CLI (recommended)
gh repo clone reona-ou/agy-sync-dashboard
cd agy-sync-dashboard

# Option B: HTTPS Git
git clone https://github.com/reona-ou/agy-sync-dashboard.git
cd agy-sync-dashboard
```

### Step 2: Install & Enable Plugin

The install scripts automatically detect Antigravity's bundled Node (`agy-node` / `node.exe`) or system Node.js `22.5+`, install and enable the plugin, and run an initial local scan.

#### Windows (PowerShell)

```powershell
# Installs plugin and runs initial sync (all personal settings blank)
.\install.ps1

# Optional: specify UI language (zh-CN / en / ja), sync folder, or device name
.\install.ps1 -Language en -SyncDir "<YourSyncRoot>\agy-sync-dashboard" -DeviceName "Workstation-Win"
```

#### macOS / Linux (Bash / Zsh)

```bash
chmod +x install.sh
./install.sh

# Optional: specify UI language (zh-CN / en / ja), sync folder, or device name
./install.sh --language en --sync-dir "$HOME/Sync/agy-sync-dashboard" --device-name "Linux-Desktop"
```

#### Manual `manage.mjs` Usage

```bash
node manage.mjs install
node manage.mjs sync
node manage.mjs status
```

### Step 3: Configure Sync Transport & Language in the UI

1. Fully restart the **Antigravity** desktop client once after installing or updating.
2. Open **AGY Sync Dashboard** in the right Auxiliary Pane and switch to the **Settings** tab (or run `node manage.mjs preview` and open `http://127.0.0.1:17920/settings`):
   - **Language**: Switch freely between `简体中文`, `English`, and `日本語`.
   - **Sync Folder**: Click **Browse…** (or enter a path such as `D:\Sync\agy-sync-dashboard` / `~/Sync/agy-sync-dashboard`), click **Test Folder**, then click **Save & Sync Now**.
   - **WebDAV**: Select `WebDAV` or `Folder + WebDAV`, fill or pick a preset URL, remote subdirectory (`/agy-sync-dashboard`), username, and app password, click **Test Connection**, and save (leave the password field blank on later edits to keep the saved credential).
3. Once peer `<deviceId>.json` snapshots arrive, click **Sync** or wait for auto-refresh to view merged usage across **Overview / Devices / Models**.

### WebDAV security and privacy

- **Zero-config E2E encryption**: each device generates an X25519 key pair on first launch, publishes its public key to `devices/<deviceId>.pub`, and encrypts snapshots with AES-256-GCM for known peers. The server only sees file names, sizes, and timestamps. The private key stays in local `device.json` (0600); no passphrase or reconfiguration is required.
- **In-place migration**: existing plaintext snapshots remain readable. Each upgraded device rewrites its own snapshot on the first sync; all devices must update to read encrypted files. `deviceId`, remote path, and history are preserved.
- **Credentials**: the WebDAV password migrates to Windows DPAPI / macOS Keychain / Linux Secret Service (0600 file fallback) and is removed from `config.json`.
- **HTTP is a warning, not a block**: prefer HTTPS or Tailscale. Turning encryption off redacts conversation titles to `ref-xxxxxxxx` before upload.
- **TOFU caveat**: first-seen peer public keys are pinned; a changed key is rejected and reported. Delete `webdav-known-keys.json` to re-pair. This does not protect against a malicious server that substitutes keys on first contact.

---

## Remote Workstation / Headless Collection (optional)

Inside a Remote-SSH window the Antigravity agent and its conversation database live on the **remote host**, so the local panel only sees local usage. Run the collector once on that host and it joins the merged view like any other device:

```bash
./scripts/install-remote-collector.sh \
  --device-name GPU-Workstation \
  --webdav-url http://198.51.100.10/webdav \
  --webdav-path /agy-sync-dashboard \
  --webdav-user <username> \
  --every 10
```

It picks a usable Node (system, `agy`-bundled, or the remote-server build), writes `config.json`, publishes one snapshot immediately, then installs a **systemd user timer** or **crontab** entry. Use `--sync-mode folder --sync-dir <mounted share>` when WebDAV is unreachable from that host, and `--uninstall` to drop the schedule. For a single pass without a scheduler run `node sidecars/dashboard/sync-cli.mjs` (`--test` probes the transport first).

---

## Daily Management & Testing Commands

```bash
# Inspect install status, Node executable, sync config, deviceId, and peer snapshots
node manage.mjs status

# Trigger a one-shot local DB scan and sync
node manage.mjs sync

# Launch standalone HTTP preview server (http://127.0.0.1:17920)
node manage.mjs preview --port 17920

# Run all unit tests
npm test

# Disable plugin (keeps settings and synced data)
node manage.mjs disable

# Re-enable plugin
node manage.mjs enable

# Update plugin after pulling new commits (preserves deviceId & settings)
git pull
node manage.mjs install
```

---

## Uninstall

```bash
# Remove plugin files from ~/.gemini/config/plugins/agy-sync-dashboard
# Preserves local device.json/config.json and shared devices/*.json by default
node manage.mjs uninstall

# Also remove local device/config state (never deletes shared syncDir or WebDAV files)
node manage.mjs uninstall --purge-data
```

> If Antigravity is running on Windows and holds a lock on the sidecar folder during uninstall, close Antigravity and run `uninstall` once more.

---

## Storage & Directory Layout

- **Plugin install path**: `~/.gemini/config/plugins/agy-sync-dashboard/`
- **Host plugin toggle**: `plugins["agy-sync-dashboard"]` in `~/.gemini/config/config.json`
- **Local config & device identity**: `~/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data/`
  - `device.json`: persistent `deviceId` (e.g. `desktop-a1b2c3`; renaming display name keeps the same ID)
  - `config.json`: `syncMode`, `syncDir`, `webdav`, `deviceName`, `language` (`zh-CN` / `en` / `ja`), `syncIntervalMs`
  - `quota-calibration.json`: adaptive quota capacity calibration cache
- **Shared snapshots**: `<syncDir>/devices/<deviceId>.json` (or WebDAV `<remotePath>/devices/<deviceId>.json`)

### FAQ

1. **Why does the header say "Local only"?**  
   Neither a writable sync folder nor WebDAV is configured yet. Configure either transport in the **Settings** tab and save.
2. **What if I see a Syncthing conflict file warning in the Devices tab?**  
   Syncthing creates `*sync-conflict*.json` if two devices somehow wrote the same file concurrently. The plugin ignores conflict files automatically; delete the extra `*sync-conflict*` file inside `<syncDir>/devices/`.
3. **Does renaming my device create duplicate device entries?**  
   No. `deviceId` is persisted in `device.json`. Changing the display name updates the existing device record without creating a duplicate.
4. **Why does the quota card say "Local Antigravity language server not detected" after connecting over Remote-SSH?**  
   The conversation database and the `language_server` quota RPC only exist on the machine that runs the Antigravity client; a remote host has neither. The VS Code extension is declared as `ui` kind, so it keeps running on your local machine inside remote windows. If it was forced to the remote side, add `"remote.extensionKind": { "reona-ou.agy-sync-dashboard": "ui" }` to your user `settings.json` and reload the window. The native sidecar plugin must likewise be installed locally, not under the remote host's `~/.gemini/config/plugins`. Note: since Antigravity 2.37 the local API is served by `agy --hub` (no `language_server` process), so discovery now reads the port and CSRF token from `~/.gemini/antigravity/daemon/hub_*.json`.

---

## License

Released under the [MIT License](LICENSE).
