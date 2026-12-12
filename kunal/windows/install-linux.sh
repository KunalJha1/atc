#!/usr/bin/env bash
# Installs cmux's terminal version and the kunal-cmux config inside WSL or Linux.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if (( major < 18 )); then
  echo "Node.js 18 or newer is required. On Ubuntu 24.04: sudo apt install nodejs npm" >&2
  exit 1
fi

mkdir -p ~/.config/cmux ~/.local/bin
npm install --global --prefix ~/.local cmux@0.13.4

cfg=~/.config/cmux/cmux-tui.json
[[ -f "$cfg" ]] && cp "$cfg" "$cfg.$(date +%Y%m%d-%H%M%S).bak"
cp "$here/cmux-tui.json" "$cfg"
install -m 755 "$here/cmux-recent" ~/.local/bin/cmux-recent

mark='# kunal-cmux recent folders'
if ! grep -qxF "$mark" ~/.bashrc 2>/dev/null; then
  cat >> ~/.bashrc <<'RC'

# kunal-cmux recent folders
_cmux_recent_track() {
  [[ "$PWD" == "${_cmux_recent_last:-}" ]] && return
  _cmux_recent_last="$PWD"
  (cmux-recent add "$PWD" >/dev/null 2>&1 &)
}
PROMPT_COMMAND="_cmux_recent_track${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
alias recent='cmux-recent'
RC
fi
echo "Installed. Run: cmux"
