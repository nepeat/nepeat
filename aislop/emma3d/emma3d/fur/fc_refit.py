"""Food-camera pairs on the frozen rig with the mesh agent's refit (emma3d.asset.body_refit): RIG's pose of the sighting
plus the refit's 12 small terms (front / rear spine bends, a turn and a shift in the crop camera's frame), solved again
here with the same cost (body_refit.json keeps only their sizes), for the v4.9 rest vertices; then the furred model is
rendered in that shape from the crop camera (Blender side: fc_render.py) and set beside the real crop.

  env/run base python -m emma3d.fur.fc_refit prep --ids FID[,FID] --out DIR [--size 1100]
      DIR/<fid>.npz: posed (rest-mesh order, crop camera frame, m), K, crop image + her mask (png), head rigid motion
  env/run base python -m emma3d.fur.fc_refit sheet --ids FID[,FID] --dir DIR --out REVIEW
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / 'data/out/asset_v4/head_measure/model_v45.npz'      # RIG skin weights in the rest-mesh order (v4.5+)
BONES = ROOT / 'data/out/fur/groom2/matched/rest_dump_v49.npz'
REST = ROOT / 'data/out/fur/groom2/matched/posed_v49.npz'


def prep(a):
    import torch
    from scipy.optimize import minimize
    from emma3d.asset.body_refit import FRONT, REAR, splat, iou
    from emma3d.asset.head_fit_v45 import rotvec
    from emma3d.asset.head_measure import crop_for, rows
    from emma3d.rig.pose import Posed
    from emma3d.fur.body_cam_fit import kabsch
    z = np.load(MODEL); names = [str(n) for n in z['names']]
    bz = np.load(BONES); bn = [str(b) for b in bz['bone_names']]
    Vr = np.load(REST)['rest']                          # v4.9 rest vertices
    oh = lambda b: np.eye(len(names))[names.index(b)]
    J = np.array([bz['bone_head'][bn.index('spine_03')], bz['bone_head'][bn.index('spine_01')]])
    V = np.concatenate([Vr, J]).astype(np.float32)
    W = np.concatenate([z['W'], [oh('spine_03'), oh('spine_01')]]).astype(np.float32)
    nv = len(Vr)
    wf = z['W'][:, [names.index(n) for n in FRONT if n in names]].sum(1) + 0.5 * z['W'][:, names.index('spine_03')]
    wr = z['W'][:, [names.index(n) for n in REAR if n in names]].sum(1) + 0.5 * z['W'][:, names.index('spine_01')]
    P_ = Posed(device='cpu'); R_ = rows()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    head = z['head'] > 0.5 if 'head' in z.files else None
    rep = json.loads((ROOT / 'data/out/asset/review_v4/v46/refit/body_refit.json').read_text())['frames']
    for fid in a.ids.split(','):
        r = R_[fid]
        c9 = crop_for(r, 900); K9 = np.array(c9['K'])
        X = P_.vertices(fid, frame='crop', verts=torch.tensor(V), weights=torch.tensor(W))
        Xv, (j3, j1) = X[:nv].astype(float), X[nv:].astype(float)
        cen = Xv.mean(0)
        hs = cv2.resize(c9['mask'], None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA) > 127

        def apply(x, P):
            Rf, Rr, Rg = rotvec(x[0:3]), rotvec(x[3:6]), rotvec(x[6:9])
            P = P + wf[:, None] * (((P - j3) @ Rf.T + j3) - P)
            P = P + wr[:, None] * (((P - j1) @ Rr.T + j1) - P)
            return (P - cen) @ Rg.T + cen + x[9:12] * 0.1

        def cost(x):
            return 1 - iou(splat(K9, apply(x, Xv), 900, 0.5), hs) + 0.02 * np.abs(x).sum()
        best = minimize(cost, np.zeros(12), method='Powell', options=dict(maxfev=1500, xtol=1e-3, ftol=1e-4, direc=np.eye(12) * 0.05))
        x = best.x
        Xf = apply(x, Xv)
        c = crop_for(r, a.size)
        m0 = splat(np.array(c['K']), Xv, a.size, 1.0); m1 = splat(np.array(c['K']), Xf, a.size, 1.0); her = c['mask'] > 0
        info = dict(iou_rig=round(iou(m0, her), 3), iou_fit=round(iou(m1, her), 3), mesh_agent=rep.get(fid, {}).get('iou_fit'),
                    front_bend_deg=round(float(np.degrees(np.linalg.norm(x[0:3]))), 1), rear_bend_deg=round(float(np.degrees(np.linalg.norm(x[3:6]))), 1),
                    turn_deg=round(float(np.degrees(np.linalg.norm(x[6:9]))), 1), shift_mm=round(float(np.linalg.norm(x[9:12]) * 100), 1))
        hm = head if head is not None else np.zeros(nv, bool)
        Rh, th = kabsch(Vr[hm], Xf[hm])
        Rb, tb = kabsch(Vr, Xf)
        np.savez(out / f'{fid}.npz', posed=Xf.astype(np.float32), K=np.array(c['K']), W=a.size, H=a.size, head_R=Rh, head_t=th,
                 body_R=Rb, body_t=tb)
        cv2.imwrite(str(out / f'{fid}_crop.png'), cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR))
        cv2.imwrite(str(out / f'{fid}_mask.png'), c['mask'])
        (out / f'{fid}.json').write_text(json.dumps(dict(info, view=r['view']), indent=1))
        print(fid, r['view'], json.dumps(info))


def sheet(a):
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    D = Path(a.dir)
    for fid in a.ids.split(','):
        ph = cv2.imread(str(D / f'{fid}_crop.png')); pm = cv2.imread(str(D / f'{fid}_mask.png'), 0) > 127
        Rr = cv2.imread(str(D / f'fc_{fid}.png'), cv2.IMREAD_UNCHANGED)
        al = Rr[..., 3:].astype(np.float32) / 255
        rr = (Rr[..., :3] * al + 118 * (1 - al)).astype(np.uint8); rm = al[..., 0] > 0.5
        ov = cv2.addWeighted(ph, 0.5, rr, 0.5, 0)
        for I in (ph, rr, ov):
            for m_, col in ((pm, (0, 220, 0)), (rm, (220, 0, 220))):
                cs, _ = cv2.findContours(m_.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
                cv2.drawContours(I, cs, -1, col, 2)
        info = json.loads((D / f'{fid}.json').read_text())
        info['iou_render'] = round(float((pm & rm).sum() / max((pm | rm).sum(), 1)), 3)
        bar = np.zeros((44, ph.shape[1] * 3, 3), np.uint8)
        cv2.putText(bar, f"food camera {fid[-28:]} ({info['view']}) | furred v4.9, RIG pose + refit, same crop camera | overlay  green: her mask, magenta: render  {json.dumps({k: info[k] for k in ('iou_fit', 'iou_render', 'front_bend_deg', 'rear_bend_deg')})}",
                    (10, 30), 0, 0.75, (255, 255, 255), 2)
        cv2.imwrite(str(out / f'foodcam_{fid}.jpg'), np.vstack([bar, np.hstack([ph, rr, ov])]), [cv2.IMWRITE_JPEG_QUALITY, 92])
        print(fid, json.dumps(info))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['prep', 'sheet'])
    ap.add_argument('--ids', required=True)
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom2/fc49'))
    ap.add_argument('--dir', default=str(ROOT / 'data/out/fur/groom2/fc49'))
    ap.add_argument('--size', type=int, default=1100)
    a = ap.parse_args()
    prep(a) if a.cmd == 'prep' else sheet(a)


if __name__ == '__main__':
    main()
