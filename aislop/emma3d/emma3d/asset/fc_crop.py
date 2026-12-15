"""A food-camera sighting as a pinhole image, through refine's own virtual crop (the one the registrations were solved
in), plus its camera as JSON for carriage_view.py (K, R, t world tile units -> crop camera, W, H).

  env/run base python -m emma3d.asset.fc_crop FRAME_ID OUT_PREFIX [--size 1200] [--check-mesh V.npy]
Writes OUT_PREFIX.png, OUT_PREFIX_cam.json and, with --check-mesh (canonical rest vertices, .npy), OUT_PREFIX_check.jpg
with the registered walk splat (green) and the mesh (red) projected on the crop.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from emma3d.asset import frame


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('fid'); ap.add_argument('out'); ap.add_argument('--size', type=int, default=1200)
    ap.add_argument('--check-mesh', default=None)
    a = ap.parse_args()
    from emma3d.refine.frames import make_crop
    regs = json.loads(frame.REG.read_text())
    reg = next(f for f in regs['frames'] if f['id'] == a.fid)
    idx = frame.ROOT / 'data/sets/foodcam/index.jsonl'
    row = next(json.loads(l) for l in idx.read_text().splitlines() if f'"{a.fid}"' in l)
    row['ts_ms'] = reg['ts_ms']
    c = make_crop(row, a.size)
    out = Path(a.out); out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out) + '.png', cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR))
    K, Vw = c['K'], c['Vw']
    Path(str(out) + '_cam.json').write_text(json.dumps(dict(K=K.tolist(), R=Vw[:3, :3].tolist(), t=Vw[:3, 3].tolist(),
                                                           W=a.size, H=a.size, pose=reg['pose'], id=a.fid), indent=1))
    if a.check_mesh:
        import torch
        from emma3d.refine.splat import load_ply
        sp = load_ply(frame.WALK / 'emma_walk_splat.ply', 'cpu')
        raw = sp.means.numpy()[torch.sigmoid(sp.opacity).numpy().ravel() > 0.5]
        M = frame.world_from_canon(reg['pose'])
        img = cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR)
        for P, col, k in ((frame.apply(frame.CANON_FROM_RAW, raw), (0, 255, 0), 40), (np.load(a.check_mesh), (0, 0, 255), 20)):
            X = frame.apply(M, P) @ Vw[:3, :3].T + Vw[:3, 3]
            u = X @ K.T
            for x, y in (u[:, :2] / u[:, 2:])[::k].astype(int):
                cv2.circle(img, (int(x), int(y)), 2, col, -1)
        cv2.imwrite(str(out) + '_check.jpg', img)


if __name__ == '__main__':
    main()
