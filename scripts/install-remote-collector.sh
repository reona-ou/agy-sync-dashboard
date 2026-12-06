#!/usr/bin/env bash
#
# Install a headless AGY Sync Dashboard collector on a machine that only needs to
# publish its Antigravity usage — typically a remote workstation you reach over SSH,
# where the IDE UI runs on your laptop but the agent and its conversation DB live here.
#
# It configures ~/.gemini/antigravity/sidecar_data/agy-sync-dashboard/dashboard/data/config.json
# (or $AG_SYNC_DATA_DIR), runs one scan so you can see the numbers immediately, then
# installs a systemd user timer (or a crontab entry) for periodic sync.
#
# Usage:
#   ./scripts/install-remote-collector.sh --device-name GPU-Workstation \
#       --webdav-url https://dav.example.com/webdav --webdav-path /agy-sync-dashboard \
#       --webdav-user <username>
#
# Run with --help for all options.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO_ROOT/sidecars/dashboard/sync-cli.mjs"
UNIT_NAME="agy-sync-collector"

DEVICE_NAME=""
SYNC_MODE="webdav"
SYNC_DIR=""
WEBDAV_URL=""
WEBDAV_PATH="/agy-sync-dashboard"
WEBDAV_USER=""
INTERVAL_SECONDS=600
TIMER="auto"
DATA_DIR="${AG_SYNC_DATA_DIR:-}"
NODE_BIN=""
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: install-remote-collector.sh [options]

  --device-name <name>    Display name in the dashboard (default: hostname)
  --sync-mode <mode>      webdav | folder | both (default: webdav)
  --sync-dir <path>       Shared folder to publish into (when --sync-mode folder/both)
  --webdav-url <url>      WebDAV base URL, e.g. https://dav.example.com/webdav
  --webdav-path <path>    Remote folder (default: /agy-sync-dashboard)
  --webdav-user <name>    WebDAV username
  --every <minutes>       Sync interval in minutes (default: 10, minimum: 1)
  --timer <kind>          auto | systemd | cron | none (default: auto)
  --data-dir <path>       Override the config/device directory
  --uninstall             Remove the timer/cron entry (keeps config and snapshots)
  -h, --help              Show this help

The WebDAV password is read from AG_SYNC_WEBDAV_PASSWORD, or prompted once and stored
in config.json (chmod 600). Node.js >= 22.5 (or a bundled agy / remote-server node) is
required because the collector reads SQLite through node:sqlite.
EOF
}

die() {
  printf 'error: %s\n' "$1" >&2
  exit 1
}

log() {
  printf '%s\n' "$1"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device-name) DEVICE_NAME="${2:-}"; shift 2 ;;
    --sync-mode) SYNC_MODE="${2:-}"; shift 2 ;;
    --sync-dir) SYNC_DIR="${2:-}"; shift 2 ;;
    --webdav-url) WEBDAV_URL="${2:-}"; shift 2 ;;
    --webdav-path) WEBDAV_PATH="${2:-}"; shift 2 ;;
    --webdav-user) WEBDAV_USER="${2:-}"; shift 2 ;;
    --every) INTERVAL_SECONDS=$(( ${2:-10} * 60 )); shift 2 ;;
    --timer) TIMER="${2:-auto}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:-}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

case "$SYNC_MODE" in
  webdav|folder|both) ;;
  *) die "--sync-mode must be webdav, folder or both" ;;
esac
case "$TIMER" in
  auto|systemd|cron|none) ;;
  *) die "--timer must be auto, systemd, cron or none" ;;
esac

# ---------------------------------------------------------------- scheduler mgmt

has_systemd() {
  command -v systemctl >/dev/null 2>&1 || return 1
  [[ -n "${XDG_RUNTIME_DIR:-}" ]] || return 1
  systemctl --user show-environment >/dev/null 2>&1
}

cron_available() {
  command -v crontab >/dev/null 2>&1
}

remove_systemd() {
  local dir="$HOME/.config/systemd/user"
  systemctl --user disable --now "${UNIT_NAME}.timer" >/dev/null 2>&1 || true
  rm -f "${dir}/${UNIT_NAME}.timer" "${dir}/${UNIT_NAME}.service"
  systemctl --user daemon-reload >/dev/null 2>&1 || true
}

remove_cron() {
  cron_available || return 0
  local current
  current="$(crontab -l 2>/dev/null || true)"
  [[ -n "$current" ]] || return 0
  printf '%s\n' "$current" | grep -v "agy-sync-collector" | crontab - || true
}

if [[ "$UNINSTALL" -eq 1 ]]; then
  remove_systemd
  remove_cron
  log "Removed the ${UNIT_NAME} timer/cron entry. Config and snapshots are untouched."
  exit 0
fi

# ---------------------------------------------------------------- prerequisites

[[ -f "$SCRIPT" ]] || die "sync-cli.mjs not found at $SCRIPT — run this from a cloned agy-sync-dashboard repo"

node_ok() {
  "$1" -e "require('node:sqlite')" >/dev/null 2>&1
}

find_node() {
  local candidate
  for candidate in \
    "${AGY_NODE:-}" \
    "$(command -v node 2>/dev/null || true)" \
    "$HOME/.gemini/bin/agy-node" \
    /usr/local/bin/node \
    /usr/bin/node; do
    [[ -n "$candidate" && -x "$candidate" ]] || continue
    if node_ok "$candidate"; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  # Node bundled with the Antigravity / VS Code remote server
  local server_root bundled
  for server_root in "$HOME/.antigravity-server" "$HOME/.vscode-server"; do
    [[ -d "$server_root" ]] || continue
    while IFS= read -r bundled; do
      [[ -n "$bundled" && -x "$bundled" ]] || continue
      if node_ok "$bundled"; then
        printf '%s' "$bundled"
        return 0
      fi
    done < <(find "$server_root" -maxdepth 5 -name node -type f 2>/dev/null || true)
  done
  return 1
}

NODE_BIN="$(find_node || true)"
[[ -n "$NODE_BIN" ]] || die "no Node.js >= 22.5 found (install node, or set AGY_NODE=/path/to/node)"

log "node      : $NODE_BIN ($("$NODE_BIN" -v))"
log "repo      : $REPO_ROOT"

# ---------------------------------------------------------------- configuration

ARGS=(--sync-mode "$SYNC_MODE")
[[ -n "$DEVICE_NAME" ]] && ARGS+=(--device-name "$DEVICE_NAME")
[[ -n "$SYNC_DIR" ]] && ARGS+=(--sync-dir "$SYNC_DIR")
if [[ "$SYNC_MODE" == "webdav" || "$SYNC_MODE" == "both" ]]; then
  [[ -n "$WEBDAV_URL" ]] || die "--webdav-url is required for --sync-mode $SYNC_MODE"
  ARGS+=(--webdav-url "$WEBDAV_URL" --webdav-path "$WEBDAV_PATH")
  [[ -n "$WEBDAV_USER" ]] && ARGS+=(--webdav-user "$WEBDAV_USER")
  if [[ -z "${AG_SYNC_WEBDAV_PASSWORD:-}" && -n "$WEBDAV_USER" ]]; then
    if [[ -t 0 ]]; then
      printf 'WebDAV password for %s: ' "$WEBDAV_USER"
      read -rs AG_SYNC_WEBDAV_PASSWORD || true
      printf '\n'
      export AG_SYNC_WEBDAV_PASSWORD
    fi
    [[ -n "${AG_SYNC_WEBDAV_PASSWORD:-}" ]] ||
      die "set AG_SYNC_WEBDAV_PASSWORD (stdin is not a terminal, so the password cannot be prompted)"
  fi
fi
[[ -n "$DATA_DIR" ]] && ARGS+=(--data-dir "$DATA_DIR")
ARGS+=(--interval "$INTERVAL_SECONDS")

log "syncing   : $SYNC_MODE ${WEBDAV_URL:-$SYNC_DIR}"
if ! "$NODE_BIN" "$SCRIPT" "${ARGS[@]}"; then
  die "first sync failed — check that this host can reach ${WEBDAV_URL:-$SYNC_DIR}, or rerun with --sync-mode folder"
fi

# ---------------------------------------------------------------- scheduler

EVERY_MINUTES=$(( INTERVAL_SECONDS / 60 ))
(( EVERY_MINUTES < 1 )) && EVERY_MINUTES=1
(( EVERY_MINUTES > 59 )) && EVERY_MINUTES=59

install_systemd() {
  local dir="$HOME/.config/systemd/user"
  mkdir -p "$dir"
  local env_line=""
  [[ -n "$DATA_DIR" ]] && env_line="Environment=AG_SYNC_DATA_DIR=$DATA_DIR"
  cat > "${dir}/${UNIT_NAME}.service" <<EOF
[Unit]
Description=AGY Sync Dashboard headless collector

[Service]
Type=oneshot
ExecStart="$NODE_BIN" "$SCRIPT"
${env_line}
EOF
  cat > "${dir}/${UNIT_NAME}.timer" <<EOF
[Unit]
Description=AGY Sync Dashboard collector ($EVERY_MINUTES min)

[Timer]
OnBootSec=2min
OnUnitActiveSec=${EVERY_MINUTES}min
AccuracySec=30s
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now "${UNIT_NAME}.timer" >/dev/null
  log "timer     : systemd --user (${UNIT_NAME}.timer, every ${EVERY_MINUTES} min)"
  if command -v loginctl >/dev/null 2>&1 && [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo no)" != "yes" ]]; then
    log "note      : run 'sudo loginctl enable-linger $USER' so the timer also fires while you are logged out"
  fi
}

install_cron() {
  local env_prefix=""
  [[ -n "$DATA_DIR" ]] && env_prefix="AG_SYNC_DATA_DIR='${DATA_DIR}' "
  local line="*/${EVERY_MINUTES} * * * * ${env_prefix}'$NODE_BIN' '$SCRIPT' >> \$HOME/.agy-sync-collector.log 2>&1 # agy-sync-collector"
  local current
  current="$(crontab -l 2>/dev/null | grep -v 'agy-sync-collector' || true)"
  { [[ -n "$current" ]] && printf '%s\n' "$current"; printf '%s\n' "$line"; } | crontab -
  log "timer     : cron (every ${EVERY_MINUTES} min, log: ~/.agy-sync-collector.log)"
}

case "$TIMER" in
  systemd)
    has_systemd || die "systemd user session is not available here"
    install_systemd
    ;;
  cron)
    cron_available || die "crontab is not available here"
    install_cron
    ;;
  none)
    log "timer     : skipped (--timer none)"
    ;;
  auto)
    if has_systemd; then
      install_systemd
    elif cron_available; then
      install_cron
    else
      log "timer     : none detected — add this to your scheduler manually:"
      log "            $NODE_BIN $SCRIPT"
    fi
    ;;
esac

log "done      : this device will appear in the dashboard after the next local refresh"
