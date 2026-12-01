#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANAGE_MJS="$REPO_ROOT/manage.mjs"
INSTALL_ARGS=("$@")

test_modern_node() {
  local bin="$1"
  [[ -n "$bin" && -x "$bin" ]] || return 1
  local ver
  ver="$("$bin" --version 2>/dev/null || true)"
  ver="${ver#v}"
  local major="${ver%%.*}"
  local rest="${ver#*.}"
  local minor="${rest%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
  (( major > 22 || (major == 22 && minor >= 5) ))
}

find_node() {
  local -a candidates=()
  if [[ "$(uname -s)" == "Darwin" ]]; then
    candidates+=(
      "$HOME/Library/Application Support/Antigravity/bin/agy-node"
      "$HOME/.antigravity/bin/agy-node"
      "/Applications/Antigravity.app/Contents/Resources/app/node"
    )
  else
    candidates+=(
      "${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity/bin/agy-node"
      "$HOME/.antigravity/bin/agy-node"
      "/opt/Antigravity/resources/app/node"
      "/opt/antigravity/resources/app/node"
      "/usr/share/antigravity/resources/app/node"
    )
  fi

  if command -v which >/dev/null 2>&1; then
    while IFS= read -r line; do
      [[ -n "$line" ]] && candidates+=("$line")
    done < <(which -a node 2>/dev/null || true)
  elif command -v node >/dev/null 2>&1; then
    candidates+=("$(command -v node)")
  fi

  candidates+=("/usr/local/bin/node" "/opt/homebrew/bin/node" "/usr/bin/node")

  for cand in "${candidates[@]}"; do
    if test_modern_node "$cand"; then
      echo "$cand"
      return 0
    fi
  done
  return 1
}

NODE_CMD="$(find_node || true)"
if [[ -z "$NODE_CMD" ]]; then
  echo "Error: Node.js 22.5+ (or Antigravity bundled agy-node) is required." >&2
  exit 1
fi

echo "Using Node.js ($NODE_CMD)" >&2

"$NODE_CMD" "$MANAGE_MJS" install ${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"}
"$NODE_CMD" "$MANAGE_MJS" sync
