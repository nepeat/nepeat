"""Before/after sheet for the rigid-head fix: the bare rest mesh in real named poses, whole body and head close-up.

  env/run base python -m emma3d.rig.head_sheet [--before data/out/rig/prehead] [--out data/out/rig/head_fix_sheet.jpg]
Before = the rig and poses.jsonl saved in --before; after = the current ones. Same sighting ids (from the before
named_poses.json), root orientation at rest as in named_poses.py.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch

from .pose import OUT
from .rig import Rig
from .viz import orbit_cam, render

POSES = ['walking_left', 'standing_front-left', 'walking_front', 'walking_rear-left', 'walking_right']


def pose_R(rows, fid, rig):
    R = torch.tensor(rows[fid]['R'], dtype=torch.float32, device=rig.device)
    R[0] = rig.R_bind[0]
    return R[None]


def label(img, t):
    cv2.putText(img, t, (6, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 0), 2, cv2.LINE_AA)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--before', default=str(OUT / 'prehead'))
    ap.add_argument('--out', default=str(OUT / 'head_fix_sheet.jpg'))
    a = ap.parse_args()
    B = Path(a.before)
    sets = []
    for tag, rp, pp in [('before', B / 'emma_rig_canonical.npz', B / 'poses.jsonl'),
                        ('after', OUT / 'emma_rig_canonical.npz', OUT / 'poses.jsonl')]:
        rig = Rig.load(rp)
        rows = {r['id']: r for r in (json.loads(l) for l in Path(pp).read_text().splitlines()[1:] if l.strip())}
        sets.append((tag, rig, rows))
    # the sightings the old named poses used (best trusted fit per view label in the before poses.jsonl)
    old = sets[0][2]
    src = {}
    for fid in sorted(old, key=lambda f: -old[f]['quality']['iou_posed']):
        if old[fid]['quality']['trustworthy']:
            src.setdefault(f"{old[fid]['posture']}_{old[fid]['view']}", fid)
    res = 300
    lines = []
    for nm in POSES:
        fid = src[nm]
        tiles = []
        for tag, rig, rows in sets:
            with torch.no_grad():
                v = rig.skin(pose_R(rows, fid, rig))[0]
                J = rig.joints(pose_R(rows, fid, rig))[0]
            c = v.mean(0).cpu().numpy()
            r = 3.0 * float((v - v.mean(0)).norm(dim=1).max())
            hj = J[rig.names.index('head')].cpu().numpy()
            for yaw, pitch, tgt, rad, txt in [(np.pi / 2, 0.15, c, r, f'{tag} {nm}'), (3 * np.pi / 4, 0.25, hj, 0.25, 'head 3/4'),
                                              (np.pi, 0.15, hj, 0.25, 'head front')]:
                V, K = orbit_cam(yaw, pitch, rad, tgt, res=res)
                rgb, _ = render(v, rig.faces, V, K, res, res)
                tiles.append(label((rgb.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8).copy(), txt))
        lines.append(np.concatenate(tiles, 1))
    cv2.imwrite(a.out, cv2.cvtColor(np.concatenate(lines, 0), cv2.COLOR_RGB2BGR))
    print('wrote', a.out)


if __name__ == '__main__':
    main()
