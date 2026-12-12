#!/usr/bin/env bash
# Exercise the bootrom>> monitor's h (help) and r (read) commands under QEMU.
set -euo pipefail
( sleep 75; printf 'h\r'; sleep 8; printf 'r 0xffe1c000\r'; sleep 90 ) \
  | timeout 180 ./run-qemu.sh --flash exploit/mtd0-monitor-poc.bin
