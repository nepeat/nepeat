#!/usr/bin/env bash
# One command: build data/out/asset/emma.blend + emma_rigged.glb from the current RIG / PAINT / FUR outputs, render the
# review set on the GPU (under data/gpu.lock) and encode the videos.   emma3d/asset/assemble.sh [render args, e.g. --spp 64]
# Earlier renders are moved aside to data/out/asset/renders_superseded/<time>/.
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
OUT="$ROOT/data/out/asset"
scope=(env XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 --)
"${scope[@]}" "$ROOT/env/blender" "$ROOT/emma3d/asset/assemble.py" -- build
rm -f "$OUT/emma.blend1"
if [ -d "$OUT/renders" ]; then mkdir -p "$OUT/renders_superseded"; mv "$OUT/renders" "$OUT/renders_superseded/$(date +%Y%m%d-%H%M%S)"; fi
"${scope[@]}" flock "$ROOT/data/gpu.lock" "$ROOT/env/blender" "$ROOT/emma3d/asset/assemble.py" -- render "$@"
R="$OUT/renders"
for d in "$R"/turntable_*_frames/; do
  [ -d "$d" ] || continue
  "$ROOT/env/run" - ffmpeg -y -loglevel error -framerate 24 -i "$d/f_%03d.png" -c:v libx264 -crf 17 -pix_fmt yuv420p "${d%_frames/}.mp4"
done
(cd "$ROOT" && "$ROOT/env/run" base python -m emma3d.asset.sheets "$R")
ls -la "$OUT" "$R"
