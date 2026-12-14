"""Held-out test for painted textures: each held-out sighting gets the rest mesh POSED to it by the rig
(emma3d.rig.pose), a silhouette warp of the real crop onto that posed mesh, and every texture is rendered on the same
posed mesh and scored against the same warped frame (per-frame gain fit; DINOv2 patch distance, PSNR, sharpness).

  env/run base python -m emma3d.paint.heldout --split data/out/paint/phase2/split.json --tex name=path.png ... --out <json>
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import project as pj

ROOT = Path(__file__).resolve().parents[2]
DEV = 'cuda'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', default=str(ROOT / 'data/out/asset/emma_rest_asset.glb'))
    ap.add_argument('--reg', default=str(ROOT / 'data/out/refine/best_walk'))
    ap.add_argument('--rig', default=str(ROOT / 'data/out/rig/emma_rig_canonical.npz'))
    ap.add_argument('--split', required=True)
    ap.add_argument('--tex', nargs='+', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--sheet', default=None)
    a = ap.parse_args()
    import nvdiffrast.torch as dr
    from emma3d.refine import register as rg
    from emma3d.refine.frames import index_rows
    from emma3d.refine.fuse import Dino
    from emma3d.refine.progressive import grad_energy, square_crop
    from emma3d.refine.splat import load_ply
    from emma3d.rig.pose import Posed
    reg = json.loads((Path(a.reg) / 'registrations.json').read_text())
    a0 = rg.prepare_asset(load_ply(reg['asset'])); s = reg['scale_tiles_per_unit']
    m, v, f, uv, _ = pj.load_mesh(a.mesh)
    v_model = (torch.tensor(v, device=DEV) - a0.offset) * s
    f_t, uv_t = torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
    ctx = dr.RasterizeCudaContext()
    texs = {}
    for t in a.tex:
        n, p = t.split('=', 1)
        texs[n] = torch.tensor(cv2.cvtColor(cv2.imread(p), cv2.COLOR_BGR2RGB), dtype=torch.float32, device=DEV) / 255
    rows = {r['id']: r for r in index_rows()}
    recs = {r['id']: r for r in reg['frames']}
    PO = Posed(a.rig)
    dino = Dino()
    ids = json.loads(Path(a.split).read_text())['heldout']
    res, tiles = [], []
    for fid in ids:
        if fid not in PO.rows:
            continue
        k = pj.Keyframe(recs[fid], rows[fid], v_model, f_t, ctx, v_world=torch.tensor(PO.vertices(fid, frame='world'), device=DEV))
        w = k.white(); k.img = (k.img * (w.mean() / w)).clamp(0, 1)
        rec = dict(id=fid, view=rows[fid].get('view'), trusted=bool(PO.quality(fid).get('trustworthy')), warp_iou=k.warp['iou_after'])
        row = [k.img]
        for n, tex in texs.items():
            rgb, cov = pj.render_tex(ctx, k, f_t, uv_t, tex)
            P_ = cov & k.mask & k.valid & (k.edge > 3)
            if P_.sum() < 500:
                continue
            g = ((rgb * k.img)[P_].sum(0) + 0.05) / ((rgb * rgb)[P_].sum(0) + 0.05)
            r = (rgb * g).clamp(0, 1)
            Pm = P_.float()[..., None]
            cover = F.avg_pool2d(square_crop(Pm, P_, 448, 0.0)[..., 0][None, None], 14)[0, 0].flatten() > 0.5
            fa, fb = dino.tokens(square_crop(r, P_, 448)), dino.tokens(square_crop(k.img, P_, 448))
            inner = P_ & (k.edge > 8)
            rec[n] = dict(dino=float((1 - (fa * fb).sum(-1))[cover].mean()),
                          psnr=10 * math.log10(1 / max(float(((r - k.img) ** 2).mean(-1)[P_].mean()), 1e-10)),
                          sharpness=grad_energy(r, inner) / max(grad_energy(k.img, inner), 1e-8))
            row.append(torch.where(cov[..., None], r, k.img * 0.25))
        res.append(rec)
        if a.sheet and len(tiles) < 8:
            tiles.append(np.concatenate([cv2.resize((x.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8), (384, 384), interpolation=cv2.INTER_AREA) for x in row], 1))
    summ = {}
    for n in texs:
        vals = [r[n] for r in res if n in r]
        summ[n] = {k_: float(np.mean([x[k_] for x in vals])) for k_ in ('dino', 'psnr', 'sharpness')}
        summ[n]['n'] = len(vals)
        base = list(texs)[0]
        summ[n]['frames_dino_better_than_' + base] = sum(r[n]['dino'] < r[base]['dino'] for r in res if n in r and base in r)
    Path(a.out).write_text(json.dumps(dict(textures=list(texs), summary=summ, frames=res), indent=1))
    if a.sheet and tiles:
        cv2.imwrite(a.sheet, cv2.cvtColor(np.concatenate(tiles, 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
    print(json.dumps(summ, indent=1))


if __name__ == '__main__':
    main()
