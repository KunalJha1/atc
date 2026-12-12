# Records folders you work in for `atc-recent` (Open Recent Folder).
autoload -Uz add-zsh-hook
_atc_recent_track() { (atc-recent add "$PWD" &>/dev/null &) }
add-zsh-hook chpwd _atc_recent_track
_atc_recent_track
alias recent='atc-recent'
