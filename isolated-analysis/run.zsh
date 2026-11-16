#!/bin/zsh -f
emulate -LR zsh
unsetopt XTRACE VERBOSE
setopt ERR_EXIT NO_UNSET PIPE_FAIL
umask 077
exec python3 "${0:A:h}/host.py" "$@"
