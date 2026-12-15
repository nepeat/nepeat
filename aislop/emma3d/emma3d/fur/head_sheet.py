"""Side-by-side head sheets: the gallery photo cropped to the head camera's framing | the furred model rendered from that
camera (groom_pose --cams head_cams_v45.json) | 50 % overlay, with her matte outline (green) and the render's alpha-0.5
outline (magenta) drawn on the photo and the render. Panels --px square (the head cameras' crop).

  env/run base python -m emma3d.fur.head_sheet --render DIR/PREFIX [--cams head_cams_v45.json] [--out review_v45]
        [--only view,view] [--tag _v45]

Also prints, per view, the outline offset in the head box (mm at the head, + = render beyond her matte), measured along
her matte outline inside the crop: distance from each matte-outline pixel to the render's outline, signed by whether
that pixel is inside the render.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def crop(img, box, px):
    x0, y0, x1, y1 = box
    k = px / (x1 - x0)
    M = np.array([[k, 0, -x0 * k], [0, k, -y0 * k]], np.float32)
    return cv2.warpAffine(img, M, (px, px), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC, borderValue=(40, 40, 40))


def outline(mask):
    cs, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    return cs


def main():
    from emma3d.paint.mv_views import full_mask
    ap = argparse.ArgumentParser()
    ap.add_argument('--render', required=True, help='DIR/PREFIX of the renders (PREFIX_<view>.png)')
    ap.add_argument('--cams', default=str(ROOT / 'data/out/fur/groom2/head_cams_v45.json'))
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom2/review_v45'))
    ap.add_argument('--only', default='')
    ap.add_argument('--tag', default='_v45')
    ap.add_argument('--bg', type=int, default=118)
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    rows = {}
    for c in json.loads(Path(a.cams).read_text()):
        if a.only and c['id'] not in a.only.split(','):
            continue
        rp = Path(f"{a.render}_{c['id']}.png")
        if not rp.exists():
            continue
        img = cv2.imread(c['source_image'])
        if img.shape[1] != c['image_wh'][0]:
            img = cv2.resize(img, tuple(c['image_wh']), interpolation=cv2.INTER_AREA)
        mt = full_mask(idx[c['index']], img.shape)
        px = c['W']
        ph = crop(img, c['crop'], px)
        pm = crop(mt, c['crop'], px) > 127
        R = cv2.imread(str(rp), cv2.IMREAD_UNCHANGED)
        al = R[..., 3:].astype(np.float32) / 255
        rr = (R[..., :3] * al + a.bg * (1 - al)).astype(np.uint8)
        rm = al[..., 0] > 0.5
        ov = cv2.addWeighted(ph, 0.5, rr, 0.5, 0)
        for I in (ph, rr, ov):
            cv2.drawContours(I, outline(pm), -1, (0, 220, 0), 2)
            cv2.drawContours(I, outline(rm), -1, (220, 0, 220), 2)
        # offsets along her outline (px -> mm at the head: eye distance 41 mm over the photo's eye distance)
        lm = c['photo_landmarks']
        mm_px = None
        if 'eye_left' in lm and 'eye_right' in lm:
            mm_px = 41.0 / (np.linalg.norm(np.subtract(lm['eye_left'], lm['eye_right'])) * c['scale'])
        dt_out = cv2.distanceTransform((~rm).astype(np.uint8), cv2.DIST_L2, 5)
        dt_in = cv2.distanceTransform(rm.astype(np.uint8), cv2.DIST_L2, 5)
        cs = outline(pm)
        pts = np.concatenate([q[:, 0] for q in cs]) if cs else np.zeros((0, 2), int)
        pts = pts[(pts[:, 0] > 3) & (pts[:, 0] < px - 4) & (pts[:, 1] > 3) & (pts[:, 1] < px - 4)]
        d = np.where(rm[pts[:, 1], pts[:, 0]], dt_in[pts[:, 1], pts[:, 0]], -dt_out[pts[:, 1], pts[:, 0]])
        st = dict(n=int(len(d)), median_px=float(np.median(d)) if len(d) else None, p25_px=float(np.percentile(d, 25)) if len(d) else None,
                  p75_px=float(np.percentile(d, 75)) if len(d) else None, mm_per_px=mm_px,
                  iou=float((pm & rm).sum() / max((pm | rm).sum(), 1)))
        if mm_px:
            st.update(median_mm=round(st['median_px'] * mm_px, 1), p25_mm=round(st['p25_px'] * mm_px, 1), p75_mm=round(st['p75_px'] * mm_px, 1))
        rows[c['id']] = st
        bar = np.full((44, px * 3, 3), 0, np.uint8)
        cv2.putText(bar, f"{c['id']}   photo | furred model, same camera | 50 % overlay   green: her matte, magenta: render alpha 0.5", (10, 30), 0, 0.8, (255, 255, 255), 2)
        sheet = np.vstack([bar, np.hstack([ph, rr, ov])])
        name = c['id'].split('__')[0]
        cv2.imwrite(str(out / f'head_{name}{a.tag}.jpg'), sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])
        print(name, json.dumps({k: v for k, v in st.items() if k in ('median_mm', 'p25_mm', 'p75_mm', 'iou')}))
    (out / f'head_offsets{a.tag}.json').write_text(json.dumps(rows, indent=1))


if __name__ == '__main__':
    main()
