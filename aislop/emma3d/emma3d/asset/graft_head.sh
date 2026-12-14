#!/usr/bin/env bash
# Head graft, one command: emma3d/asset/graft_head.sh WORK [head_solid args: --head D --mesh F --landmarks F --scale-mult s
#   --pitch-deg p --offset dx dy dz] [-- graft args: --head-albedo PNG --eyes DIR --smooth N]
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
WORK="$1"; shift
A=(); B=()
while [ $# -gt 0 ]; do if [ "$1" = -- ]; then shift; B=("$@"); break; fi; A+=("$1"); shift; done
scope=(env XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 --)
cd "$ROOT"
mkdir -p "$WORK"
"${scope[@]}" env/blender emma3d/asset/rest_parts.py -- "$WORK/rest_parts.npz"
"${scope[@]}" env/run base python -m emma3d.asset.head_solid --out "$WORK" "${A[@]}"
"${scope[@]}" env/blender emma3d/asset/graft_head.py -- --work "$WORK" "${B[@]}"
