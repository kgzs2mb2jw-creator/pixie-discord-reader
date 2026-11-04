#!/bin/zsh -f
emulate -LR zsh
unsetopt XTRACE VERBOSE
setopt ERR_EXIT NO_UNSET PIPE_FAIL
umask 077
unset DISCORD_BOT_TOKEN PIXIE_CREDENTIAL_SOURCE
pixie_runtime='/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node'
if [[ ! -x "$pixie_runtime" ]]; then
  print -u2 -- 'The verified local Node runtime is unavailable. No token was read.'
  exit 1
fi
pixie_entry="${0:A:h}/pixie-local.mjs"
cd /private/tmp
exec "$pixie_runtime" "$pixie_entry" "$@"
