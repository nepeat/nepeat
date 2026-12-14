"""Dense (24 fps) frames + SAM 3.1 masks for one walking segment of a food-camera clip, for the walk cycle.

Runs in emmanet's sam3 dev shell (ultralytics + SAM 3.1 weights live there; read-only use):
  nix develop --accept-flake-config /home/erin/nepeat/aislop/emmanet#sam3 -c python emma3d/rig/walk_masks.py CLIP F0 F1
Prompt boxes are interpolated from the curated rows of that clip (data/sets/foodcam/index.jsonl) and padded;
each mask's own box becomes the next frame's prompt. Writes data/sets/walk_<clip8>/{frames,masks}/ and rows.jsonl
in the index-row format emma3d.refine.frames.make_crop reads.
"""
import json
import os
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy import ndimage as ndi
from ultralytics import SAM

ROOT = Path(__file__).resolve().parents[2]
clip, f0, f1 = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
rows = sorted([json.loads(l) for l in open(ROOT / 'data/sets/foodcam/index.jsonl') if json.loads(l)['clip_id'] == clip],
              key=lambda r: r['frame_index_24fps'])
floor = {json.loads(l)['id']: json.loads(l) for l in open(ROOT / 'data/calib/foodcam_floor.jsonl')}
epoch = next(floor[r['id']]['epoch'] for r in rows if r['id'] in floor)
t0_ms = next(floor[r['id']]['ts_ms'] - r['time_in_clip_s'] * 1000 for r in rows if r['id'] in floor)
known = [(r['frame_index_24fps'], np.array(r['mask_box_xyxy'], float)) for r in rows]
out = ROOT / f'data/sets/walk_{clip[:8]}'
(out / 'frames').mkdir(parents=True, exist_ok=True)
(out / 'masks').mkdir(parents=True, exist_ok=True)
sam = SAM('/home/erin/nepeat/aislop/emmanet/data/weights/sam3.1_multiplex.pt')


def interp_box(i):
    ks = [k for k, _ in known]
    bs = [b for _, b in known]
    return np.array([np.interp(i, ks, [b[j] for b in bs]) for j in range(4)])


def clean(mk):
    lab, n = ndi.label(mk)
    if n == 0:
        return mk
    sizes = ndi.sum(mk, lab, range(1, n + 1))
    return ndi.binary_fill_holes(np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s >= 0.05 * sizes.max()]))


cap = cv2.VideoCapture(rows[0]['clip_path'])
fps = cap.get(cv2.CAP_PROP_FPS)
cap.set(cv2.CAP_PROP_POS_FRAMES, f0)
prev = None
lines = []
for i in range(f0, f1 + 1):
    ok, fr = cap.read()
    if not ok:
        break
    H, W = fr.shape[:2]
    b = interp_box(i) if prev is None else 0.5 * prev + 0.5 * interp_box(i)
    x0, y0, x1, y1 = b
    pw, ph = (x1 - x0) * 0.15, (y1 - y0) * 0.15
    cx0, cy0, cx1, cy1 = int(max(0, x0 - pw)), int(max(0, y0 - ph)), int(min(W, x1 + pw)), int(min(H, y1 + ph))
    crop = fr[cy0:cy1, cx0:cx1]
    bx = [max(0, x0 - 0.03 * (x1 - x0)) - cx0, max(0, y0 - 0.03 * (y1 - y0)) - cy0,
          min(W, x1 + 0.03 * (x1 - x0)) - cx0, min(H, y1 + 0.03 * (y1 - y0)) - cy0]
    res = sam(crop.copy(), bboxes=[bx], verbose=False)
    if res[0].masks is None or len(res[0].masks.data) == 0:
        print('nomask', i, flush=True)
        continue
    mk = clean(res[0].masks.data[0].cpu().numpy() > 0.5)
    full = np.zeros((H, W), np.uint8)
    full[cy0:cy1, cx0:cx1] = (mk[:cy1 - cy0, :cx1 - cx0] * 255).astype(np.uint8)
    ys, xs = np.nonzero(full)
    mb = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]
    prev = np.array(mb, float)
    fid = f'wk_{clip}_f{i:05d}'
    cv2.imwrite(str(out / 'frames' / f'{i:05d}.jpg'), fr, [cv2.IMWRITE_JPEG_QUALITY, 95])
    cv2.imwrite(str(out / 'masks' / f'{i:05d}.png'), full)
    cs = dict(left=mb[0] <= 1, top=mb[1] <= 1, right=mb[2] >= W - 2, bottom=mb[3] >= H - 2)
    lines.append(json.dumps(dict(id=fid, clip_id=clip, source_frame=str(out / 'frames' / f'{i:05d}.jpg'),
                                 mask=str(out / 'masks' / f'{i:05d}.png'), crop_xyxy=[0, 0, W, H], mask_box_xyxy=mb,
                                 clipped_sides=cs, clipped_by_frame_edge=any(cs.values()), frame_index_24fps=i,
                                 time_in_clip_s=i / fps, ts_ms=t0_ms + 1000 * i / fps, epoch=epoch,
                                 view=rows[0]['view'], posture='walking', mask_area_px=int(full.sum() / 255))))
    print(i, mb, flush=True)
(out / 'rows.jsonl').write_text('\n'.join(lines) + '\n')
print('wrote', len(lines), 'frames to', out)
