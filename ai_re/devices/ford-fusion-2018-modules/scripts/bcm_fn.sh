#!/usr/bin/env bash
# Print BCM functions from the decompiler dump: bcm_fn.sh c|asm addr...  (hex, no 0x)
O=$(cd "$(dirname "$0")/.." && pwd)/analysis/bcm; k=$1; shift
for a in "$@"; do
 if [ "$k" = c ]; then awk -v p="=== $(printf %08x "0x$a") " 'index($0,"=== ")==1{o=index($0,p)==1} o' "$O/all.c"
 else awk -v p="=== FUN_$(printf %08x "0x$a")" '/^=== /{o=($0==p)} o' "$O/all.asm"; fi; done
