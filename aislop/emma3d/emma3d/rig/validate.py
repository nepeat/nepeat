"""Independent check of the posed fits: does the posed asset's TEXTURE line up with the real photo better than the
rigid placement? The pose fit only ever saw silhouettes, so colour/pattern agreement is evidence it did not just
contort limbs to fill the outline.

  env/run base python -m emma3d.rig.validate      -> data/out/rig/validate.json, data/out/rig/validate_sheet.jpg
Metric per frame, on pixels inside both her mask and the render (valid crop pixels), 320 px:
  photo = mean |affine-colour-mapped render - photo| (lower better); grad = correlation of grey-level gradients (higher better).
"""
from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
import torch
import trimesh

from emma3d.refine.frames import index_rows, load_crop
from emma3d.refine.register import affine_fit
from .pose import Posed, OUT, to_world
from .fit_poses import raster

ROOT = Path(__file__).resolve().parents[2]


def textured(rig_mesh_path):
    m = trimesh.load(rig_mesh_path, force='mesh', process=False)
    uv = np.asarray(m.visual.uv, np.float32)
    img = np.asarray(m.visual.material.baseColorTexture.convert('RGB'), np.float32) / 255
    return torch.tensor(uv), torch.tensor(img)


def render_tex(ctx, vc, faces, uv, tex, K, res):
    import nvdiffrast.torch as dr
    a, rast = raster(ctx, vc[None], faces, K[None], res)
    fi = faces.int().contiguous()
    t, _ = dr.interpolate(uv[None], rast, fi)
    t = torch.stack([t[..., 0], 1 - t[..., 1]], -1)  # trimesh uv: v up; texture rows top-down
    col = dr.texture(tex[None].contiguous(), t.contiguous(), filter_mode='linear')[0]
    return col, a[0]


def grad_corr(x, y, m):
    def g(z):
        gx = cv2.Sobel(z, cv2.CV_32F, 1, 0)
        gy = cv2.Sobel(z, cv2.CV_32F, 0, 1)
        return np.concatenate([gx[m], gy[m]])
    a, b = g(x), g(y)
    a, b = a - a.mean(), b - b.mean()
    return float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9))


def main():
    import nvdiffrast.torch as dr
    P = Posed(OUT / 'emma_rig.npz')  # the generated walk mesh carries the texture this check samples
    rig, dev = P.rig, P.dev
    ctx = dr.RasterizeCudaContext()
    uv, tex = textured(json.loads((OUT / 'poses.jsonl').read_text().splitlines()[0]).get('mesh') or str(ROOT / 'data/out/gen/BEST/walk/emma_walk_mesh.glb'))
    uv, tex = uv.to(dev), tex.to(dev)
    rows = {r['id']: r for r in index_rows()}
    res = 320
    out, tiles = {}, []
    for k, fid in enumerate(P.ids):
        r = P.rows[fid]
        c = load_crop(rows[fid], 640)
        K = torch.tensor(r['K'], dtype=torch.float32, device=dev)
        K[:2] *= res / r['K_res']
        Vw = torch.tensor(r['Vw'], dtype=torch.float32, device=dev)
        img = cv2.resize(c['img'], (res, res), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
        mask = cv2.resize(c['mask'], (res, res)) > 127
        valid = cv2.resize(c['valid'].astype(np.uint8), (res, res), interpolation=cv2.INTER_NEAREST) > 0
        res_f = {}
        rend = {}
        for name, R in [('rigid', rig.R_bind[None]), ('posed', P.rotations(fid))]:
            p = torch.tensor([r['p']], device=dev) if name == 'posed' else None
            if name == 'rigid':
                reg = json.loads((ROOT / 'data/out/refine/best_walk/registrations.json').read_text())
                p0 = next(f['pose'] for f in reg['frames'] if f['id'] == fid)
                p = torch.tensor([p0], device=dev)
            with torch.no_grad():
                w = to_world(P.skin_asset(R), p, P.s, P.off)[0]
                vc = w @ Vw[:3, :3].T + Vw[:3, 3]
                col, a = render_tex(ctx, vc, rig.faces, uv, tex, K, res)
            col, a = col.cpu().numpy(), a.cpu().numpy() > 0.5
            both = a & mask & valid
            if both.sum() < 200:
                res_f[name] = None
                continue
            A = affine_fit(torch.tensor(col[both][None]), torch.tensor(img[both][None]), torch.ones(1, int(both.sum())))[0].numpy()
            mapped = np.concatenate([col, np.ones_like(col[..., :1])], -1) @ A
            photo = float(np.abs(mapped[both] - img[both]).mean())
            gc = grad_corr(cv2.cvtColor(np.clip(mapped, 0, 1).astype(np.float32), cv2.COLOR_RGB2GRAY),
                           cv2.cvtColor(img, cv2.COLOR_RGB2GRAY), both)
            res_f[name] = dict(photo=photo, grad=gc)
            rend[name] = np.where(a[..., None], np.clip(mapped, 0, 1), img * 0.3)
        out[fid] = res_f
        if k % 12 == 0 and len(rend) == 2 and len(tiles) < 8:
            tiles.append(np.concatenate([img, rend['rigid'], rend['posed']], 1))
    ok = [v for v in out.values() if v.get('rigid') and v.get('posed')]
    trust = [P.rows[f]['quality']['trustworthy'] for f, v in out.items() if v.get('rigid') and v.get('posed')]
    summ = dict(n=len(ok),
                photo_rigid=float(np.median([v['rigid']['photo'] for v in ok])),
                photo_posed=float(np.median([v['posed']['photo'] for v in ok])),
                frac_photo_better=float(np.mean([v['posed']['photo'] < v['rigid']['photo'] for v in ok])),
                grad_rigid=float(np.median([v['rigid']['grad'] for v in ok])),
                grad_posed=float(np.median([v['posed']['grad'] for v in ok])),
                frac_grad_better=float(np.mean([v['posed']['grad'] > v['rigid']['grad'] for v in ok])),
                frac_photo_better_trusted=float(np.mean([v['posed']['photo'] < v['rigid']['photo'] for v, t in zip(ok, trust) if t])))
    (OUT / 'validate.json').write_text(json.dumps(dict(summary=summ, frames=out), indent=1))
    cv2.imwrite(str(OUT / 'validate_sheet.jpg'), cv2.cvtColor((np.concatenate(tiles, 0) * 255).astype(np.uint8), cv2.COLOR_RGB2BGR))
    print(json.dumps(summ, indent=1))


if __name__ == '__main__':
    main()
