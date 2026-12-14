"""Silhouette check of the groom against her real masks, on the refinement track's rigid registrations (base venv).

  env/run base python -m emma3d.fur.fur_check cams  --out data/out/fur/groom/check        # cameras for Blender
  env/blender emma3d/fur/groom_render.py -- --blend <blend> --what silhouettes --cams .../cams.json --out .../fur
  env/blender emma3d/fur/groom_render.py -- --blend <blend> --what silhouettes --cams .../cams.json --out .../skin --no-fur 1
  env/run base python -m emma3d.fur.fur_check score --out data/out/fur/groom/check [--split verify|measure]

Cameras: camera_from_canon = Vw @ emma3d.asset.frame.world_from_canon(pose) at 320 px (the 640 px crop K halved).
Scores per frame with emma3d.fur.measure.frame_stats: silhouette IoU, and per region the median signed outline offset
(tiles; + = her outline beyond the model) and the zone IoU, the zone partition taken from the skin-only render
(regions = groom_regions.npz projected), the same partition for skin and fur.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import trimesh
from scipy.spatial import cKDTree

from emma3d.asset import frame as fr
from . import measure
from .body import REGIONS, ROOT

RES = 320


def cams(out):
    meas, ver = measure.split('walk')
    rows = []
    for split, frames in (('measure', meas), ('verify', ver)):
        crops = measure.crops_for(frames)
        for f, c in zip(frames, crops):
            M = c['Vw'] @ fr.world_from_canon(f['pose'])
            K = np.array(c['K'], float); K[:2] *= RES / 640.0
            # K stays in continuous pixel coordinates (pixel i spans [i, i+1]), as gsplat and Blender's camera use
            rows.append(dict(id=f['id'], split=split, view=f['view'], camera_from_canon=M.tolist(), K=K.tolist(), W=RES, H=RES))
    Path(out).mkdir(parents=True, exist_ok=True)
    (Path(out) / 'cams.json').write_text(json.dumps(rows))
    print(len(rows), 'cameras')


def alpha(path):
    im = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    return im[..., 3].astype(np.float32) / 255


def score(out, split, fur_dir='fur', skin_dir='skin'):
    out = Path(out)
    C = [c for c in json.loads((out / 'cams.json').read_text()) if c['split'] == split]
    rows = {r['id']: r for r in measure.index_rows()}
    m = trimesh.load(ROOT / 'data/out/asset/emma_rest.obj', process=False, force='mesh')
    V = np.asarray(m.vertices)
    reg = np.load(ROOT / 'data/out/fur/groom/groom_regions.npz')['region']
    sb, sf = [], []
    for c in C:
        crop = measure.load_crop(rows[c['id']])
        M, K = np.array(c['camera_from_canon']), np.array(c['K'])
        pc = V @ M[:3, :3].T + M[:3, 3]
        uv = pc[:, :2] / pc[:, 2:] * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]]
        a_s, a_f = alpha(out / skin_dir / f"sil_{c['id']}.png"), alpha(out / fur_dir / f"sil_{c['id']}.png")
        # region and depth maps of the skin render: nearest projected vertex (occlusion ignored: a partition only)
        yy, xx = np.mgrid[0:RES, 0:RES]
        tree = cKDTree(uv)
        _, j = tree.query(np.stack([xx.ravel() + 0.5, yy.ravel() + 0.5], 1))
        lab = reg[j].reshape(RES, RES); dep = pc[j, 2].reshape(RES, RES)   # camera_from_canon is in tiles already
        zone = measure.zone_map(a_s, lab)
        for a, store in ((a_s, sb), (a_f, sf)):
            A = cv2.resize(a, (measure.RES, measure.RES), interpolation=cv2.INTER_LINEAR)
            Z = cv2.resize(zone.astype(np.uint8), (measure.RES, measure.RES), interpolation=cv2.INTER_NEAREST)
            D = cv2.resize(dep.astype(np.float32), (measure.RES, measure.RES), interpolation=cv2.INTER_NEAREST)
            st = measure.frame_stats(crop, A, Z, D, K[0, 0] * measure.RES / RES, zone=Z)
            st.update(id=c['id'], view=c['view'])
            store.append(st)
    L = 0.777  # body length in tiles (walk asset, fur v1)
    Tb, Tf = measure.table(sb, L), measure.table(sf, L)
    ib, iF = np.array([s['iou'] for s in sb]), np.array([s['iou'] for s in sf])
    res = dict(split=split, n=len(C), iou_skin=float(np.median(ib)), iou_fur=float(np.median(iF)), fur_better=int((iF > ib).sum()),
               tail_ratio_skin=measure.tail_ratio(sb), tail_ratio_fur=measure.tail_ratio(sf), regions={})
    for r in REGIONS:
        if r in Tb and r in Tf:
            zb = [s['regions'][r]['zone_iou'] for s in sb if 'zone_iou' in s['regions'].get(r, {})]
            zf = [s['regions'][r]['zone_iou'] for s in sf if 'zone_iou' in s['regions'].get(r, {})]
            res['regions'][r] = dict(offset_skin=Tb[r]['median'], offset_fur=Tf[r]['median'],
                                     zone_iou_skin=float(np.mean(zb)), zone_iou_fur=float(np.mean(zf)))
    (out / f'score_{split}_{fur_dir}_vs_{skin_dir}.json').write_text(json.dumps(res, indent=1))
    print(json.dumps({k: v for k, v in res.items() if k != 'regions'}))
    for r, v in res['regions'].items():
        print(f"{r:9s} offset {v['offset_skin']:+.4f} -> {v['offset_fur']:+.4f} tiles   zone IoU {v['zone_iou_skin']:.3f} -> {v['zone_iou_fur']:.3f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['cams', 'score'])
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom/check'))
    ap.add_argument('--split', default='measure')
    ap.add_argument('--fur', default='fur')
    ap.add_argument('--skin', default='base', help="baseline + zone partition: 'base' (rest mesh as is) or 'skin' (shrunk, no fur)")
    a = ap.parse_args()
    cams(a.out) if a.cmd == 'cams' else score(a.out, a.split, a.fur, a.skin)


if __name__ == '__main__':
    main()
