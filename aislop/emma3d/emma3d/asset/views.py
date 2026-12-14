"""8-azimuth check sheet: the splat (gsplat, asset frame) beside the rest mesh (Blender, canonical frame) from the same
cameras, i.e. TRELLIS' orbit cameras mapped through asset_to_canonical.

  env/run base python -m emma3d.asset.views prep  [--out data/out/asset/views]   # cams.json + splat renders
  env/blender emma3d/asset/render_views.py -- --blend data/out/asset/emma_rest.blend --cams data/out/asset/views/cams.json --out data/out/asset/views --mode albedo
  env/blender emma3d/asset/render_views.py -- ... --mode lit
  env/run base python -m emma3d.asset.views sheet [--out data/out/asset/views]  # -> views_sheet.jpg
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np

from emma3d.asset import frame as fr

AZ = list(range(0, 360, 45))
PITCH, R, FOV, RES = 0.25, 2.0, 40.0, 512


def prep(out):
    import torch
    from emma3d.refine.splat import load_ply, render, trellis_cam
    sp = load_ply(fr.WALK / 'emma_walk_splat.ply')
    cams = []
    for az in AZ:
        V, K = trellis_cam(math.radians(az), PITCH, R, FOV, RES)
        rgb, alpha, _ = render(sp, V, K, RES, RES, bg=[1, 1, 1])
        cv2.imwrite(str(out / f'az{az:03d}_splat.png'), cv2.cvtColor((rgb.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8), cv2.COLOR_RGB2BGR))
        cam_from_raw = V.cpu().double().numpy()
        world_from_cam = fr.CANON_FROM_RAW @ np.linalg.inv(cam_from_raw)   # canonical <- camera (OpenCV axes)
        cams.append(dict(name=f'az{az:03d}', world_from_cam_cv=world_from_cam.tolist()))
    (out / 'cams.json').write_text(json.dumps(dict(fov_deg=FOV, cams=cams), indent=1))


def sheet(out):
    def load(p):
        im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
        if im.shape[2] == 4:
            a = im[..., 3:] / 255.0
            im = (im[..., :3] * a + 255 * (1 - a)).astype(np.uint8)
        return im
    rows = []
    for kind in ['splat', 'albedo', 'lit']:
        ims = [load(out / f'az{az:03d}_{kind}.png') for az in AZ]
        for im, az in zip(ims, AZ):
            cv2.putText(im, f'{kind} az {az}', (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 2)
        rows.append(np.concatenate(ims, 1))
    g = np.concatenate(rows, 0)
    cv2.imwrite(str(out.parent / 'views_sheet.jpg'), cv2.resize(g, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA),
                [cv2.IMWRITE_JPEG_QUALITY, 90])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('step', choices=['prep', 'sheet'])
    ap.add_argument('--out', default=str(fr.ASSET / 'views'))
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    prep(out) if a.step == 'prep' else sheet(out)


if __name__ == '__main__':
    main()
