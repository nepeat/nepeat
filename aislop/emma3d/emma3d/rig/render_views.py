"""Render the generated asset (splat) from a few known cameras, so AniMer+ can initialise the SMAL fit.

  env/run base python -m emma3d.rig.render_views --ply data/out/gen/BEST/walk/emma_walk_splat.ply --out data/out/rig/views
Writes <out>/<name>.png, and cams.json (viewmat world->camera OpenCV, K, box of the opaque render) in the asset's z-up frame.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch

from emma3d.refine.splat import load_ply, render, trellis_cam

# asset faces -y, so its left side is +x; trellis yaw 0 = camera on +y
VIEWS = {'left': np.pi / 2, 'right': -np.pi / 2, 'front_left': 3 * np.pi / 4, 'front_right': -3 * np.pi / 4,
         'rear_left': np.pi / 4, 'rear_right': -np.pi / 4}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ply', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--res', type=int, default=512)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    sp = load_ply(a.ply)
    cams = {}
    for name, yaw in VIEWS.items():
        V, K = trellis_cam(yaw, pitch=0.25, r=2.2, fov_deg=40, res=a.res)
        with torch.no_grad():
            rgb, alpha, _ = render(sp, V, K, a.res, a.res, bg=[0.55, 0.55, 0.55])
        img = (rgb.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)
        cv2.imwrite(str(out / f'{name}.png'), cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
        ys, xs = np.nonzero(alpha.cpu().numpy() > 0.5)
        cams[name] = dict(V=V.cpu().numpy().tolist(), K=K.cpu().numpy().tolist(),
                          box=[float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())])
    (out / 'cams.json').write_text(json.dumps(cams, indent=1))
    print('wrote', len(cams), 'views to', out)


if __name__ == '__main__':
    main()
