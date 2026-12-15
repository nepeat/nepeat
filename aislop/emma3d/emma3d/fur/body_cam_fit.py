"""Whole-cat cameras for gallery photos: a head camera (head_cams_v45*.json, fitted to the rest head) carried with the
head into a display pose of the rig (look_right, stand), then refined so the posed model's silhouette lies on her matte
while her eye / nose / chin / ear landmarks stay on the photo's: 6 small terms (a turn about the model's centre and a
shift, in the camera frame), Powell on silhouette IoU + landmark error.

  env/run base python -m emma3d.fur.body_cam_fit --cams review_cams_v49.json --posed matched/posed_v49.npz \
      --ids ID:ACTION[,ID:ACTION] --out review_cams_v49_fit.json

posed.npz: posed_dump.py output (rest + one array per action, same vertex order as the rest mesh).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def rotvec(r):
    th = np.linalg.norm(r)
    if th < 1e-12:
        return np.eye(3)
    k = r / th; Kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(th) * Kx + (1 - np.cos(th)) * Kx @ Kx


def kabsch(A, B):
    """Similarity-free rigid transform with B ~ R A + t."""
    ca, cb = A.mean(0), B.mean(0)
    U, _, Vt = np.linalg.svd((A - ca).T @ (B - cb))
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    return R, cb - R @ ca


def splat(K, X, W, H, scale):
    q = X @ K.T; q = q[:, :2] / q[:, 2:]
    q = np.round(q * scale).astype(int); w, h = int(W * scale), int(H * scale)
    ok = (X[:, 2] > 0) & (q[:, 0] >= 0) & (q[:, 0] < w) & (q[:, 1] >= 0) & (q[:, 1] < h)
    m = np.zeros((h, w), np.uint8); m[q[ok, 1], q[ok, 0]] = 255
    m = cv2.dilate(m, np.ones((3, 3), np.uint8))
    return cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0


def main():
    from scipy.optimize import minimize
    from emma3d.paint.mv_views import full_mask
    from emma3d.fur.head_sheet import crop
    ap = argparse.ArgumentParser()
    ap.add_argument('--cams', required=True)
    ap.add_argument('--posed', required=True)
    ap.add_argument('--ids', required=True)
    ap.add_argument('--placement', default=str(ROOT / 'data/out/fur/groom2/head_placement_v45_fur.json'))
    ap.add_argument('--out', required=True)
    ap.add_argument('--scale', type=float, default=0.3)
    ap.add_argument('--lm_weight', type=float, default=3.0)
    ap.add_argument('--starts', action='store_true')
    a = ap.parse_args()
    cams = {c['id']: c for c in json.loads(Path(a.cams).read_text())}
    z = np.load(a.posed)
    rest = z['rest']
    pl = json.loads(Path(a.placement).read_text()); pl = pl.get('placement', pl)
    lmv = {k: int(np.argmin(np.linalg.norm(rest - np.array(v['xyz']), axis=1))) for k, v in pl['landmarks_canonical_m'].items()}
    head = (rest[:, 1] < rest[lmv['nape'], 1] + 0.01) & (rest[:, 2] > rest[lmv['throat'], 2] - 0.01)
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    out = []
    for spec in a.ids.split(','):
        cid, act = spec.split(':')
        c = dict(cams[cid]); P1 = z[act]
        img = cv2.imread(c['source_image'])
        if img.shape[1] != c['image_wh'][0]:
            img = cv2.resize(img, tuple(c['image_wh']), interpolation=cv2.INTER_AREA)
        W, H = c['W'], c['H']
        mt = crop(full_mask(idx[c['index']], img.shape), c['crop'], W) > 127
        ms = cv2.resize(mt.astype(np.uint8), (int(W * a.scale), int(H * a.scale)), interpolation=cv2.INTER_AREA) > 0
        k_ = W / (c['crop'][2] - c['crop'][0])
        lm_px = {k: (np.array(v) - np.array(c['crop'][:2])) * k_ for k, v in c['photo_landmarks'].items() if k in lmv}
        K = np.array(c['K'], float)
        M = np.array(c['camera_from_canon'], float)
        s = np.cbrt(np.linalg.det(M[:3, :3])); Rc, tc = M[:3, :3] / s, M[:3, 3] / s
        Rh, th = kabsch(rest[head], P1[head])                  # the head's rest -> pose motion
        R1 = Rc @ Rh.T; t1 = tc - R1 @ th                       # camera carried with the head
        X0 = P1 @ R1.T + t1
        cen = X0.mean(0)
        L_ids = list(lm_px)

        def apply(x):
            return (X0 - cen) @ rotvec(x[:3]).T + cen + x[3:] * 0.1

        def cost(x):
            X = apply(x)
            sil = splat(K, X, W, H, a.scale)
            iou = (sil & ms).sum() / max((sil | ms).sum(), 1)
            q = X[[lmv[k] for k in L_ids]] @ K.T; q = q[:, :2] / q[:, 2:]
            e = np.mean(np.linalg.norm(q - np.array([lm_px[k] for k in L_ids]), axis=1)) / W
            return 1 - iou + a.lm_weight * e
        x0 = np.zeros(6)
        c0 = cost(x0)
        best = None
        starts = [x0] + [np.r_[s * 0.6 * np.eye(3)[k], 0, 0, 0] for k in range(3) for s in (-1, 1)] if a.starts else [x0]
        for xs in starts:          # --starts: a few turned starts (a head camera carried into a pose can sit far off)
            b = minimize(cost, xs, method='Powell', options=dict(maxfev=1500, xtol=1e-4, ftol=1e-5, direc=np.eye(6) * 0.05))
            if best is None or b.fun < best.fun:
                best = b
        x = best.x
        Rd = rotvec(x[:3]); Rf = Rd @ R1; tf = Rd @ (t1 - cen) + cen + x[3:] * 0.1
        Mf = np.eye(4); Mf[:3, :3] = Rf; Mf[:3, 3] = tf
        X = apply(x); sil = splat(K, X, W, H, a.scale)
        iou = float((sil & ms).sum() / max((sil | ms).sum(), 1))
        q = X[[lmv[k] for k in L_ids]] @ K.T; q = q[:, :2] / q[:, 2:]
        e = float(np.mean(np.linalg.norm(q - np.array([lm_px[k] for k in L_ids]), axis=1)))
        print(f'{cid} ({act}): cost {c0:.3f} -> {best.fun:.3f}, IoU {iou:.3f}, landmarks {e:.1f} px, turn {np.degrees(np.linalg.norm(x[:3])):.1f} deg, shift {np.linalg.norm(x[3:]) * 100:.1f} mm')
        c.update(camera_from_canon=Mf.tolist(), action=act, follow_bone=None, fit=dict(iou=round(iou, 3), landmarks_px=round(e, 1),
                 turn_deg=round(float(np.degrees(np.linalg.norm(x[:3]))), 1), shift_mm=round(float(np.linalg.norm(x[3:]) * 100), 1),
                 _doc='posed-frame camera: head camera carried with the head, refined on her matte + landmarks (body_cam_fit)'))
        out.append(c)
    Path(a.out).write_text(json.dumps(out, indent=1))


if __name__ == '__main__':
    main()
