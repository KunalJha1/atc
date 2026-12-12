# Records folders you work in for `cmux-recent` (Open Recent Folder).
autoload -Uz add-zsh-hook
_cmux_recent_track() { (cmux-recent add "$PWD" &>/dev/null &) }
add-zsh-hook chpwd _cmux_recent_track
_cmux_recent_track
alias recent='cmux-recent'
