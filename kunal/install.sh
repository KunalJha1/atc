#!/bin/zsh
# Installs the kunal-cmux config and recent-folders picker for the current user.
set -euo pipefail
here="${0:A:h}"
mkdir -p ~/.config/cmux ~/.local/bin ~/.local/share/cmux-recent

cfg=~/.config/cmux/cmux.json
[[ -f "$cfg" ]] && cp "$cfg" "$cfg.$(date +%Y%m%d-%H%M%S).bak"
cp "$here/cmux.json" "$cfg"
cp "$here/recent.zsh" ~/.config/cmux/recent.zsh
install -m 755 "$here/bin/cmux-recent" ~/.local/bin/cmux-recent

line='[ -f ~/.config/cmux/recent.zsh ] && source ~/.config/cmux/recent.zsh'
grep -qxF -- "$line" ~/.zshrc 2>/dev/null || printf '\n# cmux recent folders\n%s\n' "$line" >> ~/.zshrc

echo "Installed. Press Cmd+Shift+, in cmux to reload the config."
