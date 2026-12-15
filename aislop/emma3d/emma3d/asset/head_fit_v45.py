"""Per-frame neck + head fit of a posed asset to her hand-picked head landmarks in food-camera sightings, and zoomed
overlay sheets (her crop | her crop with the fitted model outline and both landmark sets | the fitted model shaded from
the same camera).

Each sighting's body stays where RIG's registration put it (emma3d.rig.pose.Posed); only two extra rotations are
solved: the neck about the neck joint (carrying neck, head, jaw, ears by their skin weights) and the head about the
head joint (head, jaw, ears), 6 unknowns, lightly damped toward zero. Residual: crop-pixel distance of the model's
eyes (pupils), nose tip, chin and ear tips to hers; reported per frame in pixels and in her eye distances (IOD).

  env/run base python -m emma3d.asset.head_fit_v45 --model M.npz --dir CROPS --ann ANN.json --out OUT
      [--neck-joint x y z --head-joint x y z]   (canonical metres; defaults: the v4.5 reskin joints)
M.npz from head_measure.py export; CROPS: head_measure prep output (<id>.png, <id>.json with K) for the ANN frames.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from emma3d.asset.head_measure import FONT, FIT_KEYS, project, rows

HEADFAM = ('head', 'jaw', 'ear.L', 'ear.R')


def rotvec(r):
    th = np.linalg.norm(r)
    if th < 1e-12:
        return np.eye(3)
    k = r / th; Kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(th) * Kx + (1 - np.cos(th)) * Kx @ Kx


def main():
    import cv2
    import torch
    from PIL import Image, ImageDraw, ImageFont
    from scipy.optimize import least_squares
    from emma3d.rig.pose import Posed
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', required=True)
    ap.add_argument('--dir', required=True)
    ap.add_argument('--ann', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--neck-joint', type=float, nargs=3, default=[0.0, -0.07, 0.14])
    ap.add_argument('--head-joint', type=float, nargs=3, default=[0.015, -0.100, 0.195])
    ap.add_argument('--damp', type=float, default=20.0, help='px per radian of extra rotation')
    ap.add_argument('--size', type=int, default=900)
    ap.add_argument('--label', default='v4.5')
    a = ap.parse_args()
    z = np.load(a.model); names = [str(n) for n in z['names']]
    lm_names = [str(s) for s in z['lm_names']]
    ann = json.loads(Path(a.ann).read_text())['points']
    d = Path(a.dir); out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    P_ = Posed(device='cpu'); R_ = rows()
    wn = np.zeros(len(names)); wn[names.index('chest')] = 1
    wh = np.zeros(len(names)); wh[names.index('neck')] = 1
    V = np.concatenate([z['V'], z['lm_P'], [a.neck_joint, a.head_joint]]).astype(np.float32)
    W = np.concatenate([z['W'], z['lm_W'], [wn, wh]]).astype(np.float32)
    nv, nl = len(z['V']), len(lm_names)
    fam_b = z['W'][:, [names.index(n) for n in HEADFAM]].sum(1)
    fam_a = fam_b + z['W'][:, names.index('neck')]
    lw_b = z['lm_W'][:, [names.index(n) for n in HEADFAM]].sum(1); lw_a = lw_b + z['lm_W'][:, names.index('neck')]
    F = z['F']
    region = fam_a > 0.02
    Fr = F[region[F].any(1)]
    font = ImageFont.truetype(FONT, 24)
    rep = {}
    for fid, A in ann.items():
        keys = [k for k in FIT_KEYS if k in A and k in lm_names]
        if fid not in R_ or len(keys) < 4 or not (d / f'{fid}.json').exists():
            continue
        j = json.loads((d / f'{fid}.json').read_text()); K = np.array(j['K'])
        X = P_.vertices(fid, frame='crop', verts=torch.tensor(V), weights=torch.tensor(W))
        Xv, Xl, (jn, jh) = X[:nv], X[nv:nv + nl], X[nv + nl:]
        li = [lm_names.index(k) for k in keys]
        obs = np.array([A[k] for k in keys], float)

        def apply(x, P, wa, wb):
            Rn, Rh = rotvec(x[:3]), rotvec(x[3:])
            P1 = P + wa[:, None] * (((P - jn) @ Rn.T + jn) - P)
            jh2 = Rn @ (jh - jn) + jn
            return P1 + wb[:, None] * (((P1 - jh2) @ Rh.T + jh2) - P1)

        def resid(x):
            L = apply(x, Xl[li], lw_a[li], lw_b[li])
            return np.concatenate([(project(K, L) - obs).ravel(), a.damp * x])
        r0 = resid(np.zeros(6))[:-6].reshape(-1, 2)
        sol = least_squares(resid, np.zeros(6), method='lm')
        x = sol.x
        r1 = resid(x)[:-6].reshape(-1, 2)
        iod_px = float(np.linalg.norm(np.array(A['eye_left']) - np.array(A['eye_right']))) if 'eye_left' in A and 'eye_right' in A else np.nan
        rms0, rms1 = float(np.sqrt((r0 ** 2).sum(1).mean())), float(np.sqrt((r1 ** 2).sum(1).mean()))
        per = {k: round(float(np.linalg.norm(v)), 1) for k, v in zip(keys, r1)}
        rep[fid] = dict(view=R_[fid]['view'], keys=keys, rms_px_rig_pose=round(rms0, 1), rms_px_fit=round(rms1, 1), iod_px=round(iod_px, 1),
                        rms_iod_rig_pose=round(rms0 / iod_px, 3), rms_iod_fit=round(rms1 / iod_px, 3), per_landmark_px=per,
                        neck_deg=round(float(np.degrees(np.linalg.norm(x[:3]))), 1), head_deg=round(float(np.degrees(np.linalg.norm(x[3:]))), 1))
        # ---- sheet
        Xf = apply(x, Xv, fam_a, fam_b); Lf = project(K, apply(x, Xl, lw_a, lw_b))
        im = cv2.imread(str(d / f'{fid}.png'))
        pts = np.array(list(A.values()), float)
        cx, cy = (pts.min(0) + pts.max(0)) / 2; half = max(80.0, np.ptp(pts, 0).max() * 0.85)
        x0, y0 = cx - half, cy - half; f = a.size / (2 * half)
        M = np.array([[f, 0, -x0 * f], [0, f, -y0 * f]])
        Z = cv2.warpAffine(im, M, (a.size, a.size), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT)
        P2 = project(K, Xf) * f - [x0 * f, y0 * f]
        sil = np.zeros((a.size, a.size), np.uint8)
        shade = np.full((a.size, a.size, 3), 40, np.uint8)
        T = Fr[(Xf[Fr, 2] > 0).all(1)]
        e1 = Xf[T[:, 1]] - Xf[T[:, 0]]; e2 = Xf[T[:, 2]] - Xf[T[:, 0]]
        nrm = np.cross(e1, e2); nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
        cen = Xf[T].mean(1); vd = cen / np.linalg.norm(cen, axis=1, keepdims=True)
        lam = np.clip(-(nrm * vd).sum(1), 0, 1)
        q = P2[T]
        ok = (q.max(1) > -50).all(1) & (q.min(1) < a.size + 50).all(1)
        order = np.argsort(-cen[:, 2])
        for t in order:
            if not ok[t]:
                continue
            poly = np.round(q[t] * 4).astype(np.int32)
            cv2.fillConvexPoly(sil, poly, 255, shift=2)
            g = int(60 + 190 * lam[t])
            cv2.fillConvexPoly(shade, poly, (g, g, g), shift=2)
        mid = Z.copy()
        cs, _ = cv2.findContours(sil, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(mid, cs, -1, (0, 255, 0), 2, cv2.LINE_AA)
        for k in keys:
            hx = (np.array(A[k]) - [x0, y0]) * f; mx = Lf[lm_names.index(k)] * f - [x0 * f, y0 * f]
            cv2.line(mid, tuple(hx.astype(int)), tuple(mx.astype(int)), (0, 255, 255), 1, cv2.LINE_AA)
            cv2.circle(mid, tuple(hx.astype(int)), 6, (0, 0, 255), -1); cv2.circle(mid, tuple(mx.astype(int)), 6, (0, 255, 0), 2)
        for k in [k for k in A if k not in keys]:
            hx = (np.array(A[k]) - [x0, y0]) * f; cv2.circle(mid, tuple(hx.astype(int)), 5, (0, 0, 255), 1)
        pan = np.hstack([Z, mid, shade])
        img = Image.fromarray(pan[:, :, ::-1]); dr = ImageDraw.Draw(img)
        dr.text((10, 8), f"{fid[-30:]}  {R_[fid]['view']}  her crop", fill=(255, 60, 60), font=font)
        dr.text((a.size + 10, 8), f"{a.label} fitted (neck {rep[fid]['neck_deg']} deg, head {rep[fid]['head_deg']} deg): green outline", fill=(255, 255, 0), font=font)
        dr.text((a.size + 10, 38), f"red her points, green ring model; rms {rms1:.1f} px = {rms1 / iod_px:.2f} IOD (RIG pose {rms0:.1f} px)", fill=(255, 255, 0), font=font)
        dr.text((2 * a.size + 10, 8), f"{a.label} bare mesh, same camera, same fit", fill=(255, 255, 0), font=font)
        img.save(out / f'{fid}.jpg', quality=92)
    v0 = np.array([r['rms_iod_rig_pose'] for r in rep.values()]); v1 = np.array([r['rms_iod_fit'] for r in rep.values()])
    summ = dict(frames=len(rep), median_rms_iod_rig_pose=float(np.nanmedian(v0)), median_rms_iod_fit=float(np.nanmedian(v1)),
                median_rms_px_rig_pose=float(np.median([r['rms_px_rig_pose'] for r in rep.values()])),
                median_rms_px_fit=float(np.median([r['rms_px_fit'] for r in rep.values()])))
    (out / 'head_fit.json').write_text(json.dumps(dict(model=a.model, summary=summ, frames=rep), indent=1))
    print('HEADFIT', json.dumps(summ))
    for fid, r in rep.items():
        print(' ', fid[-28:], r['view'], r['rms_px_fit'], r['rms_iod_fit'], r['per_landmark_px'])


if __name__ == '__main__':
    main()
