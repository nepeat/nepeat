#!/usr/bin/env bash
# Feed the bootrom>> monitor a CR-terminated 'j' once it starts polling.
# The subshell's stdout must BE the qemu stdin pipe.
set -euo pipefail
delay="${1:-75}"
( sleep "$delay"; printf 'j\r'; sleep 120 ) | timeout 180 ./run-qemu.sh --flash exploit/mtd0-monitor-poc.bin
