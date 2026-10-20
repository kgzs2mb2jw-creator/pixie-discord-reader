#!/bin/zsh -f
# User-operated only: never paste a Discord credential into chat.
emulate -LR zsh
unsetopt XTRACE VERBOSE
setopt ERR_EXIT NO_UNSET PIPE_FAIL
umask 077

if [[ ! -t 0 ]]; then
  print -u2 -- 'Run this script yourself in an interactive terminal. Do not pipe a token.'
  exit 1
fi
dir="$HOME/Library/Application Support/Pixie Reader/test-1480800659451154554"
destination="$dir/bot-token"
if [[ ! -d "$dir" || -L "$dir" || $(/usr/bin/stat -f %u "$dir") != "$EUID" ]]; then
  print -u2 -- 'Missing or unsafe private test configuration directory.'
  exit 1
fi
chmod 700 "$dir"
if [[ -e "$destination" || -L "$destination" ]]; then
  print -u2 -- 'A credential already exists. Refusing to overwrite it.'
  exit 1
fi
tmp=''
token=''
trap 'unset token; [[ -z "$tmp" ]] || /bin/rm -f -- "$tmp"' EXIT
trap 'exit 130' INT TERM HUP
read -rs 'token?Paste the Pixie Reader bot token (hidden), then press Return: '
print
if [[ -z "$token" || "$token" == *[[:space:]]* ]]; then
  print -u2 -- 'Empty or whitespace-containing value rejected; nothing saved.'
  exit 1
fi
tmp=$(/usr/bin/mktemp "$dir/.token.XXXXXXXX")
# Shell builtin: the secret is not passed as an OS process argument.
print -rn -- "$token" > "$tmp"
unset token
chmod 600 "$tmp"
# Atomic no-overwrite publication, including against a concurrent invocation.
/bin/ln "$tmp" "$destination"
print -- 'Token saved in the private local test directory. No collection started.'
