"""Matched cameras: the furred model rendered from the calibrated food camera of a real sighting, in that sighting's pose.

  env/run base python -m emma3d.fur.matched dump > dump.py
  env/blender dump.py -- <fur.blend> data/out/rig/emma_rig_canonical.glb data/out/rig/emma_rig_poses_camera.blend \
      data/out/fur/groom2/matched/posed_cam.npz
  env/run base python -m emma3d.fur.matched cams --out data/out/fur/groom2/matched [--long 1200]
  env/blender emma3d/fur/groom_pose.py -- --blend <fur.blend> --rig data/out/rig/emma_rig_canonical.glb \
      --actions_from data/out/rig/emma_rig_poses_camera.blend \
      --cams data/out/fur/groom2/matched/cams.json --out data/out/fur/groom2/matched
The sightings are the rig track's pinned named poses (data/out/rig/named_sources.json, one per view); their
camera-aligned actions (emma_rig_poses_camera.blend, on the weights of emma_rig_canonical.glb, which is bound to
this rest mesh) pose the rest mesh in the canonical frame with the rest root.
camera_from_canon is solved, per sighting, as the similarity between the Blender-posed rest mesh (posed_cam.npz,
written by dump_posed below) and emma3d.rig.pose.Posed.vertices(fid, 'world') (same vertices: rest-mesh match
< 0.01 mm), so it carries the registration p, the root rotation and the metres -> tiles scale. The real crop is the
refinement track's virtual pinhole crop (made at 2048 px) cut to the mask's box plus a margin and resized so the long
side is --long px; K follows the cut.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data/out/fur/groom2/matched'

DUMP = '''
import bpy, sys, numpy as np
sys.path.insert(0, %r)
from emma3d.fur import groom_pose as gp
blend, rig, acts, out = sys.argv[sys.argv.index('--') + 1:][:4]
bpy.ops.wm.open_mainfile(filepath=blend)
for o in bpy.data.objects:
    if o.type == 'CURVES': o.hide_viewport = True
body = bpy.data.objects['emma_rest']
for m in body.modifiers:
    if m.name.startswith('fur_shrink'): m.show_viewport = False
arm = gp.bind_rig(body, rig)
names = gp.load_actions(arm, acts)
sc = bpy.context.scene
res = {'rest': np.array([v.co[:] for v in body.data.vertices])}
for act in [bpy.data.actions[n] for n in names]:
    arm.animation_data_create(); arm.animation_data.action = act
    if hasattr(arm.animation_data, 'action_slot') and act.slots: arm.animation_data.action_slot = act.slots[0]
    sc.frame_set(int(act.frame_range[0]))
    me = body.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    v = np.array([x.co[:] for x in me.vertices]); mw = np.array(body.matrix_world)
    res[act.name] = v @ mw[:3, :3].T + mw[:3, 3]
np.savez(out, **res)
''' % str(ROOT)


def umeyama(X, Y):
    """Similarity Y ~ s R X + t."""
    mx, my = X.mean(0), Y.mean(0)
    Xc, Yc = X - mx, Y - my
    U, S, Vt = np.linalg.svd(Yc.T @ Xc / len(X))
    D = np.eye(3)
    if np.linalg.det(U @ Vt) < 0:
        D[2, 2] = -1
    R = U @ D @ Vt
    s = np.trace(np.diag(S) @ D) / Xc.var(0).sum()
    return s, R, my - s * R @ mx


def tight(img, mask, K, long=1200, margin=0.1, min_short=800):
    """Cut the crop to the mask box (+margin), pad outside, resize so the long side is long px; K follows."""
    ys, xs = np.nonzero(mask > 127)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    w, h = x1 - x0, y1 - y0
    w, h = w * (1 + 2 * margin), h * (1 + 2 * margin)
    sc = long / max(w, h)
    w, h = max(w, min_short / sc), max(h, min_short / sc)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    bx0, by0 = int(round(cx - w / 2)), int(round(cy - h / 2))
    bw, bh = int(round(w)), int(round(h))
    pad = max(bw, bh)
    I = cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=0)
    M = cv2.copyMakeBorder(mask, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=0)
    W, H = int(round(bw * sc)), int(round(bh * sc))
    I = cv2.resize(I[by0 + pad:by0 + pad + bh, bx0 + pad:bx0 + pad + bw], (W, H), interpolation=cv2.INTER_AREA if sc < 1 else cv2.INTER_CUBIC)
    M = cv2.resize(M[by0 + pad:by0 + pad + bh, bx0 + pad:bx0 + pad + bw], (W, H), interpolation=cv2.INTER_LINEAR)
    sx, sy = W / bw, H / bh
    K2 = np.array(K, float).copy()
    K2[0, 0] *= sx; K2[0, 2] = (K2[0, 2] - bx0) * sx
    K2[1, 1] *= sy; K2[1, 2] = (K2[1, 2] - by0) * sy
    return I, M, K2


def cams(out, long):
    from scipy.spatial import cKDTree
    from emma3d.refine.frames import index_rows, make_crop
    from emma3d.rig.pose import Posed
    out = Path(out)
    D = np.load(out / 'posed_cam.npz')
    P = Posed()
    names = json.loads((ROOT / 'data/out/rig/named_sources.json').read_text())
    rv = P.rig.verts.cpu().numpy()
    d, j = cKDTree(rv).query(D['rest'])
    ok = d < 0.004
    rows = {r['id']: r for r in index_rows()}
    C = []
    for act, fid in names.items():
        W = P.vertices(fid, 'world')
        X, Y = D[act][ok], W[j[ok]]
        s, R, t = umeyama(X, Y)
        res = np.linalg.norm(s * X @ R.T + t - Y, axis=1) / s
        c = make_crop(rows[fid], 2048)
        img, mask, K = tight(c['img'], c['mask'], c['K'], long)
        world_from_canon = np.eye(4); world_from_canon[:3, :3] = s * R; world_from_canon[:3, 3] = t
        M = c['Vw'] @ world_from_canon
        # the floor (world z = 0) in canon: under her centroid, rotation only (metres)
        cen = Y.mean(0); foot = np.array([cen[0], cen[1], 0.0])
        Fc = np.eye(4); Fc[:3, :3] = R.T; Fc[:3, 3] = R.T @ (foot - t) / s
        cv2.imwrite(str(out / f'real_{act}.png'), cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
        cv2.imwrite(str(out / f'mask_{act}.png'), mask)
        q = P.rows[fid]['quality']
        C.append(dict(id=act, fid=fid, view=P.rows[fid]['view'], camera_from_canon=M.tolist(), K=K.tolist(),
                      W=int(img.shape[1]), H=int(img.shape[0]), canon_from_floor=Fc.tolist(), tiles_per_m=float(s),
                      fit_resid_mm=float(np.median(res) * 1000), iou_posed=q['iou_posed']))
        print(act, P.rows[fid]['view'], img.shape[:2], f'resid {np.median(res) * 1000:.2f} mm', f"rig IoU {q['iou_posed']:.3f}")
    (out / 'cams.json').write_text(json.dumps(C))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['dump', 'cams'])
    ap.add_argument('--out', default=str(OUT))
    ap.add_argument('--long', type=int, default=1200)
    a = ap.parse_args()
    if a.cmd == 'dump':     # prints the Blender script (run it with env/blender <file> -- <fur.blend> <rig.glb> <actions.blend> <npz>)
        print(DUMP)
    else:
        cams(a.out, a.long)


if __name__ == '__main__':
    main()
