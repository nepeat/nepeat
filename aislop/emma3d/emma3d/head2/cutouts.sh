#!/usr/bin/env bash
# Matte every head-view pick (one rembg process per image: onnxruntime CPU memory grows with each new image size).
#   emma3d/head2/cutouts.sh [picks.json] [outdir]
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"; cd "$ROOT"
PICKS="${1:-emma3d/head2/picks.json}"; OUT="${2:-data/sets/head2/v1}"
for n in $(env/run base python -c "import json,sys; print(' '.join(json.load(open(sys.argv[1]))))" "$PICKS"); do
  [ -f "$OUT/$n.png" ] && continue
  XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 -- \
    env U2NET_HOME="$ROOT/data/weights/rembg" env/run trellis python -m emma3d.head.cutout --picks "$PICKS" --out "$OUT" --only "$n"
done
