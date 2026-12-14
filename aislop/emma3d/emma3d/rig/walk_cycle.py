"""Pose the rig through a dense (24 fps) walking segment and export it as an animation.

  env/run base python -m emma3d.rig.walk_cycle --walk data/sets/walk_ec54abf5 --f0 122 --f1 130
Frames/masks from emma3d/rig/walk_masks.py. Root: each frame is first registered rigidly (x, y, yaw, ... free around
the nearest curated registration of the clip), then joints are solved with a strong temporal term.
Writes data/out/rig/walk_<clip8>.jsonl, walk_<clip8>_strip.jpg, emma_rig_walk_camera.glb (camera-aligned; display.py grounds it).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch

from emma3d.refine.frames import make_crop
from emma3d.refine.register import make_target
from .fit_poses import PAWS, evaluate, optimise, overlay
from .gltf import write_glb
from .pose import OUT, asset_offset
from .rig import Rig

ROOT = Path(__file__).resolve().parents[2]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--walk', default=str(ROOT / 'data/sets/walk_ec54abf5'))
    ap.add_argument('--f0', type=int, default=122)
    ap.add_argument('--f1', type=int, default=130)
    a = ap.parse_args()
    rig = Rig.load(OUT / 'emma_rig.npz')
    reg = json.loads((ROOT / 'data/out/refine/best_walk/registrations.json').read_text())
    s = float(reg['scale_tiles_per_unit'])
    off = asset_offset()
    rows = [json.loads(l) for l in (Path(a.walk) / 'rows.jsonl').read_text().splitlines() if l.strip()]
    rows = [r for r in rows if a.f0 <= r['frame_index_24fps'] <= a.f1]
    clip = rows[0]['clip_id']
    idx = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/foodcam/index.jsonl').read_text().splitlines() if l.strip()}
    regs = [(idx[f['id']]['frame_index_24fps'], f) for f in reg['frames'] if f['clip_id'] == clip]
    paw_idx = [rig.names.index(n) for n in PAWS]
    jb = rig.joints(rig.R_bind[None])
    paw_h = float(((jb[0, paw_idx, 2] - off[2]) * s).sort().values[:2].mean())
    F = []
    for r in rows:
        c = make_crop(r, 640)
        K = c['K'].copy()
        K[:2] *= 256 / 640
        near = min(regs, key=lambda kf: abs(kf[0] - r['frame_index_24fps']))[1]
        F.append(dict(id=r['id'], clip=clip, ts=r['ts_ms'], p=np.array(near['pose'], np.float32), crop=c,
                      tg=make_target(c, 256), K=K, Vw=c['Vw'], view=r['view'], posture='walking', paw_h=paw_h,
                      animer_pose=rig.R_bind[1:].cpu().numpy(), accepted=True))
    st1 = optimise(rig, F, s, off, 256, 200, 'bind', fixed_delta=True, pscale_mult=8.0)
    for f, p in zip(F, st1['p'].cpu().numpy()):
        f['p'] = p
    st2 = optimise(rig, F, s, off, 256, 300, 'bind', temporal_w=2.0)
    ev_r = evaluate(rig, F, rig.R_bind[None].repeat(len(F), 1, 1, 1), st1['p'], s, off)
    ev_p = evaluate(rig, F, st2['R'], st2['p'], s, off)
    tag = clip[:8]
    lines = []
    for i, f in enumerate(F):
        lines.append(json.dumps(dict(id=f['id'], ts_ms=f['ts'], R=st2['R'][i].cpu().numpy().round(6).tolist(),
                                     p=st2['p'][i].cpu().numpy().tolist(), Vw=f['Vw'].tolist(), K=f['K'].tolist(), K_res=256,
                                     iou_rigid=ev_r[i]['iou_plain'], iou_posed=ev_p[i]['iou_plain'])))
    (OUT / f'walk_{tag}.jsonl').write_text('\n'.join(lines) + '\n')
    strip = [overlay(f, rig, st2['R'][i], st2['p'][i], s, off, res=256, rigid=(rig.R_bind, st1['p'][i]))
             for i, f in enumerate(F)]
    cv2.imwrite(str(OUT / f'walk_{tag}_strip.jpg'), cv2.cvtColor(np.concatenate(strip, 0), cv2.COLOR_RGB2BGR))
    t0 = F[0]['ts']
    keys = []
    for i, f in enumerate(F):
        R = st2['R'][i].cpu().numpy().copy()
        R[0] = rig.R_bind[0].cpu().numpy()
        keys.append(((f['ts'] - t0) / 1000.0, R))
    canon = OUT / 'emma_rig_canonical.npz'  # export on the MESH track's rest mesh when it is bound
    write_glb(OUT / 'emma_rig_walk_camera.glb', Rig.load(canon) if canon.exists() else rig, animations={f'walk_{tag}': keys})
    print(f'{len(F)} frames over {(F[-1]["ts"] - t0) / 1000:.2f} s; plain IoU rigid {np.median([e["iou_plain"] for e in ev_r]):.3f}'
          f' -> posed {np.median([e["iou_plain"] for e in ev_p]):.3f}')


if __name__ == '__main__':
    main()
