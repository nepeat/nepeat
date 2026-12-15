#!/usr/bin/env bash
# Round-1 head2 generations from emma3d/head2/sets.json: TRELLIS multi-image jobs in one process, ReconViaGen one job per
# process (low-vram), each under the GPU lock and a memory-capped scope; then 8-azimuth renders + sheet per run.
#   emma3d/head2/gen.sh [trellis|rvg|render|all]
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"; cd "$ROOT"
what="${1:-all}"
scope=(env XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=12G -p MemorySwapMax=0 --)
lock=(flock "$ROOT/data/gpu.lock")
S=emma3d/head2/sets.json
if [[ $what == trellis || $what == all ]]; then
  env/run base python -c "import json; json.dump(json.load(open('$S'))['trellis_jobs'], open('data/out/head2/trellis_jobs.json','w'))"
  "${lock[@]}" "${scope[@]}" env/run trellis python -m emma3d.gen.generate --model trellis --jobs data/out/head2/trellis_jobs.json
fi
if [[ $what == rvg || $what == all ]]; then
  env/run base python -c "
import json; S=json.load(open('$S'))
for j in S['rvg_jobs']: print(j['out'], j['seed'], ' '.join(S['tiles']+n+'.png' for n in S['sets'][j['set']]))" |
  while read -r out seed imgs; do
    [ -f "$out/mesh.glb" ] && continue
    "${lock[@]}" "${scope[@]}" env/run trellis python -m emma3d.gen.generate --model rvg --low-vram --seed "$seed" --out "$out" $imgs
  done
fi
if [[ $what == render || $what == all ]]; then
  for d in data/out/head2/runs/*/; do
    [ -f "$d/sheet.jpg" ] || "${scope[@]}" env/run trellis python -m emma3d.gen.render "$d"
  done
fi
