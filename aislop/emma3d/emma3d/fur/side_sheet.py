"""Whole cat, level and side-on: the photo (ph_IMG_3207_jpg, from her right, body ruler scale 1.2762 px/mm) beside the
model in 'stand' rendered orthographic at the same mm per pixel (groom_pose --gallery side_views_v45.json); the render is
placed so its feet line and its torso centre (mask columns of the middle height band) meet the photo's. Panels are the
photo crop around her and the same crop of the render, plus an overlay of both outlines.

  env/run base python -m emma3d.fur.side_sheet --render data/out/fur/groom2/side_v45/g_IMG_3207.png [--scale 2]
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def torso(m, ppm, d_mm=100.0):
    """The torso alone: an opening with a disc of d_mm removes the legs, the tail plume (70 mm across) and the neck."""
    k = int(round(d_mm * ppm)) | 1
    return cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))) > 0


def floor_rump(m, ppm, rear_left=True):
    """Anchor: the floor line (lowest pixel of the paws) and the rump (rearmost column of the torso)."""
    ys, xs = np.nonzero(m)
    t = torso(m, ppm)
    tx = np.nonzero(t.any(0))[0]
    return float(tx.min() if rear_left else tx.max()), float(ys.max())


def band_centre(m):
    ys, xs = np.nonzero(m)
    y0, y1 = ys.min(), ys.max()
    sel = (ys > y0 + 0.35 * (y1 - y0)) & (ys < y0 + 0.65 * (y1 - y0))
    return float(np.median(xs[sel])), float(y1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--render', required=True)
    ap.add_argument('--photo', default='ph_IMG_3207_jpg')
    ap.add_argument('--scale', type=float, default=2.0, help='render px per photo px')
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom2/review_v45/side_IMG_3207_stand.jpg'))
    ap.add_argument('--bg', type=int, default=118)
    ap.add_argument('--anchor', default='floor_rump', choices=['floor_rump', 'torso_centre'])
    ap.add_argument('--label', default="model, level side-on at the photo's mm/px")
    a = ap.parse_args()
    idx = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()}
    e = idx[a.photo]
    img = cv2.imread(e['source_image'])
    if img.shape[1] != e['image_wh'][0]:
        img = cv2.resize(img, tuple(e['image_wh']), interpolation=cv2.INTER_AREA)
    from emma3d.paint.mv_views import full_mask
    mk = full_mask(e, img.shape)
    s = a.scale
    ph = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
    pm = cv2.resize(mk, None, fx=s, fy=s, interpolation=cv2.INTER_NEAREST) > 127
    R = cv2.imread(a.render, cv2.IMREAD_UNCHANGED)
    al = R[..., 3].astype(np.float32) / 255
    rm = al > 0.5
    if a.anchor == 'floor_rump':      # as the body ruler overlays: the feet on her floor line, the rump on her rump
        (pcx, pby), (rcx, rby) = floor_rump(pm, 1.2762 * s), floor_rump(rm, 1.2762 * s)
    else:
        (pcx, pby), (rcx, rby) = band_centre(pm), band_centre(rm)
    M = np.float32([[1, 0, pcx - rcx], [0, 1, pby - rby]])
    H_, W_ = ph.shape[:2]
    Rw = cv2.warpAffine(R, M, (W_, H_), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
    al = Rw[..., 3:].astype(np.float32) / 255
    rr = (Rw[..., :3] * al + a.bg * (1 - al)).astype(np.uint8)
    rm = al[..., 0] > 0.5
    ys, xs = np.nonzero(pm | rm)
    pad = int(40 * s)
    x0, x1 = max(0, xs.min() - pad), min(W_, xs.max() + pad); y0, y1 = max(0, ys.min() - pad), min(H_, ys.max() + pad)
    P_, Q_ = ph[y0:y1, x0:x1].copy(), rr[y0:y1, x0:x1].copy()
    pm_, rm_ = pm[y0:y1, x0:x1], rm[y0:y1, x0:x1]
    ov = cv2.addWeighted(P_, 0.5, Q_, 0.5, 0)
    for I in (P_, Q_, ov):
        cv2.line(I, (0, int(pby) - y0), (I.shape[1], int(pby) - y0), (0, 0, 255), 1)
        cv2.line(I, (int(pcx) - x0, 0), (int(pcx) - x0, I.shape[0]), (0, 0, 255), 1)
        for m_, col in ((pm_, (0, 220, 0)), (rm_, (220, 0, 220))):
            cs, _ = cv2.findContours(m_.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            cv2.drawContours(I, cs, -1, col, 2)
    # heights in mm (photo px/mm from the body ruler, x scale)
    ppm = 1.2762 * s
    def prof(m):
        cols = np.nonzero(m.any(0))[0]
        return {'length_mm': round((cols.max() - cols.min()) / ppm, 1), 'height_mm': round((np.ptp(np.nonzero(m.any(1))[0])) / ppm, 1)}
    info = {'photo': prof(pm_), 'render': prof(rm_), 'iou': round(float((pm_ & rm_).sum() / max((pm_ | rm_).sum(), 1)), 3)}
    bar = np.zeros((44, P_.shape[1] * 3, 3), np.uint8)
    cv2.putText(bar, f"IMG_3207 (level, her right) | {a.label} | overlay; anchored at {a.anchor} (red lines)   green: her matte, magenta: render   {json.dumps(info)}", (10, 30), 0, 0.7, (255, 255, 255), 2)
    sheet = np.vstack([bar, np.hstack([P_, Q_, ov])])
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(a.out, sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])
    print(json.dumps(info))


if __name__ == '__main__':
    main()
