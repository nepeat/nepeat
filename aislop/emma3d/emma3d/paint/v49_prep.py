"""v4.9 (frozen mesh) inputs for the head re-bake and the review renders, from the exported rig (rig_export.py):

  env/run base python -m emma3d.paint.v49_prep --rig RIG_V49.npz --out DIR

- DIR/rig_v49_stand.npz: skin and eyeballs at rest in the format mv_neck_review reads (state 'rest').
- DIR/sim_rest.npy: the v4.6 rest -> head-camera-frame similarity (neck46/sim_rest.npy). v4.9 moved only the nape,
  the lids and the eye surround (vertex order unchanged), so the similarity is re-solved on the vertices that did not
  move and checked against the v4.6 one.
- DIR/head_v49_fit.glb: the head tile in the camera frame with its UVs (mv_paint input), plus both eyeballs as
  occluders (their UVs far outside the tile, so they block the depth test but take no paint).
- DIR/eye_zone.json: eye centres (rest) and the radius of the re-bake zone.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import trimesh

from .mv_measure import H2, ROOT, T_UP


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rig', required=True)
    ap.add_argument('--v46', default=str(H2 / 'body46' / 'rig_v46.npz'))
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    d = np.load(a.rig); d6 = np.load(a.v46)
    V9, V6 = d['skin_V'].astype(np.float64), d6['skin_V'].astype(np.float64)
    F, UV = d['skin_F'], d['skin_UV']
    sim6 = np.load(H2 / 'neck46' / 'sim_rest.npy')
    s6, R6, t6 = sim6[0], sim6[1:10].reshape(3, 3), sim6[10:]
    tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    hv = np.unique(F[tiles == 1])
    still = hv[np.linalg.norm(V9[hv] - V6[hv], axis=1) < 2e-4]
    # similarity v4.9 rest -> camera frame on the unmoved head vertices (Umeyama), target = v4.6 mapped by sim6
    A = V9[still]; Bt = s6 * V6[still] @ R6.T + t6
    ma, mb = A.mean(0), Bt.mean(0); Aa, Bb = A - ma, Bt - mb
    U, S_, Vt = np.linalg.svd(Bb.T @ Aa)
    D = np.diag([1, 1, np.sign(np.linalg.det(U @ Vt))])
    R = U @ D @ Vt; s = (S_ * np.diag(D)).sum() / (Aa ** 2).sum(); t = mb - s * ma @ R.T
    res = np.linalg.norm(s * A @ R.T + t - Bt, axis=1)
    print('head vertices', len(hv), 'unmoved', len(still), 'similarity residual mm p50/max', np.round([np.median(res) * 1e3, res.max() * 1e3], 4))
    np.save(out / 'sim_rest.npy', np.r_[s, R.ravel(), t])
    np.savez(out / 'rig_v49_stand.npz', skin_V_rest=V9.astype(np.float32), skin_F=F, skin_UV=UV,
             eyeL_V_rest=d['eye_L_V'], eyeL_F=d['eye_L_F'], eyeL_UV=d['eye_L_UV'],
             eyeR_V_rest=d['eye_R_V'], eyeR_F=d['eye_R_F'], eyeR_UV=d['eye_R_UV'])
    # head tile glb in the camera frame: one glb vertex per (vertex, uv) corner pair
    fh = np.where(tiles == 1)[0]
    corners = F[fh].reshape(-1); cuv = UV[fh].reshape(-1, 2)
    key = np.round(cuv * 1e6).astype(np.int64)
    _, inv = np.unique(np.c_[corners, key], axis=0, return_inverse=True)
    inv = inv.ravel(); nvert = inv.max() + 1
    gv = np.zeros((nvert, 3)); guv = np.zeros((nvert, 2))
    gv[inv] = V9[corners]; guv[inv] = cuv
    gf = inv.reshape(-1, 3)
    parts_v, parts_f, parts_uv = [gv], [gf], [guv]
    off = nvert
    for k in ('eye_L', 'eye_R'):
        ev = d[k + '_V'].astype(np.float64); ef = d[k + '_F']
        parts_v.append(ev); parts_f.append(ef + off); parts_uv.append(np.tile([[1.5, 9.0]], (len(ev), 1))); off += len(ev)
    Vall = np.concatenate(parts_v); Fall = np.concatenate(parts_f); UVall = np.concatenate(parts_uv)
    Xc = s * Vall @ R.T + t                              # camera (fit) frame
    Xg = Xc @ np.linalg.inv(T_UP.T)                      # mv_paint applies @ T_UP.T on load
    m = trimesh.Trimesh(Xg, Fall, process=False, visual=trimesh.visual.TextureVisuals(uv=UVall))
    m.export(out / 'head_v49_fit.glb')
    B = json.loads((ROOT / 'data/out/asset_v4/v49work/eyes_v49_balls.json').read_text())['balls']
    zone = dict(centres_rest={k: B[k]['centre'] for k in ('eye_L', 'eye_R')}, radius_m=0.020, feather_m=0.005,
                centres_cam={k: (s * np.array(B[k]['centre']) @ R.T + t).tolist() for k in ('eye_L', 'eye_R')})
    for k in ('eye_L', 'eye_R'):
        print(k, 'ball centre vs mesh mean (mm)', np.round(np.linalg.norm(d[k + '_V'].mean(0) - B[k]['centre']) * 1e3, 2))
    (out / 'eye_zone.json').write_text(json.dumps(zone, indent=1))
    print('wrote', out)


if __name__ == '__main__':
    main()
