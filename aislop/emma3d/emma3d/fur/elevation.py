"""Camera elevation of a gallery photo (no calibration, no EXIF): from the vertical vanishing point.

  env/run base python -m emma3d.fur.elevation [ids ...] [--f35 26]
Long near-vertical line segments off her mask (door frames, cabinet and wall edges, furniture) are detected (LSD); a
RANSAC vanishing point of them gives the camera pitch, pitch = atan(f / (y_vp - c_y)) (looking down when the point is
below the image), and her elevation as seen from the camera = pitch + atan((y_her - c_y) / f), y_her = her mask's median
row. f is assumed from a phone main camera (--f35 mm, 35 mm-equivalent on the diagonal; the dataset copies carry no
EXIF), so the estimate moves with the lens: about +-5 deg for 22-35 mm. A silhouette search over the display poses
was tried first and rejected: her pose dominates the silhouette, the elevation hardly does.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DEFAULT = ['ph_IMG_0652_JPG', 'ph_IMG_2957_jpg', 'ph_IMG_4132_JPG', 'ph_PXL_20211211_212252022.PORTRAIT_jpg',
           'ph_20210319-7N5A6776_jpg']


def full_mask(r, h, w):
    mc = cv2.imread(str(ROOT / 'data/sets/photos' / r['mask']), cv2.IMREAD_GRAYSCALE) > 127
    x0, y0, x1, y1 = r['crop_xyxy']
    mc = cv2.resize(mc.astype(np.uint8), (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST) > 0
    m = np.zeros((h, w), bool)
    m[max(y0, 0):min(y1, h), max(x0, 0):min(x1, w)] = mc[max(-y0, 0):min(y1, h) - y0, max(-x0, 0):min(x1, w) - x0]
    return m


def estimate(r, f35=26.0, seed=0):
    I = cv2.imread(r['source_image'], cv2.IMREAD_GRAYSCALE)
    h, w = I.shape
    m = full_mask(r, h, w)
    f = f35 / 43.27 * np.hypot(w, h)
    cy = h / 2
    L = cv2.createLineSegmentDetector().detect(I)[0].reshape(-1, 4)
    d = L[:, 2:] - L[:, :2]
    ln = np.hypot(d[:, 0], d[:, 1])
    ang = np.degrees(np.arctan2(np.abs(d[:, 0]), np.abs(d[:, 1])))
    mid = ((L[:, :2] + L[:, 2:]) / 2).astype(int)
    oncat = m[np.clip(mid[:, 1], 0, h - 1), np.clip(mid[:, 0], 0, w - 1)]
    k = (ln > 0.08 * h) & (ang < 25) & ~oncat
    S, lk = L[k], ln[k]
    if len(S) < 3:
        return None
    Lh = np.cross(np.c_[S[:, :2], np.ones(len(S))], np.c_[S[:, 2:], np.ones(len(S))])
    Lh /= np.linalg.norm(Lh[:, :2], axis=1)[:, None]
    mp, dirs = (S[:, :2] + S[:, 2:]) / 2, S[:, 2:] - S[:, :2]
    rng = np.random.default_rng(seed)
    best = None
    for _ in range(2000):
        i, j = rng.choice(len(S), 2, replace=False)
        v = np.cross(Lh[i], Lh[j])
        v = v / v[2] if abs(v[2]) > 1e-9 else v / np.linalg.norm(v)
        dd = v[:2] - mp * v[2]
        c = np.abs((dd * dirs).sum(1)) / (np.linalg.norm(dd, axis=1) * np.linalg.norm(dirs, axis=1) + 1e-9)
        inl = np.degrees(np.arccos(np.clip(c, 0, 1))) < 1.0
        if best is None or (lk * inl).sum() > best[0]:
            best = ((lk * inl).sum(), inl)
    inl = best[1]
    v = np.linalg.svd(Lh[inl])[2][-1]
    vy = v[1] / v[2] if abs(v[2]) > 1e-12 else np.inf
    pitch = 0.0 if not np.isfinite(vy) else (np.degrees(np.arctan2(f, vy - cy)) if vy > cy else -np.degrees(np.arctan2(f, cy - vy)))
    y_her = float(np.median(np.nonzero(m)[0]))
    el = pitch + np.degrees(np.arctan((y_her - cy) / f))
    return dict(pitch_down=round(float(pitch), 1), elevation=round(float(el), 1), lines=int(k.sum()), inliers=int(inl.sum()),
                vp_y=None if not np.isfinite(vy) else round(float(vy)), f_px=round(float(f)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*', default=DEFAULT)
    ap.add_argument('--f35', type=float, default=26.0)
    ap.add_argument('--out', default=str(ROOT / 'data/out/fur/groom2/elevation.json'))
    a = ap.parse_args()
    rows = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines() if l.strip()}
    out = {}
    for pid in a.ids:
        res = {f35: estimate(rows[pid], f35) for f35 in (22.0, a.f35, 35.0)}
        out[pid] = dict(res[a.f35], elevation_range_22_35mm=[res[22.0]['elevation'], res[35.0]['elevation']]) if res[a.f35] else None
        print(pid, out[pid])
    Path(a.out).write_text(json.dumps(out, indent=1))


if __name__ == '__main__':
    main()
