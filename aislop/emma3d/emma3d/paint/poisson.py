"""Seam removal for the region-painted texture: a screened Poisson (gradient-domain) solve in UV space.

  env/run base python -m emma3d.paint.poisson [--dir data/out/paint]

Keeps every region's interior gradients (from its own keyframe), asks for NO step across region borders and across UV
island seams (texels on two islands that are the same surface point, matched in 3D), and solves for a smooth correction
d with a weak pull to zero (screening length --length texels) so absolute colours stay put away from borders. Her face
region gets a strong pull (unchanged). Before the solve: isolated specks (far from a 7x7 median) are replaced.
Reads albedo_4k_unblended.png + region_index.npy (written by regions.py), writes albedo_4k.png, emma_textured.glb,
close-ups (real | blended | unblended at the keyframe camera) and the turntable.
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
from pathlib import Path

import cv2
import numpy as np
import torch

from . import project as pj

ROOT = Path(__file__).resolve().parents[2]
DEV = 'cuda'
FACE = 5  # regions.NAMES index of 'face'


def island_seam_pairs(P, chart, max_mult=2.5):
    """Pairs of chart-boundary texels on different UV islands that are the same surface point (3D nearest neighbours)."""
    from scipy.spatial import cKDTree
    m8 = chart.astype(np.uint8)
    n_isl, isl = cv2.connectedComponents(m8, connectivity=4)
    border = m8 & (cv2.erode(m8, np.ones((3, 3), np.uint8)) == 0)
    ys, xs = np.nonzero(border)
    pts = P[ys, xs]
    lab = isl[ys, xs]
    tree = cKDTree(pts)
    d1, _ = tree.query(pts, k=2)
    step = float(np.median(d1[:, 1]))
    dd, ii = tree.query(pts, k=8, distance_upper_bound=max_mult * step)
    a, b = [], []
    for k in range(1, 8):
        ok = np.isfinite(dd[:, k]) & (ii[:, k] < len(pts))
        jj = np.where(ok, ii[:, k], 0)
        ok &= lab[jj] != lab
        a.append(np.nonzero(ok)[0]); b.append(jj[ok])
    a, b = np.concatenate(a), np.concatenate(b)
    return (ys[a], xs[a]), (ys[b], xs[b]), n_isl - 1, step


def solve(f, reg, chart, seam, length=150.0, face_pull=1.0, iters=1500):
    """f (H,W,3) float, reg (H,W) region ids, chart (H,W) bool, seam: ((ys,xs),(ys,xs)). Returns blended (H,W,3)."""
    H, W = chart.shape
    idx = -np.ones((H, W), np.int64); n = int(chart.sum()); idx[chart] = np.arange(n)
    I, J, T = [], [], []
    for dy, dx in ((0, 1), (1, 0)):
        a = chart[:H - dy, :W - dx] & chart[dy:, dx:]
        ia, ib = idx[:H - dy, :W - dx][a], idx[dy:, dx:][a]
        border = reg[:H - dy, :W - dx][a] != reg[dy:, dx:][a]
        I.append(ia); J.append(ib); T.append(border)
    (sy, sx), (ty, tx) = seam
    I.append(idx[sy, sx]); J.append(idx[ty, tx]); T.append(np.ones(len(sy), bool))
    I = torch.tensor(np.concatenate(I), device=DEV); J = torch.tensor(np.concatenate(J), device=DEV)
    step_edge = torch.tensor(np.concatenate(T), device=DEV)
    fv = torch.tensor(f[chart], device=DEV)                           # (n,3)
    # target for d_j - d_i: 0 inside a region (keep gradients); -(f_j - f_i) across borders / seams (remove the step)
    t = torch.where(step_edge[:, None], -(fv[J] - fv[I]), torch.zeros(len(I), 3, device=DEV))
    lam = torch.full((n,), 1.0 / length ** 2, device=DEV)
    lam[torch.tensor(reg[chart] == FACE, device=DEV)] = face_pull
    deg = torch.zeros(n, device=DEV).index_add_(0, I, torch.ones(len(I), device=DEV)).index_add_(0, J, torch.ones(len(J), device=DEV))
    def A(x):
        y = lam[:, None] * x + deg[:, None] * x
        y.index_add_(0, I, -x[J]); y.index_add_(0, J, -x[I])
        return y
    b = torch.zeros(n, 3, device=DEV).index_add_(0, J, t).index_add_(0, I, -t)
    Minv = 1.0 / (lam + deg)[:, None]
    x = torch.zeros_like(b); r = b - A(x); z = Minv * r; p = z.clone(); rz = (r * z).sum(0)
    for it in range(iters):
        Ap = A(p); al = rz / (p * Ap).sum(0).clamp_min(1e-20)
        x += al * p; r -= al * Ap
        z = Minv * r; rz2 = (r * z).sum(0)
        p = z + (rz2 / rz.clamp_min(1e-20)) * p; rz = rz2
    res = float(r.norm() / b.norm().clamp_min(1e-12))
    out = f.copy()
    out[chart] = np.clip(f[chart] + x.cpu().numpy(), 0, 1)
    return out, res, int(step_edge.sum())


def despeckle(f, reg, chart, thr=0.18):
    """Replace isolated texels far from their 7x7 median (not on the face)."""
    u8 = (f * 255).astype(np.uint8)
    med = np.stack([cv2.medianBlur(u8[..., c], 7) for c in range(3)], -1).astype(np.float32) / 255
    lum = lambda x: x @ np.array([0.299, 0.587, 0.114], np.float32)
    bad = chart & (np.abs(lum(f) - lum(med)) > thr) & (reg != FACE)
    g = f.copy(); g[bad] = med[bad]
    return g, int(bad.sum())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', default=str(ROOT / 'data/out/paint'))
    ap.add_argument('--mesh', default=str(ROOT / 'data/out/asset/emma_rest_asset.glb'))
    ap.add_argument('--export-mesh', default=str(ROOT / 'data/out/asset/emma_rest.glb'))
    ap.add_argument('--gen-albedo', default=str(ROOT / 'data/out/asset/albedo_generated_4k.png'))
    ap.add_argument('--reg', default=str(ROOT / 'data/out/refine/best_walk'))
    ap.add_argument('--length', type=float, default=150.0)
    a = ap.parse_args()
    import nvdiffrast.torch as dr
    from emma3d.refine import register as rg
    from emma3d.refine.splat import load_ply
    d = Path(a.dir)
    f = cv2.cvtColor(cv2.imread(str(d / 'albedo_4k_unblended.png')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    reg = np.load(d / 'region_index.npy').astype(np.int64)
    m, v, faces, uv, _ = pj.load_mesh(a.mesh)
    ctx = dr.RasterizeCudaContext()
    R = f.shape[0]
    P, _, chart_t = pj.uv_atlas(ctx, torch.tensor(v, device=DEV), torch.tensor(faces, device=DEV), torch.tensor(uv, device=DEV), R)
    chart = chart_t.cpu().numpy() & (reg != 255)
    seam = island_seam_pairs(P.cpu().numpy(), chart)
    print(f'{seam[2]} UV islands, {len(seam[0][0])} cross-island seam pairs (3D step {seam[3]:.4f})', flush=True)
    f2, nsp = despeckle(f, reg, chart)
    out, res, nb = solve(f2, reg, chart, seam[:2], a.length)
    print(f'despeckled {nsp} texels; {nb} border / seam edges; CG relative residual {res:.2e}', flush=True)
    out_full = np.where(chart[..., None], out, pj.push_pull(torch.tensor(out, device=DEV), torch.tensor(chart, dtype=torch.float32, device=DEV)).cpu().numpy())
    a8 = (np.clip(out_full, 0, 1) * 255).round().astype(np.uint8)
    cv2.imwrite(str(d / 'albedo_4k.png'), cv2.cvtColor(a8, cv2.COLOR_RGB2BGR))
    from PIL import Image
    import trimesh
    em = trimesh.load(a.export_mesh, force='mesh', process=False)
    em.visual.material.baseColorTexture = Image.fromarray(a8)
    em.export(str(d / 'emma_textured.glb'))
    # close-ups at each conditioning keyframe (rigid placement, as painted): real | blended | unblended
    from emma3d.refine.frames import index_rows
    from emma3d.refine.fuse import generator_input_ids
    regj = json.loads((Path(a.reg) / 'registrations.json').read_text())
    a0 = rg.prepare_asset(load_ply(regj['asset']))
    v_model = (torch.tensor(v, device=DEV) - a0.offset) * regj['scale_tiles_per_unit']
    f_t, uv_t = torch.tensor(faces, device=DEV), torch.tensor(uv, device=DEV)
    rows = {r['id']: r for r in index_rows()}
    gin = generator_input_ids(regj['asset'])
    tb = torch.tensor(a8, dtype=torch.float32, device=DEV) / 255
    tu = torch.tensor(f, device=DEV)
    (d / 'closeups').mkdir(exist_ok=True)
    for rec in [r for r in regj['frames'] if r['id'] in gin]:
        k = pj.Keyframe(rec, rows[rec['id']], v_model, f_t, ctx)
        w = k.white(); k.img = (k.img * (w.mean() / w)).clamp(0, 1)
        tiles = [k.img]
        for t in (tb, tu):
            rgb, cov = pj.render_tex(ctx, k, f_t, uv_t, t)
            P_ = cov & k.mask
            g = ((rgb * k.img)[P_].sum(0) + 0.05) / ((rgb * rgb)[P_].sum(0) + 0.05)
            tiles.append(torch.where(cov[..., None], (rgb * g).clamp(0, 1), k.img * 0.25))
        tile = (np.concatenate([x.cpu().numpy() for x in tiles], 1).clip(0, 1) * 255).astype(np.uint8)
        for x0, txt in ((0, 'real (warped, white-balanced)'), (pj.CROP, 'painted, Poisson-blended'), (2 * pj.CROP, 'painted, unblended')):
            cv2.putText(tile, txt, (x0 + 12, 36), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 0), 2)
        cv2.imwrite(str(d / 'closeups' / f"{rec['id']}.jpg"), cv2.cvtColor(tile, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    gen = torch.tensor(cv2.cvtColor(cv2.imread(a.gen_albedo), cv2.COLOR_BGR2RGB), dtype=torch.float32, device=DEV) / 255
    pj.turntable(d, ctx, torch.tensor(v, device=DEV), f_t, uv_t, tb, gen)
    (d / 'poisson.json').write_text(json.dumps(dict(length=a.length, islands=seam[2], seam_pairs=len(seam[0][0]),
                                                    despeckled=nsp, border_edges=nb, cg_residual=res), indent=1))
    print('done', flush=True)


if __name__ == '__main__':
    main()
