#!/usr/bin/env bash
set -eu
read -rp 'Production Worker URL: ' url
read -rp 'Owner IDs (comma separated): ' OWNERS
export OWNERS
read -rsp 'Bot token (hidden): ' BOT_TOKEN
printf '\n'
export BOT_TOKEN
node scripts/webhook.mjs "$url"
