"""Food-camera check of the body outline: re-fit each sighting's global placement and spine bend to her mask.

RIG's registration (emma3d.rig.pose.Posed) was fitted with an older mesh. This keeps RIG's pose and solves 12 small
extra terms per sighting: a rigid turn about the body centre and a shift (crop-camera frame), and two spine bends (the
front half about spine_03, the rear half about spine_01, carried by the skin weights), to maximise silhouette IoU with
her SAM mask. Reports IoU at RIG's pose and after the fit, and writes overlays (her crop with her mask outline in red,
the model at RIG's pose in yellow, after the fit in green) for the worst frames after the fit.

  env/run base python -m emma3d.asset.body_refit --model M.npz --bones REST_DUMP.npz --ids BODY_PROBES.json --out OUT [--n 30]
M.npz: head_measure.py export; REST_DUMP.npz: rest_io.py dump (bone heads); BODY_PROBES.json: head_measure body output.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from emma3d.asset.head_fit_v45 import rotvec
from emma3d.asset.head_measure import crop_for, project, raster, rows

FRONT = ('spine_04', 'chest', 'neck', 'head', 'jaw', 'ear.L', 'ear.R') + tuple(f'{b}.{s}' for b in ('shoulder', 'elbow', 'wrist', 'front_paw') for s in 'LR')
REAR = ('pelvis',) + tuple(f'{b}.{s}' for b in ('hip', 'knee', 'hock', 'hind_paw', 'thigh', 'stifle') for s in 'LR') + tuple(f'tail_{i:02d}' for i in range(1, 8))


def splat(K, X, size, scale):
    import cv2
    q = np.round(project(K, X) * scale).astype(int); n = int(size * scale)
    ok = (X[:, 2] > 0) & (q[:, 0] >= 0) & (q[:, 0] < n) & (q[:, 1] >= 0) & (q[:, 1] < n)
    m = np.zeros((n, n), np.uint8); m[q[ok, 1], q[ok, 0]] = 255
    m = cv2.dilate(m, np.ones((3, 3), np.uint8))
    return cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0


def iou(a, b):
    return float((a & b).sum() / max((a | b).sum(), 1))


def main():
    import cv2
    import torch
    from scipy.optimize import minimize
    from emma3d.rig.pose import Posed
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', required=True)
    ap.add_argument('--bones', required=True)
    ap.add_argument('--ids', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--n', type=int, default=30)
    ap.add_argument('--size', type=int, default=900)
    ap.add_argument('--scale', type=float, default=0.5)
    ap.add_argument('--damp', type=float, default=0.02, help='IoU per radian (or per 10 cm) of extra motion')
    ap.add_argument('--overlays', type=int, default=3)
    a = ap.parse_args()
    z = np.load(a.model); names = [str(n) for n in z['names']]
    bz = np.load(a.bones); bn = [str(b) for b in bz['bone_names']]
    frames = json.loads(Path(a.ids).read_text())['frames']
    ids = sorted(frames)
    ids = [ids[i] for i in np.linspace(0, len(ids) - 1, min(a.n, len(ids))).round().astype(int)]
    oh = lambda b: np.eye(len(names))[names.index(b)]
    J = np.array([bz['bone_head'][bn.index('spine_03')], bz['bone_head'][bn.index('spine_01')]])
    V = np.concatenate([z['V'], J]).astype(np.float32)
    W = np.concatenate([z['W'], [oh('spine_03'), oh('spine_01')]]).astype(np.float32)
    nv = len(z['V'])
    wf = z['W'][:, [names.index(n) for n in FRONT if n in names]].sum(1) + 0.5 * z['W'][:, names.index('spine_03')]
    wr = z['W'][:, [names.index(n) for n in REAR if n in names]].sum(1) + 0.5 * z['W'][:, names.index('spine_01')]
    P_ = Posed(device='cpu'); R_ = rows()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rep = {}
    for fid in ids:
        r = R_[fid]; c = crop_for(r, a.size); K = np.array(c['K'])
        X = P_.vertices(fid, frame='crop', verts=torch.tensor(V), weights=torch.tensor(W))
        Xv, (j3, j1) = X[:nv].astype(float), X[nv:].astype(float)
        cen = Xv.mean(0)
        her = c['mask'] > 0
        hs = cv2.resize(c['mask'], None, fx=a.scale, fy=a.scale, interpolation=cv2.INTER_AREA) > 127

        def apply(x, P):
            Rf, Rr, Rg = rotvec(x[0:3]), rotvec(x[3:6]), rotvec(x[6:9])
            P = P + wf[:, None] * (((P - j3) @ Rf.T + j3) - P)
            P = P + wr[:, None] * (((P - j1) @ Rr.T + j1) - P)
            return (P - cen) @ Rg.T + cen + x[9:12] * 0.1

        def cost(x):
            return 1 - iou(splat(K, apply(x, Xv), a.size, a.scale), hs) + a.damp * np.abs(x).sum()
        x0 = np.zeros(12)
        best = minimize(cost, x0, method='Powell', options=dict(maxfev=1500, xtol=1e-3, ftol=1e-4,
                                                                 direc=np.eye(12) * 0.05))
        x = best.x
        sil0 = raster(K, Xv, z['F'], a.size) > 0
        Xf = apply(x, Xv)
        sil1 = raster(K, Xf, z['F'], a.size) > 0
        rep[fid] = dict(view=r['view'], iou_rig=iou(sil0, her), iou_fit=iou(sil1, her),
                        front_bend_deg=round(float(np.degrees(np.linalg.norm(x[0:3]))), 1),
                        rear_bend_deg=round(float(np.degrees(np.linalg.norm(x[3:6]))), 1),
                        turn_deg=round(float(np.degrees(np.linalg.norm(x[6:9]))), 1), shift_mm=round(float(np.linalg.norm(x[9:12]) * 100), 1))
        # where the outlines disagree after the fit: her only (model too small) / model only (model too big), by region
        ys, xs = np.nonzero(her | sil1)
        if len(ys):
            y0, y1 = ys.min(), ys.max(); x0_, x1_ = xs.min(), xs.max()
            top = np.zeros_like(her); top[y0:y0 + (y1 - y0) // 3] = True
            bot = np.zeros_like(her); bot[y0 + 2 * (y1 - y0) // 3:] = True
            rep[fid]['her_only_px'] = dict(top=int((her & ~sil1 & top).sum()), bottom=int((her & ~sil1 & bot).sum()), all=int((her & ~sil1).sum()))
            rep[fid]['model_only_px'] = dict(top=int((sil1 & ~her & top).sum()), bottom=int((sil1 & ~her & bot).sum()), all=int((sil1 & ~her).sum()))
        np.save(out / f'{fid}_sil.npy', np.packbits(np.stack([sil0, sil1])))
        print(fid[-26:], r['view'], round(rep[fid]['iou_rig'], 3), '->', round(rep[fid]['iou_fit'], 3), rep[fid]['front_bend_deg'], rep[fid]['rear_bend_deg'], rep[fid]['turn_deg'], rep[fid]['shift_mm'], flush=True)
    i0 = np.array([v['iou_rig'] for v in rep.values()]); i1 = np.array([v['iou_fit'] for v in rep.values()])
    summ = dict(frames=len(rep), iou_rig_median=float(np.median(i0)), iou_fit_median=float(np.median(i1)),
                iou_rig_mean=float(i0.mean()), iou_fit_mean=float(i1.mean()),
                her_only_px_top=int(np.median([v['her_only_px']['top'] for v in rep.values()])),
                her_only_px_bottom=int(np.median([v['her_only_px']['bottom'] for v in rep.values()])),
                model_only_px_top=int(np.median([v['model_only_px']['top'] for v in rep.values()])),
                model_only_px_bottom=int(np.median([v['model_only_px']['bottom'] for v in rep.values()])))
    # overlays: the worst frames after the fit, full crop at --size
    for fid in sorted(rep, key=lambda k: rep[k]['iou_fit'])[:a.overlays]:
        r = R_[fid]; c = crop_for(r, a.size)
        s = np.unpackbits(np.load(out / f'{fid}_sil.npy'))[:2 * a.size * a.size].reshape(2, a.size, a.size).astype(np.uint8)
        vis = cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR)
        tint = vis.copy(); tint[(c['mask'] > 0) & (s[1] == 0)] = (0, 0, 255); tint[(c['mask'] == 0) & (s[1] > 0)] = (0, 255, 0)
        vis = cv2.addWeighted(vis, 0.65, tint, 0.35, 0)
        for m, col, th in ((c['mask'] > 0, (0, 0, 255), 2), (s[0], (0, 255, 255), 1), (s[1], (0, 255, 0), 2)):
            cs, _ = cv2.findContours(m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            cv2.drawContours(vis, cs, -1, col, th, cv2.LINE_AA)
        cv2.putText(vis, f"{fid[-24:]} {r['view']} IoU {rep[fid]['iou_rig']:.3f} -> {rep[fid]['iou_fit']:.3f}", (8, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
        cv2.putText(vis, "red: her mask (red fill: her only)  yellow: model at RIG pose  green: model after fit (green fill: model only)", (8, a.size - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
        cv2.imwrite(str(out / f'overlay_{fid}.jpg'), vis, [cv2.IMWRITE_JPEG_QUALITY, 92])
    (out / 'body_refit.json').write_text(json.dumps(dict(model=a.model, summary=summ, frames=rep), indent=1))
    print('REFIT', json.dumps(summ))


if __name__ == '__main__':
    main()
