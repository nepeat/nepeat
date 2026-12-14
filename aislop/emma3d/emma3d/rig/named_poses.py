"""Export real poses (from poses.jsonl) as named poses: a skinned .glb with one animation per pose (Blender imports
each as an action) plus a 'walk_<clip>' animation keyed at the real timestamps of one clip, a JSON, and a sheet.

  env/run base python -m emma3d.rig.named_poses [--walk-clip CLIP] [--n 8]
Writes data/out/rig/emma_rig_poses_camera.glb (camera-aligned; emma3d.rig.display makes the grounded emma_rig_poses.glb), named_poses.json, named_poses_sheet.jpg.
Root orientation is the rest one: the body's placement in a sighting lives in p (poses.jsonl), not in the pose.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import torch

from .build import sheet
from .gltf import write_glb
from .pose import Posed, OUT
from .smal import mat_to_aa


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--walk-clip', default='beb9d63f-abde-4437-a83f-3460537ff5cc')
    ap.add_argument('--n', type=int, default=8)
    a = ap.parse_args()
    P = Posed()
    rig = P.rig
    Rb = rig.R_bind.cpu().numpy()
    trusted = [i for i in P.ids if P.rows[i]['quality']['trustworthy']]

    def pose_of(fid):
        R = np.array(P.rows[fid]['R'])
        R[0] = Rb[0]
        return R

    def articulation(fid):
        d = mat_to_aa(np.einsum('jba,jbc->jac', Rb, pose_of(fid)))
        return np.linalg.norm(d, axis=1)

    # pick diverse trusted poses: one per view label, the best-fitting sighting of each
    names = rig.names
    tail = [names.index(f'tail_0{i}') for i in range(1, 8)]
    head = [names.index(n) for n in ('neck', 'head')]
    pinned = OUT / 'named_sources.json'  # keeps names -> sightings stable across refits (other tracks use the names)
    picks = {}
    if pinned.exists():
        picks = json.loads(pinned.read_text())
    else:
        for fid in sorted(trusted, key=lambda f: -P.rows[f]['quality']['iou_posed']):
            v = P.rows[fid]['view']
            if v not in {P.rows[x]['view'] for x in picks.values()}:
                picks[f"{P.rows[fid]['posture']}_{v}"] = fid
            if len(picks) >= a.n:
                break
    poses, anims = {}, {}
    for nm, fid in picks.items():
        art = articulation(fid)
        poses[nm] = dict(source=fid, R=pose_of(fid).round(6).tolist(),
                         tail_bend_deg=float(np.degrees(art[tail].sum())), head_bend_deg=float(np.degrees(art[head].sum())),
                         quality=P.rows[fid]['quality'])
        anims[nm] = [(0.0, pose_of(fid))]
    walk = sorted([i for i in P.ids if P.rows[i]['clip'] == a.walk_clip], key=lambda i: P.rows[i]['ts_ms'])
    if walk:
        t0 = P.rows[walk[0]]['ts_ms']
        keys = [((P.rows[i]['ts_ms'] - t0) / 1000.0, pose_of(i)) for i in walk]
        anims[f'walk_{a.walk_clip[:8]}'] = keys
        poses[f'walk_{a.walk_clip[:8]}'] = dict(sources=walk, times_s=[k[0] for k in keys],
                                                trusted=[P.rows[i]['quality']['trustworthy'] for i in walk])
    write_glb(OUT / 'emma_rig_poses_camera.glb', rig, animations=anims)  # camera-aligned; display.py grounds them
    # sheet of the named static poses
    tests = {}
    for nm, fid in [(k, v['source']) for k, v in poses.items() if 'source' in v]:
        R = torch.tensor(pose_of(fid), dtype=torch.float32, device=P.dev)
        tests[nm] = R
    from . import build as B
    orig = rig.with_deltas  # build.sheet calls with_deltas; let it take absolute rotations here
    rig.with_deltas = lambda R: R[None] if torch.is_tensor(R) else orig(R)
    B.sheet(rig, OUT, tests=tests, fname='named_poses_render')
    rig.with_deltas = orig
    (OUT / 'named_poses.json').write_text(json.dumps(poses, indent=1))  # after sheet(), which writes its own stats json
    print('named poses:', list(poses))


if __name__ == '__main__':
    main()
