#!/bin/zsh
# Installs the ATC config and recent-folders picker for the current user.
set -euo pipefail
here="${0:A:h}"
mkdir -p ~/.config/cmux ~/.local/bin ~/.local/share/atc-recent

# The list used to live under another name.
old=~/.local/share/cmux-recent
[[ -f $old/dirs && ! -f ~/.local/share/atc-recent/dirs ]] && mv $old/*(.N) ~/.local/share/atc-recent/ && rmdir $old
rm -f ~/.local/bin/cmux-recent

cfg=~/.config/cmux/cmux.json
[[ -f "$cfg" ]] && cp "$cfg" "$cfg.$(date +%Y%m%d-%H%M%S).bak"
cp "$here/cmux.json" "$cfg"
cp "$here/recent.zsh" ~/.config/cmux/recent.zsh
install -m 755 "$here/bin/atc-recent" ~/.local/bin/atc-recent
install -m 755 "$here/bin/atc-agent" ~/.local/bin/atc-agent

# The sidebar that lists each terminal, its agent and the agent's subagents.
mkdir -p ~/.config/cmux/sidebars
cp "$here/sidebars/atc.js" ~/.config/cmux/sidebars/atc.js
defaults write com.cmuxterm.app.staging.atc cmuxExtensionSidebarProviderId cmux.sidebar.custom.atc

# Terminal settings, such as the blank space under the last line.
terminal=~/"Library/Application Support/com.cmuxterm.app.staging.atc/config.ghostty"
mkdir -p "${terminal:h}"
[[ -f "$terminal" ]] && ! cmp -s "$here/ghostty.conf" "$terminal" && cp "$terminal" "$terminal.$(date +%Y%m%d-%H%M%S).bak"
cp "$here/ghostty.conf" "$terminal"

line='[ -f ~/.config/cmux/recent.zsh ] && source ~/.config/cmux/recent.zsh'
grep -qxF -- "$line" ~/.zshrc 2>/dev/null || printf '\n# ATC recent folders\n%s\n' "$line" >> ~/.zshrc

echo "Installed. Press Cmd+Shift+, in ATC to reload the config."
