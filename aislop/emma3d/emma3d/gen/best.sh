#!/usr/bin/env bash
# Regenerate data/out/gen/BEST/{walk,loaf} from the tracked recipe emma3d/gen/best_recipe.json:
# per entry, each stage is one generate run (12G memory scope + GPU lock): ReconViaGen structure (+coords.pt, mesh),
# then TRELLIS appearance on those coords; renders; then BEST/ copies + best.json. BEST/*_v1 are left alone.
#   aislop/emma3d/emma3d/gen/best.sh       (any cwd)
# Same seeds; xformers/spconv kernels are not bit-deterministic, so expect a close, not byte-identical, asset.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
SCOPE=(systemd-run --user --scope -p MemoryMax=12G -p MemorySwapMax=0 --)
for key in walk loaf; do
  n=$(env/run base python -m emma3d.gen.assemble --job "$key" --nstages)
  for ((s = 0; s < n; s++)); do
    jobs="data/out/gen/.best_${key}_$s.json"
    model=$(env/run base python -m emma3d.gen.assemble --job "$key" --stage "$s" --write-job "$jobs")
    lowvram=(); [ "$model" = rvg ] && lowvram=(--low-vram)
    "${SCOPE[@]}" flock data/gpu.lock env/run trellis python -m emma3d.gen.generate --model "$model" "${lowvram[@]}" --jobs "$jobs"
    out=$(env/run base python -c "import json;print(json.load(open('$jobs'))[0]['out'])")
    "${SCOPE[@]}" env/run trellis python -m emma3d.gen.render "$out"     # < 3 GB GPU, no lock
  done
done
env/run base python -m emma3d.gen.assemble
