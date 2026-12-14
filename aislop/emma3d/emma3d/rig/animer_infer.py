"""AniMer+ (github.com/AniMerPlus/AniMerPlus @ bddb074, MIT; SMAL files non-commercial) on images with known boxes.

Runs in the animerplus venv (torch 2.4, pytorch3d):
  env/run animerplus python -m emma3d.rig.animer_infer --list jobs.json --out result.npz
jobs.json: [{"id": ..., "image": path, "box": [x0,y0,x1,y1]}, ...]
result.npz: ids, global_orient (N,3,3), pose (N,34,3,3), betas (N,41), cam_t (N,3) in AniMer's crop camera
(focal = FOCAL_LENGTH / IMAGE_SIZE * crop px), box_center (N,2), box_size (N,), img_size (N,2).
Vertices = SMAL(betas, [global_orient, pose]) in an OpenCV camera frame (x right, y down, z forward) of the crop.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
AMR = ROOT / 'data/src/AniMerPlus'
CKPT = ROOT / 'data/weights/animerplus/AniMerPlus/checkpoints/checkpoint.ckpt'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--list', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--batch', type=int, default=16)
    a = ap.parse_args()
    a.list, a.out = str(Path(a.list).resolve()), str(Path(a.out).resolve())
    sys.path.insert(0, str(AMR))
    import os
    os.chdir(AMR)  # config paths (data/smal/...) are relative to the repo
    from amr.models import load_amr
    from amr.utils import recursive_to
    from amr.datasets.vitdet_dataset import ViTDetDataset
    model, cfg = load_amr(str(CKPT))
    model = model.cuda().eval()
    jobs = json.loads(Path(a.list).read_text())
    res = {k: [] for k in ['global_orient', 'pose', 'betas', 'cam_t', 'box_center', 'box_size', 'img_size']}
    ids = []
    cache = {}
    items = []
    for j in jobs:
        if j['image'] not in cache:
            cache.clear()
            cache[j['image']] = cv2.cvtColor(cv2.imread(j['image']), cv2.COLOR_BGR2RGB)
        ds = ViTDetDataset(cfg, cache[j['image']], np.array([j['box']], np.float32), np.zeros(1, np.int64))
        items.append(ds[0])
        ids.append(j['id'])
        if len(items) == a.batch or j is jobs[-1]:
            batch = recursive_to(torch.utils.data.default_collate(items), 'cuda')
            with torch.no_grad():
                out = model(batch)
            out = out['smal_output'] if 'smal_output' in out else out
            p = out['pred_params']
            res['global_orient'].append(p['global_orient'].reshape(-1, 3, 3).cpu().numpy())
            res['pose'].append(p['pose'].reshape(-1, 34, 3, 3).cpu().numpy())
            res['betas'].append(p['betas'].reshape(-1, 41).cpu().numpy())
            res['cam_t'].append(out['pred_cam_t'].cpu().numpy())
            for k in ['box_center', 'box_size', 'img_size']:
                res[k].append(batch[k].float().cpu().numpy())
            items = []
    np.savez(a.out, ids=np.array(ids), focal=float(cfg.SMAL.FOCAL_LENGTH), image_size=int(cfg.MODEL.IMAGE_SIZE),
             **{k: np.concatenate(v) for k, v in res.items()})
    print('animer+:', len(ids), 'items ->', a.out)


if __name__ == '__main__':
    main()
