#!/usr/bin/env bash
set -euo pipefail

device_dir=$(cd -- "$(dirname -- "$0")" && pwd)
qemu="$device_dir/.build/qemu-src/build/qemu-system-aarch64"
machine=as5114
flash="$device_dir/dumps/spi-mtd0-uboot.bin"
qemu_args=()

while [[ $# -gt 0 ]]; do
    case "$1" in
        --blank-kak) machine+=,blank-kak=on ;;
        --strap-compat) machine+=,strap-compat=on ;;
        --trace-timer) machine+=,trace-timer=on ;;
        --insecure-latch) machine+=,insecure-latch=on ;;
        --trace-mmio) qemu_args+=(-d unimp) ;;
        --full-flash) flash="$device_dir/dumps/spi-full-16MiB-private.bin" ;;
        --flash) flash="$2"; shift ;;
        --kak-digest) machine+=,kak-digest="$2"; shift ;;
        *) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
    esac
    shift
done

if [[ ! -x "$qemu" ]]; then
    "$device_dir/build-qemu.sh"
fi

exec "$qemu" -M "$machine" -cpu cortex-a72 -display none \
    "${qemu_args[@]}" \
    -serial stdio -monitor none \
    -device "loader,file=$device_dir/dumps/ap806-bootrom.bin,addr=0xffff0000,force-raw=on,cpu-num=0" \
    -device "loader,file=$flash,addr=0xf8000000,force-raw=on"
