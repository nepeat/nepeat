#!/bin/sh
set -eu
cd "$(dirname "$0")"
if command -v wasm-ld >/dev/null && [ -z "${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER:-}" ]; then
  export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER=wasm-ld
fi
cargo build --locked --release --lib --target wasm32-unknown-unknown
target=$(cargo metadata --no-deps --format-version 1 | python3 -c 'import json,sys;print(json.load(sys.stdin)["target_directory"])')
cp "$target/wasm32-unknown-unknown/release/hp9815.wasm" web/hp9815.wasm
