"""Multi-view head measurement set from the gallery photos (data/out/paint/head2/views.json).

  env/run base python -m emma3d.paint.mv_views PICKS_JSON

PICKS_JSON holds, per indexed photo, hand picks read off 800-px gridded zooms of a head box (tile coordinates, so
native = box origin + tile / (800 / max box side)): visible landmarks, short-fur outline arcs and long-fur outline arcs,
each arc given as (start, via, end) and traced along the photo matte's outer contour. Writes views.json with everything in
full-image pixel coordinates, plus a native-resolution head crop and matte per view.
Landmark names: eye_right / eye_left (her right / left eye centre), nose_tip, chin (front of the lower lip / chin),
ear_tip_right / ear_tip_left. Short fur = ear edges, crown between the ears, forehead / nose bridge, muzzle and chin front
(constrains the surface); long fur = cheek ruff, neck ruff, nape (constrains only the groom).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
PH = ROOT / 'data/sets/photos'
OUT = ROOT / 'data/out/paint/head2'


def full_mask(rec, shape):
    m = cv2.imread(str(PH / rec['mask']), cv2.IMREAD_GRAYSCALE)
    if m.shape[:2] == shape[:2]:
        return m
    full = np.zeros(shape[:2], np.uint8)
    x0, y0, x1, y1 = rec['crop_xyxy']
    m = cv2.resize(m, (x1 - x0, y1 - y0)) if m.shape != (y1 - y0, x1 - x0) else m
    sx0, sy0 = max(x0, 0), max(y0, 0)
    sub = m[sy0 - y0:, sx0 - x0:][:min(y1, shape[0]) - sy0, :min(x1, shape[1]) - sx0]
    full[sy0:sy0 + sub.shape[0], sx0:sx0 + sub.shape[1]] = sub
    return full


def arc(contour, a, via, b, shape):
    c = contour[:, 0, :].astype(np.float32)
    ia, iv, ib = (int(np.argmin(((c - np.array(p)) ** 2).sum(1))) for p in (a, via, b))
    n = len(c)
    fwd = [(ia + k) % n for k in range((ib - ia) % n + 1)]
    pts = c[fwd] if iv in fwd else c[[(ia - k) % n for k in range((ia - ib) % n + 1)]]
    H, W = shape[:2]
    keep = (pts[:, 0] > 2) & (pts[:, 1] > 2) & (pts[:, 0] < W - 3) & (pts[:, 1] < H - 3)   # not the frame edge
    return pts[keep]


def main():
    src = json.loads(Path(sys.argv[1]).read_text())
    boxes = json.loads(Path(sys.argv[2]).read_text())
    idx = [json.loads(l) for l in (PH / 'index.jsonl').read_text().splitlines()]
    (OUT / 'crops').mkdir(parents=True, exist_ok=True)
    views = {}
    for k, p in src['P'].items():
        rec = idx[int(k)]; b = boxes[k]['box']
        img = cv2.imread(rec['source_image']); H, W = img.shape[:2]
        z = 800.0 / max(b[2] - b[0], b[3] - b[1])
        to_full = lambda t: [b[0] + t[0] / z, b[1] + t[1] / z]
        m = full_mask(rec, img.shape)
        cs, _ = cv2.findContours((m > 127).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cont = max(cs, key=cv2.contourArea)
        name = f"{src['VIEWNAME'][k]}__{rec['id']}"
        v = dict(index=int(k), photo_id=rec['id'], source_image=rec['source_image'], image_wh=[W, H], head_box=b,
                 view=src['VIEWNAME'][k], body_view_label=rec.get('view'), init_az_el_deg=p['init'],
                 landmarks={n: to_full(t) for n, t in p['lm'].items()},
                 short_fur_outline=[arc(cont, to_full(a), to_full(v_), to_full(e), img.shape).round(1).tolist() for a, v_, e in p['short']],
                 long_fur_outline=[arc(cont, to_full(a), to_full(v_), to_full(e), img.shape).round(1).tolist() for a, v_, e in p['long']])
        cv2.imwrite(str(OUT / 'crops' / f'{name}.jpg'), img[b[1]:b[3], b[0]:b[2]], [cv2.IMWRITE_JPEG_QUALITY, 97])
        cv2.imwrite(str(OUT / 'crops' / f'{name}_matte.png'), m[b[1]:b[3], b[0]:b[2]])
        v['crop'] = f'crops/{name}.jpg'; v['matte'] = f'crops/{name}_matte.png'
        views[name] = v
        print(name, {kk: len(x) for kk, x in (('lm', v['landmarks']), ('short', sum(v['short_fur_outline'], [])), ('long', sum(v['long_fur_outline'], [])))})
    (OUT / 'views.json').write_text(json.dumps(dict(
        note='head measurement set: gallery photos, hand-picked; coordinates are full-image pixels of source_image; '
             'outlines traced on the photo matte (data/sets/photos/masks). Landmarks are the visible subset.',
        views=views), indent=1))


if __name__ == '__main__':
    main()
