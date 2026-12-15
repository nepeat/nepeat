#!/usr/bin/env bash
# Graft v4.5, one command: emma3d/asset/graft_v4.sh WORK OUT.blend [graft_v4.py args...]
#   prep (graft_v4.py: body without the v4.4 head, the placed head_v4b with eye openings and eyes, planes) ->
#   neck_v4.py cut --no-pockets -> neck_v4_solid -> neck_v4.py stitch (STITCH_ARGS adds to the defaults below) ->
#   throat_v4.py (throat set back under the jaw, chest prow; THROAT_ARGS; THROAT=0 skips)
# For the corrected body: SRC=data/out/asset_v4/emma_rest_v44b.blend (emma3d/asset/body_v4.py).
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
WORK="$1"; OUT="$2"; shift 2
SRC=${SRC:-data/out/asset_v4/emma_rest_v44.blend}
HEADDIR=${HEADDIR:-data/out/paint/head2/head_v4b}
scope=(env XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 --)
cd "$ROOT"
mkdir -p "$WORK"
"${scope[@]}" env/blender emma3d/asset/graft_v4.py -- --src "$SRC" --head "$HEADDIR" --work "$WORK" "$@"
"${scope[@]}" env/blender emma3d/asset/neck_v4.py -- cut --src "$WORK/pre.blend" --work "$WORK" --planes "$WORK/planes.json" --no-pockets
"${scope[@]}" env/run base python -m emma3d.asset.neck_v4_solid --work "$WORK"
"${scope[@]}" env/blender emma3d/asset/neck_v4.py -- stitch --src "$WORK/pre.blend" --work "$WORK" --out "$OUT" \
    --fair-pb-mm 30 --fair-ph-mm 18 --fair-pj-mm 8 --body-fair-skip-head --no-pockets ${STITCH_ARGS:-}
if [ "${THROAT:-1}" != 0 ]; then
  "${scope[@]}" env/blender emma3d/asset/throat_v4.py -- --rest "$OUT" --out "$OUT" --report "$WORK/throat.json" ${THROAT_ARGS:-}
fi
