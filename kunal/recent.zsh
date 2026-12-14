# Records folders you work in for `atc-recent` (Open Recent Folder).
# install.sh puts the commands here; a new Mac does not have it in PATH.
(( ${path[(Ie)$HOME/.local/bin]} )) || path+=("$HOME/.local/bin")
autoload -Uz add-zsh-hook
_atc_recent_track() { (atc-recent add "$PWD" &>/dev/null &) }
add-zsh-hook chpwd _atc_recent_track
_atc_recent_track
alias recent='atc-recent'
