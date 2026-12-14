"""Real keyframe cameras for the groom renders (base venv): cameras at the full 640 px crop + the real crops.

  env/run base python -m emma3d.fur.groom_keys --ids <id> ... --out data/out/fur/groom/keys
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from emma3d.asset import frame as fr
from emma3d.refine.frames import index_rows, load_crop
from .body import ROOT


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ids', nargs='+', required=True)
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom/keys'))
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    _, regs = fr.registrations()
    rows = {r['id']: r for r in index_rows()}
    cams = []
    for i in a.ids:
        c = load_crop(rows[i])
        M = c['Vw'] @ fr.world_from_canon(regs[i]['pose'])
        cams.append(dict(id=i, view=regs[i]['view'], camera_from_canon=M.tolist(), K=np.asarray(c['K']).tolist(), W=640, H=640))
        cv2.imwrite(str(out / f'real_{i}.png'), cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR))
        cv2.imwrite(str(out / f'mask_{i}.png'), c['mask'])
    (out / 'cams.json').write_text(json.dumps(cams))
    print(len(cams), 'key cameras')


if __name__ == '__main__':
    main()
