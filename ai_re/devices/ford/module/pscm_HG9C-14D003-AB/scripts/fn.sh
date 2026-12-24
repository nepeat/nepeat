#!/usr/bin/env bash
# Print one function from the decompiler dump: fn.sh c|asm addr...  (hex, no 0x)
# Reads ../analysis (override with OUT=<dir>).
O=${OUT:-$(cd "$(dirname "$0")/.." && pwd)/analysis}
k=$1; shift
for a in "$@"; do
 if [ "$k" = c ]; then awk -v p="=== $(printf %08x "0x$a") " 'index($0,"=== ")==1{o=index($0,p)==1} o' "$O/all.c"
 else awk -v p="=== FUN_$(printf %08x "0x$a")" '/^=== /{o=($0==p)} o' "$O/all.asm"; fi; done
