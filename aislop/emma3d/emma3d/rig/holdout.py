"""Held-out test for the pose fits: fit only every other frame of each clip, predict the skipped frames by
interpolating the neighbours' joint rotations in time, and score them against masks the fit never saw.

  env/run base python -m emma3d.rig.holdout   -> data/out/rig/holdout.json
Compared on the skipped frames (each with its own rigid registration as the root):
  rigid  = the bind pose;  interp = time-interpolated posed neighbours;  self = that frame's own posed fit (upper bound).
"""
from __future__ import annotations

import json

import numpy as np
import torch
from scipy.spatial.transform import Rotation

from .fit_poses import evaluate, load_frames, optimise, PAWS
from .pose import asset_offset, OUT
from .rig import Rig


def main():
    rig = Rig.load(OUT / 'emma_rig.npz')
    reg, F = load_frames(rig, 256)
    s = float(reg['scale_tiles_per_unit'])
    off = asset_offset()
    paw_idx = [rig.names.index(n) for n in PAWS]
    jb = rig.joints(rig.R_bind[None])
    paw_h = float(((jb[0, paw_idx, 2] - off[2]) * s).sort().values[:2].mean())
    for f in F:
        f['paw_h'] = paw_h
    by_clip = {}
    for i, f in enumerate(F):
        by_clip.setdefault(f['clip'], []).append(i)
    train, test = [], []
    for c, ii in by_clip.items():
        ii.sort(key=lambda i: F[i]['ts'])
        for k, i in enumerate(ii):
            (train if k % 2 == 0 else test).append(i)
    # only test frames with a fitted neighbour on both sides within 1.5 s
    pairs = {}
    for i in test:
        c = by_clip[F[i]['clip']]
        k = c.index(i)
        if 0 < k < len(c) - 1 and F[c[k + 1]]['ts'] - F[c[k - 1]]['ts'] < 3000:
            pairs[i] = (c[k - 1], c[k + 1])
    Ftr = [F[i] for i in train]
    fits = {}
    for init in ['bind', 'animer']:
        r = optimise(rig, Ftr, s, off, 256, 300, init)
        for j, i in enumerate(train):
            if i not in fits or r['loss'][j] < fits[i][1]:
                fits[i] = (r['R'][j], float(r['loss'][j]))
    Rb = rig.R_bind.cpu().numpy()
    def rel(R):
        return Rotation.from_matrix(np.einsum('jba,jbc->jac', Rb, R.cpu().numpy())).as_rotvec()
    ti = list(pairs)
    Ri = []
    for i in ti:
        a, b = pairs[i]
        t = (F[i]['ts'] - F[a]['ts']) / max(F[b]['ts'] - F[a]['ts'], 1)
        d = (1 - t) * rel(fits[a][0]) + t * rel(fits[b][0])
        Ri.append(Rb @ Rotation.from_rotvec(d).as_matrix())
    Ri = torch.tensor(np.stack(Ri), dtype=torch.float32, device=rig.device)
    Ft = [F[i] for i in ti]
    p_own = torch.tensor(np.stack([f['p'] for f in Ft]), device=rig.device)
    ev_rigid = evaluate(rig, Ft, rig.R_bind[None].repeat(len(Ft), 1, 1, 1), p_own, s, off)
    ev_interp = evaluate(rig, Ft, Ri, p_own, s, off)
    out = dict(n_train=len(train), n_test=len(ti))
    for nm, ev in [('rigid', ev_rigid), ('interp', ev_interp)]:
        out[f'iou_{nm}_median'] = float(np.median([e['iou'] for e in ev]))
        out[f'iou_plain_{nm}_median'] = float(np.median([e['iou_plain'] for e in ev]))
        for g in ['head', 'tail', 'front_legs', 'hind_legs']:
            v = [e['part_precision'][g][0] for e in ev if e['part_precision'][g][0] is not None]
            out[f'{g}_prec_{nm}'] = float(np.median(v)) if v else None
    out['frac_interp_better_iou'] = float(np.mean([a['iou'] > b['iou'] for a, b in zip(ev_interp, ev_rigid)]))
    for g in ['head', 'tail']:
        dif = [a['part_precision'][g][0] - b['part_precision'][g][0] for a, b in zip(ev_interp, ev_rigid)
               if a['part_precision'][g][0] is not None and b['part_precision'][g][0] is not None]
        out[f'frac_interp_better_{g}'] = float(np.mean([d > 0 for d in dif])) if dif else None
    (OUT / 'holdout.json').write_text(json.dumps(out, indent=1))
    print(json.dumps(out, indent=1))


if __name__ == '__main__':
    main()
