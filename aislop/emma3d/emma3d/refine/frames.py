"""Food-camera sightings as pinhole crops the rasteriser can compare against.

For each curated frame (data/sets/foodcam/index.jsonl): an undistorted, gravity-upright virtual pinhole crop around
her mask box (emma3d.calib.virtual_crop), with
  img (S,S,3) uint8, mask (S,S) uint8 (0/255, SAM cut-out), valid (S,S) bool (ray lands on the sensor),
  K (3,3) in gsplat's pixel convention, Vw (4,4) world(tile floor, z up)->crop camera (OpenCV axes).
Frames clipped by the image edge get their box extended past that edge, so the part of her that left the sensor
lands in the crop's invalid region (ignored by the losses) instead of outside the crop (where the fit could hide it).

  env/run base python -m emma3d.refine.frames [--size 640]     # caches data/out/refine/cache/crops_<S>/<id>.npz
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from emma3d.calib import load as load_cam, virtual_crop

ROOT = Path(__file__).resolve().parents[2]
SETS = ROOT / 'data/sets/foodcam'
FLOOR = ROOT / 'data/calib/foodcam_floor.jsonl'
CACHE = ROOT / 'data/out/refine/cache'


def index_rows():
    fl = {json.loads(l)['id']: json.loads(l) for l in FLOOR.read_text().splitlines() if l.strip()}
    rows = []
    for l in (SETS / 'index.jsonl').read_text().splitlines():
        if not l.strip():
            continue
        r = json.loads(l)
        f = fl.get(r['id'], {})
        r['ts_ms'], r['epoch'] = f.get('ts_ms'), f.get('epoch')
        rows.append(r)
    return rows


def crop_box(r, ext=0.6):
    x0, y0, x1, y1 = r['mask_box_xyxy']
    w, h = x1 - x0, y1 - y0
    cs = r.get('clipped_sides', {})
    if cs.get('left'): x0 -= ext * w
    if cs.get('right'): x1 += ext * w
    if cs.get('top'): y0 -= ext * h
    if cs.get('bottom'): y1 += ext * h
    return x0, y0, x1, y1


def make_crop(r, size=640):
    cam = load_cam(epoch=r['epoch']) if r.get('epoch') else load_cam(t_ms=r['ts_ms'])
    frame = cv2.cvtColor(cv2.imread(r['source_frame']), cv2.COLOR_BGR2RGB)
    H, W = frame.shape[:2]
    full = np.zeros((H, W), np.uint8)
    m = cv2.imread(str(SETS / r['mask']), cv2.IMREAD_GRAYSCALE)
    cx0, cy0 = int(r['crop_xyxy'][0]), int(r['crop_xyxy'][1])
    full[cy0:cy0 + m.shape[0], cx0:cx0 + m.shape[1]] = m[:H - cy0, :W - cx0]
    c = virtual_crop(frame, cam.lens, crop_box(r), (size, size), margin=0.08, up_cam=cam.up_cam,
                     interp=cv2.INTER_AREA if size < 700 else cv2.INTER_LINEAR)
    mk = cv2.remap(full, c['map'][..., 0], c['map'][..., 1], cv2.INTER_LINEAR, borderValue=0)
    K = c['K'].copy()
    K[0, 2] += 0.5
    K[1, 2] += 0.5
    Vw = np.eye(4)
    Vw[:3, :3] = c['R'] @ cam.R
    Vw[:3, 3] = c['R'] @ cam.t
    return dict(img=c['image'], mask=((mk > 127) * 255).astype(np.uint8), valid=c['valid'], K=K, Vw=Vw)


def load_crop(r, size=640):
    p = CACHE / f'crops_{size}' / f"{r['id']}.npz"
    if not p.exists():
        d = make_crop(r, size)
        p.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(p, **d)
    z = np.load(p)
    return {k: z[k] for k in z.files}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--size', type=int, default=640)
    a = ap.parse_args()
    rows = index_rows()
    bad = 0
    for i, r in enumerate(rows):
        try:
            load_crop(r, a.size)
        except Exception as e:  # noqa: BLE001
            bad += 1
            print('fail', r['id'], e)
    print(len(rows), 'rows', bad, 'failed')


if __name__ == '__main__':
    main()
