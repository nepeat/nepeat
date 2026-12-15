"""Colour check of a furred render against her photo palette: per coat class, the median CIELAB colour of the render
pixels whose strand (or skin) root lies in that class (from the label pass of groom_render.py --labels), against the
photo palette (palette.json), with CIEDE2000.

  env/run base python -m emma3d.fur.palette_check --dir data/out/fur/groom2/color/r1 --beauty day --labels lab
Pixels: fully covered (label alpha > 0.98), membership of one class > 0.85 in the class map, beauty pixel not clipped.
'exposure-matched' scales the render's linear RGB by one factor so its white median L* equals the photos' (her photos
are exposed for her white coat); the raw numbers are reported too. --shade: also the shading-normalised medians
(render / the same view with all strands white, times her white albedo), which take the patches' places on the body
(white mostly underneath and in shade, cream on top) out of the comparison.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from skimage.color import deltaE_ciede2000, lab2rgb, rgb2lab

from .palette import CLASSES, OUT


def srgb_to_lin(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * x ** (1 / 2.4) - 0.055)


def collect(d, beauty, labels):
    px = {c: [] for c in CLASSES}
    per_view = {}
    for lp in sorted(Path(d).glob(f'{labels}_*.png')):
        name = lp.stem[len(labels) + 1:]
        bp = Path(d) / f'{beauty}_{name}.png'
        if not bp.exists():
            continue
        L = cv2.imread(str(lp), cv2.IMREAD_UNCHANGED)
        B = cv2.cvtColor(cv2.imread(str(bp))[..., :3], cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        if L.shape[:2] != B.shape[:2]:
            continue
        cov = L[..., 3] > 250
        W = cv2.cvtColor(L[..., :3], cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        ok = cov & (B.max(2) < 0.995)
        per_view[name] = {}
        for k, c in enumerate(CLASSES):
            sel = ok & (W[..., k] > 0.85)
            px[c].append(B[sel])
            per_view[name][c] = int(sel.sum())
    return {c: np.concatenate(v) if v else np.zeros((0, 3)) for c, v in px.items()}, per_view


def shading_normalised(d, beauty, labels, shade_dir, a_w):
    """Per pixel render / (the same view with every strand white, c = 1): the coat's relative reflectance with lighting
    and geometry divided out, times her white albedo; class medians in CIELAB."""
    px = {c: [] for c in CLASSES}
    for sp in sorted(Path(shade_dir).glob('calib_1.000_*.png')):
        name = sp.stem[len('calib_1.000_'):]
        bp, lp = Path(d) / f'{beauty}_{name}.png', Path(d) / f'{labels}_{name}.png'
        if not (bp.exists() and lp.exists()):
            continue
        L = cv2.imread(str(lp), cv2.IMREAD_UNCHANGED)
        B = srgb_to_lin(cv2.cvtColor(cv2.imread(str(bp)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255)
        S = srgb_to_lin(cv2.cvtColor(cv2.imread(str(sp)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255).mean(2, keepdims=True)
        W = cv2.cvtColor(L[..., :3], cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        ok = (L[..., 3] > 250) & (S[..., 0] > 0.05)
        rho = B / np.maximum(S, 1e-3) * a_w
        for k, c in enumerate(CLASSES):
            px[c].append(rho[ok & (W[..., k] > 0.85)])
    return {c: np.median(np.concatenate(v), 0) if v else None for c, v in px.items()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', required=True)
    ap.add_argument('--beauty', default='day')
    ap.add_argument('--labels', default='lab')
    ap.add_argument('--out', default=None)
    ap.add_argument('--shade', default=None, help='dir with calib_1.000_<view>.png (all-white strands, same views)')
    a = ap.parse_args()
    pal = json.loads((OUT / 'palette.json').read_text())['palette']
    px, per_view = collect(a.dir, a.beauty, a.labels)
    lin = {c: srgb_to_lin(v) for c, v in px.items()}
    # exposure: one factor on linear RGB putting the render's white median L* on the photos' white L*
    def med_lab(v, s=1.0):
        return np.median(rgb2lab(lin_to_srgb(v * s)[None])[0], 0)
    target_L = pal['white']['median'][0]
    lo, hi = 0.2, 5.0
    for _ in range(40):
        mid = (lo * hi) ** 0.5
        lo, hi = (mid, hi) if med_lab(lin['white'], mid)[0] < target_L else (lo, mid)
    s = (lo * hi) ** 0.5
    res = dict(n_pixels={c: int(len(v)) for c, v in px.items()}, per_view=per_view, exposure_factor=round(float(s), 3), classes={})
    for c in CLASSES:
        P = np.array(pal[c]['median'])
        raw, ex = med_lab(lin[c]), med_lab(lin[c], s)
        res['classes'][c] = dict(photo=P.round(2).tolist(), render_raw=raw.round(2).tolist(), render_exposure_matched=ex.round(2).tolist(),
                                 dE00_raw=round(float(deltaE_ciede2000(P[None], raw[None])[0]), 2),
                                 dE00_exposure_matched=round(float(deltaE_ciede2000(P[None], ex[None])[0]), 2),
                                 dE00_chroma_only=round(float(deltaE_ciede2000(P[None], np.r_[P[0], ex[1:]][None])[0]), 2))
    if a.shade:
        a_w = float(srgb_to_lin(lab2rgb(np.array(pal['white']['median'])[None, None])[0, 0]).max())
        sn = shading_normalised(a.dir, a.beauty, a.labels, a.shade, a_w)
        for c in CLASSES:
            if sn[c] is None:
                continue
            P = np.array(pal[c]['median'])
            lab = rgb2lab(lin_to_srgb(sn[c])[None, None])[0, 0]
            res['classes'][c]['render_shading_normalised'] = lab.round(2).tolist()
            res['classes'][c]['dE00_shading_normalised'] = round(float(deltaE_ciede2000(P[None], lab[None])[0]), 2)
            print(f"{c:6s} shading-normalised {lab.round(2).tolist()}  dE00 {res['classes'][c]['dE00_shading_normalised']}")
    out = Path(a.out) if a.out else Path(a.dir) / 'palette_check.json'
    out.write_text(json.dumps(res, indent=1))
    for c, v in res['classes'].items():
        print(f"{c:6s} photo {v['photo']}  render {v['render_raw']} (x{s:.2f}: {v['render_exposure_matched']})  dE00 raw {v['dE00_raw']}  exp-matched {v['dE00_exposure_matched']}  ab-only {v['dE00_chroma_only']}")
    print('pixels', res['n_pixels'])


if __name__ == '__main__':
    main()
