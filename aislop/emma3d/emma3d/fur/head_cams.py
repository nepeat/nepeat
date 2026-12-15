"""Cameras for the head views: the paint agent's multi-view fit cameras (data/out/paint/head2/<fit>/cameras_fit.json, in
the fit frame of that run) carried into the canonical frame of a grafted rest mesh, for groom_pose --cams.

  env/run base python -m emma3d.fur.head_cams [--fit fit_full2] [--placement graftwork_v45/head_placement_v45.json]
        [--px 1000] [--out data/out/fur/groom2/head_cams_v45.json]

The fit frame and the canonical frame differ by a similarity (the graft scales, turns and moves the fitted head): solved
by Umeyama from the fit's landmarks (landmarks_fit.json) to the graft's canonical landmarks. Camera model of the fit
(emma3d.paint.mv_fit.View.project): Y = R V + t, uv = f Y_xy / Y_z + (W/2, H/2) with OpenCV axes. Each camera is cropped
to the view's head box (views.json head_box, grown by --margin) and scaled so its long side is --px pixels: a close
framing in which single locks and the ear edges are visible. Writes one entry per view {id, action: null (rest pose),
camera_from_canon, K, W, H, crop: [x0, y0, x1, y1] in source-image pixels, scale, source_image, photo_landmarks,
landmarks_reproj_px}.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[2]
H2 = ROOT / 'data/out/paint/head2'


def umeyama(A, B):
    """s, R, t with B ~ s R A + t."""
    ma, mb = A.mean(0), B.mean(0)
    a, b = A - ma, B - mb
    U, S, Vt = np.linalg.svd(b.T @ a / len(A))
    d = np.sign(np.linalg.det(U @ Vt))
    D = np.diag([1, 1, d])
    R = U @ D @ Vt
    s = (S * np.diag(D)).sum() / (a ** 2).sum() * len(A)
    return s, R, mb - s * R @ ma


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--fit', default='fit_full2')
    ap.add_argument('--placement', default=str(ROOT / 'data/out/asset_v4/graftwork_v45/head_placement_v45.json'))
    ap.add_argument('--views', default=str(H2 / 'views.json'))
    ap.add_argument('--px', type=int, default=1000)
    ap.add_argument('--margin', type=float, default=0.25)
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom2/head_cams_v45.json'))
    a = ap.parse_args()
    fit = H2 / a.fit
    cams = json.loads((fit / 'cameras_fit.json').read_text())
    Lf = json.loads((fit / 'landmarks_fit.json').read_text())['landmarks']
    pl = json.loads(Path(a.placement).read_text())
    pl = pl.get('placement', pl)
    Lc = {k: np.array(v['xyz'] if isinstance(v, dict) else v) for k, v in pl['landmarks_canonical_m'].items()}
    ks = [k for k in Lf if k in Lc]
    A_ = np.array([Lf[k] for k in ks]); B_ = np.array([Lc[k] for k in ks])
    s, Q, T = umeyama(A_, B_)
    res = np.linalg.norm(s * A_ @ Q.T + T - B_, axis=1) * 1000
    print('fit -> canonical: scale', round(s, 4), 'landmark residual mm', dict(zip(ks, res.round(2))))
    views = json.loads(Path(a.views).read_text())['views']
    drop = set(json.loads((H2 / 'camcheck.json').read_text()).get('drop', [])) if (H2 / 'camcheck.json').exists() else set()
    out = []
    for name, c in cams.items():
        if name in drop or name not in views:
            continue
        v = views[name]
        p = c['params_rotvec_t_logf']
        R = Rotation.from_rotvec(p[:3]).as_matrix(); t = np.array(p[3:6]); f = float(np.exp(p[6]))
        W, H = c['image_wh']
        Rc = R @ Q.T                       # Y/s = R Q^T X_canon + (t - R Q^T T / s)  (uniform scale of Y does not move the image)
        tc = t * s - R @ Q.T @ T           # s Y = Rc X_canon + tc
        b = v['head_box']; m = a.margin * max(b[2] - b[0], b[3] - b[1])
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        half = max(b[2] - b[0], b[3] - b[1]) / 2 + m
        x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
        k = a.px / (x1 - x0)
        K = [[f * k, 0, (W / 2 - x0) * k], [0, f * k, (H / 2 - y0) * k], [0, 0, 1]]
        M = np.eye(4); M[:3, :3] = Rc; M[:3, 3] = tc
        # check: canonical landmarks -> photo picks
        pr = {}
        for kk, uv in v['landmarks'].items():
            if kk in Lc:
                Y = Rc @ Lc[kk] + tc
                q = f * Y[:2] / Y[2] + np.array([W / 2, H / 2])
                pr[kk] = round(float(np.linalg.norm(q - np.array(uv))), 1)
        out.append(dict(id=name, action=None, view=v['view'], camera_from_canon=M.tolist(), K=K, W=a.px, H=a.px,
                        crop=[x0, y0, x1, y1], scale=k, source_image=v['source_image'], image_wh=[W, H], index=v['index'],
                        photo_landmarks=v['landmarks'], landmarks_reproj_px=pr))
        print(f'{name:70s} reproj px {pr}')
    Path(a.out).write_text(json.dumps(out, indent=1))
    print('wrote', a.out, len(out))


if __name__ == '__main__':
    main()
