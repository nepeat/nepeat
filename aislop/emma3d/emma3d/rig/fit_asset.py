"""Fit SMAL (pose + shape + similarity) to the generated asset mesh in 3D, initialised by AniMer+ on renders of it.

  env/run base python -m emma3d.rig.fit_asset [--mesh data/out/gen/BEST/walk/emma_walk_mesh.glb] [--out data/out/rig]
Writes <out>/fit.npz: betas (41,), R (35,3,3) local rotations (joint 0 includes the model->asset rotation),
scale s, translation t: asset_point = s * SMAL(betas, R) + t, in the asset's z-up frame (glb (x,y,z) -> (x,-z,y)).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
import trimesh

from .smal import SMAL, aa_to_mat, sixd_to_mat

ROOT = Path(__file__).resolve().parents[2]
GLB_TO_ZUP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)  # (x,y,z)_glb -> (x,-z,y)


def load_asset_mesh(path):
    """Mesh in the asset's z-up frame (the splat's in-memory frame). glb files are y-up; obj/npz assumed z-up."""
    m = trimesh.load(str(path), force='mesh', process=False)
    v = np.asarray(m.vertices, np.float64)
    if str(path).endswith(('.glb', '.gltf')):
        v = v @ GLB_TO_ZUP.T
    return trimesh.Trimesh(v, np.asarray(m.faces), process=False), m


def chamfer(a, b, chunk=4096):
    """nearest distances a->b and b->a; a (N,3), b (M,3)."""
    def one(x, y):
        out = []
        for i in range(0, x.shape[0], chunk):
            out.append(torch.cdist(x[i:i + chunk], y).min(1).values)
        return torch.cat(out)
    return one(a, b), one(b, a)


def fit(smal: SMAL, pts, R0, betas0, iters=600, log=print):
    """pts (P,3) asset surface samples. R0 (35,3,3) init rotations (joint 0 already in the asset frame)."""
    dev = pts.device
    centre = pts.mean(0)
    with torch.no_grad():
        v0, _, _ = smal.forward(betas0, R0[None], pose_blend=False)
        s0 = ((pts - centre).norm(dim=1).pow(2).mean() / (v0[0] - v0[0].mean(0)).norm(dim=1).pow(2).mean()).sqrt()
        t0 = centre - s0 * v0[0].mean(0)
    d_rot = torch.zeros(35, 3, device=dev, requires_grad=True)
    betas = betas0.clone().requires_grad_(True)
    t = t0.clone().requires_grad_(True)
    logs = torch.log(s0).clone().requires_grad_(True)
    opt = torch.optim.Adam([{'params': [d_rot], 'lr': 0.02}, {'params': [betas], 'lr': 0.02},
                            {'params': [t, logs], 'lr': 0.005}])
    for it in range(iters):
        R = R0 @ aa_to_mat(d_rot)
        v, _, _ = smal.forward(betas, R[None], pose_blend=True)
        v = torch.exp(logs) * v[0] + t
        d_ab, d_ba = chamfer(v, pts)
        # L1 on nearest distances (asset units: nose to tail tip ~1.0)
        l_ch = d_ab.mean() + d_ba.mean()
        l_reg = 1e-3 * (d_rot[1:] ** 2).sum() + 1e-3 * ((betas - betas0) ** 2).sum()
        loss = l_ch + l_reg
        opt.zero_grad()
        loss.backward()
        opt.step()
        if it % 150 == 0 or it == iters - 1:
            log(f'  it {it:4d} chamfer {l_ch.item():.4f} (smal->asset {d_ab.mean().item():.4f}, '
                f'asset->smal {d_ba.mean().item():.4f}, p95 {d_ba.quantile(0.95).item():.4f}) s {torch.exp(logs).item():.3f}')
    with torch.no_grad():
        R = R0 @ aa_to_mat(d_rot)
    return dict(betas=betas.detach(), R=R.detach(), s=torch.exp(logs).detach(), t=t.detach(), loss=float(l_ch))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', default=str(ROOT / 'data/out/gen/BEST/walk/emma_walk_mesh.glb'))
    ap.add_argument('--views', default=str(ROOT / 'data/out/rig/views'))
    ap.add_argument('--out', default=str(ROOT / 'data/out/rig'))
    ap.add_argument('--iters', type=int, default=600)
    a = ap.parse_args()
    dev = 'cuda'
    smal = SMAL(dev)
    mesh, _ = load_asset_mesh(a.mesh)
    pts_np, _ = trimesh.sample.sample_surface_even(mesh, 20000, seed=0)
    pts = torch.tensor(pts_np, dtype=torch.float32, device=dev)
    cams = json.loads((Path(a.views) / 'cams.json').read_text())
    z = np.load(Path(a.views) / 'animer.npz')
    results = []
    for i, name in enumerate(z['ids']):
        V = torch.tensor(cams[str(name)]['V'], dtype=torch.float32, device=dev)
        go = torch.tensor(z['global_orient'][i], dtype=torch.float32, device=dev)
        R0 = torch.cat([(V[:3, :3].T @ go)[None], torch.tensor(z['pose'][i], dtype=torch.float32, device=dev)])
        b0 = torch.tensor(z['betas'][i], dtype=torch.float32, device=dev)
        print(f'init from AniMer+ on view {name}')
        r = fit(smal, pts, R0, b0, a.iters)
        r['view'] = str(name)
        results.append(r)
    best = min(results, key=lambda r: r['loss'])
    print('losses', {r['view']: round(r['loss'], 4) for r in results}, '-> best', best['view'])
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    np.savez(out / 'fit.npz', betas=best['betas'].cpu().numpy(), R=best['R'].cpu().numpy(), s=float(best['s']),
             t=best['t'].cpu().numpy(), init_view=best['view'], loss=best['loss'], mesh=str(a.mesh),
             losses=json.dumps({r['view']: r['loss'] for r in results}))
    with torch.no_grad():
        v, _, _ = smal.forward(best['betas'], best['R'][None])
        v = best['s'] * v[0] + best['t']
    trimesh.Trimesh(v.cpu().numpy(), smal.faces.cpu().numpy(), process=False).export(out / 'fit_smal.ply')
    print('wrote', out / 'fit.npz')


if __name__ == '__main__':
    main()
