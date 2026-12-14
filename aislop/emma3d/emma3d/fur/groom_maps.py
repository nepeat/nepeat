"""Bake the fur regions of emma3d.fur.body onto the rest mesh's UV layout as a paintable map (base venv).

The region rules live in the walk asset's body frame (tiles); the rest mesh is in the canonical frame (metres), related
by emma3d.asset.frame. Output, data/out/fur/groom/:
  groom_regions.png   UV-space region map, 1024^2, 8-bit grey: value = 20 * index into body.REGIONS + ['ear'] (255 =
                      unused UV space). Paint it to move region borders; groom.py reads it back through the UVs of any mesh.
  groom_regions_preview.png  the same in colour
  groom_regions.npz   per-vertex region and outward normal of emma_rest (for checks)

  env/run base python -m emma3d.fur.groom_maps
"""
from __future__ import annotations

import math

import cv2
import numpy as np
import torch
import trimesh

from emma3d.asset import frame as fr
from .body import REG, REGIONS, REGION_RULES, ROOT, heading

OUT = ROOT / 'data/out/fur/groom'
PAL = np.array([[150, 150, 150], [230, 60, 60], [250, 230, 0], [50, 110, 255], [60, 220, 60], [255, 130, 0],
                [200, 60, 230], [0, 220, 220], [255, 255, 255], [255, 160, 200]], np.uint8)


def main(res=1024):
    OUT.mkdir(parents=True, exist_ok=True)
    m = trimesh.load(ROOT / 'data/out/asset/emma_rest.obj', process=False, force='mesh')
    V = np.asarray(m.vertices); N = np.asarray(m.vertex_normals); F = np.asarray(m.faces)
    uv = np.asarray(m.visual.uv)
    s, phi = heading('walk')
    c, si = math.cos(phi), math.sin(phi)
    Rb = np.array([[c, si, 0], [-si, c, 0], [0, 0, 1.]])
    P = fr.apply(fr.MODEL_FROM_CANON, V) @ Rb.T * s          # body frame, tiles
    n = N @ Rb.T
    reg = REGION_RULES['walk'](torch.tensor(P, dtype=torch.float32), torch.tensor(n, dtype=torch.float32)).numpy()
    # ears get their own label (index 9, after body.REGIONS): same ellipsoid test as body._regions_walk's ear rule
    dh = np.linalg.norm((P - [0.30, 0.0, 0.34]) / [0.13, 0.12, 0.17], axis=1)
    reg[(dh < 1.4) & (P[:, 2] > 0.45) & (P[:, 0] > 0.2)] = len(REGIONS)
    names = REGIONS + ['ear']
    np.savez_compressed(OUT / 'groom_regions.npz', region=reg, normal=N, regions=np.array(names))
    img = np.full((res, res), 255, np.uint8)
    # per face: majority region of its corners; draw in UV space (v up -> image row = (1 - v) * res)
    fr_reg = np.array([np.bincount(reg[f], minlength=len(names)).argmax() for f in F])
    for k in np.argsort(fr_reg):  # deterministic overdraw order
        pts = np.stack([uv[F[k], 0] * res, (1 - uv[F[k], 1]) * res], 1).round().astype(np.int32)
        cv2.fillConvexPoly(img, pts, int(20 * fr_reg[k]))
    # bleed regions 8 px into unused space so bilinear / border lookups stay inside a region
    used = img != 255
    for _ in range(8):
        dil = cv2.dilate(np.where(used, img, 0).astype(np.uint8), np.ones((3, 3), np.uint8))
        grow = (~used) & (cv2.dilate(used.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
        img[grow] = dil[grow]; used = used | grow
    cv2.imwrite(str(OUT / 'groom_regions.png'), img)
    prev = np.where((img == 255)[..., None], 30, PAL[np.clip(img // 20, 0, len(PAL) - 1)])
    cv2.imwrite(str(OUT / 'groom_regions_preview.png'), cv2.cvtColor(prev.astype(np.uint8), cv2.COLOR_RGB2BGR))
    print({r: int((reg == i).sum()) for i, r in enumerate(names)})


if __name__ == '__main__':
    main()
