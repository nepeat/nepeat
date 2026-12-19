#!/bin/sh
set -eu

settings="$1"
jq_bin="$2"
command="$3"

umask 077
mkdir -p "$(dirname "$settings")"
tmp="$(mktemp "$settings.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

if [ -s "$settings" ]; then
  input="$settings"
else
  input=/dev/null
fi

"$jq_bin" -se --arg cmd "$command" '
  (if length == 0 then {}
   elif length == 1 and (.[0] | type == "object") then .[0]
   else error("Antigravity settings must contain one JSON object") end) |
  .statusLine = ((.statusLine | objects // {}) + { type: "command", command: $cmd })
' "$input" > "$tmp"

if ! cmp -s "$tmp" "$settings"; then
  mv -f "$tmp" "$settings"
fi
