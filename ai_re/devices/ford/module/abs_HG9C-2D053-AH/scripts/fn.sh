#!/usr/bin/env bash
# Print a decompiled function: fn.sh addr...  (hex, no 0x; reads ../analysis/all.c)
O=${OUT:-$(cd "$(dirname "$0")/.." && pwd)/analysis}
for a in "$@"; do awk -v p="=== $(printf %08x "0x$a") " 'index($0,"=== ")==1{o=index($0,p)==1} o' "$O/all.c"; done
