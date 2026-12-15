#!/usr/bin/env bash
# Neck v4 junction rebuild, one command: emma3d/asset/neck_v4.sh SRC.blend WORK OUT.blend [--planes JSON]
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
SRC="$1"; WORK="$2"; OUT="$3"; shift 3
scope=(env XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 --)
cd "$ROOT"
mkdir -p "$WORK"
"${scope[@]}" env/blender emma3d/asset/neck_v4.py -- cut --src "$SRC" --work "$WORK" "$@"
"${scope[@]}" env/run base python -m emma3d.asset.neck_v4_solid --work "$WORK"
"${scope[@]}" env/blender emma3d/asset/neck_v4.py -- stitch --src "$SRC" --work "$WORK" --out "$OUT" ${STITCH_ARGS:-}
