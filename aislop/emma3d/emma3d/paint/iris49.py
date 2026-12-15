"""Iris textures for the v4.9 eyeballs, from her sharpest eye crops: colour measured after white balance on her white
fur (not desaturated), a radial structure, a dark limbal ring and a medium round pupil.

  env/run base python -m emma3d.paint.iris49 [--out data/out/paint/head2/final49]

Mapping (unchanged): orthographic front view of the ball, texture centre on the gaze axis, half-width = ball radius,
u right, v down seen from the front; the iris edge at IRIS_R = 0.84 of the half-width, which the v4.9 eye UVs
(uv radius = off-axis distance / (2 x 11 mm) x 1.0807) put 8.55 mm off the gaze axis on the 11 mm ball (17.1 mm
across, a cat's iris), i.e. on the lid opening; checked in renders against IMG_1719, 2957, PXL_20220318 and 9845.

Colour per eye: outer iris = the median of the mid-iris (0.66-0.86 of the iris radius, lid shadow and catchlight out) in the lamp-lit front
portrait (IMG_1719, yellow-green); inner iris (pupil to collarette) = the hue and chroma of the same in the daylight 3/4 photo (amber), at the outer
lightness - 6 (that photo is backlit and darker overall);
both white-balanced on her white fur like every paint source. Structure: radial fibres (angular noise stretched along
the radius), a lighter collarette, darker crypts just outside it, and the limbal ring over the outer 12 %.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from skimage.color import lab2rgb, rgb2lab

from .mv_eyes import GEOM
from .mv_measure import H2, ROOT
from .mv_paint import ref_white, white_of
from .mv_views import full_mask

IRIS_R = 0.84
PUPIL_R = 0.50
TEX = 1024


def iris_pixels(img, c, iod):
    """Visible iris pixels around the picked eye centre: the annulus between the photo's pupil and limbus, no
    catchlight, no lid shadow, no pupil; returns the median Lab of the mid-iris and an annotated crop."""
    ri = GEOM['iris_r_over_iod'] * iod
    up = 8; half = int(np.ceil(1.3 * ri)) + 2
    x0, y0 = int(round(c[0])) - half, int(round(c[1])) - half
    crop = cv2.resize(img[y0:y0 + 2 * half, x0:x0 + 2 * half], None, fx=up, fy=up, interpolation=cv2.INTER_CUBIC)
    cx, cy = (c[0] - x0) * up, (c[1] - y0) * up; R_ = ri * up
    yy, xx = np.mgrid[0:crop.shape[0], 0:crop.shape[1]]
    rho = np.hypot(xx - cx, yy - cy) / R_
    lab = rgb2lab(np.clip(crop, 0, 1))
    L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]
    ch = np.hypot(A, B)
    # mid-iris only: the lit iris between her (large) pupil and the limbus, eroded 2 photo px so the pupil edge, the
    # limbal ring and the lid shadow drop out; no catchlight, no fur (fur is outside rho 0.8 or too pale)
    m = (rho > 0.25) & (rho < 0.8) & (L > 42) & (L < 85) & (B > 10) & (ch > 12)
    m = cv2.erode(m.astype(np.uint8), np.ones((2 * up + 1, 2 * up + 1), np.uint8)).astype(bool)
    sel = m & (L <= np.quantile(L[m], 0.9)) if m.sum() > 50 else m
    chk = (np.clip(crop, 0, 1) * 255).astype(np.uint8).copy()
    chk[sel] = (0.5 * chk[sel] + [0, 127, 127]).astype(np.uint8)
    cv2.circle(chk, (int(cx), int(cy)), int(R_), (0, 255, 0), 2)
    return np.median(lab[sel].reshape(-1, 3), 0), int(sel.sum()), chk


def fbm_angular(th, rho, rng, octaves):
    """Radial fibres: noise in angle (periodic), slowly varying along the radius."""
    out = np.zeros_like(th)
    for k, amp in octaves:
        ph = rng.uniform(0, 2 * np.pi, 3)
        out += amp * np.sin(k * th + ph[0] + 1.5 * np.sin(3 * rho + ph[1])) * (0.6 + 0.4 * np.sin(7 * rho + ph[2]))
    return out


def make_tex(inner_lab, outer_lab, seed):
    T = TEX; rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:T, 0:T].astype(np.float32)
    r = np.hypot(xx - T / 2 + 0.5, yy - T / 2 + 0.5) / (IRIS_R * T / 2)      # 1 = iris edge
    th = np.arctan2(yy - T / 2 + 0.5, xx - T / 2 + 0.5)
    t = np.clip((r - PUPIL_R) / (1 - PUPIL_R), 0, 1)                         # 0 pupil edge .. 1 limbus
    w_in = np.clip((0.32 - t) / 0.10, 0, 1)                                   # inner zone -> outer zone
    lab = (inner_lab[None, None] * w_in[..., None] + outer_lab[None, None] * (1 - w_in[..., None])).astype(np.float64)
    fib = fbm_angular(th, t, rng, [(k, 1.0 / np.sqrt(k)) for k in rng.integers(40, 220, 14)])
    fib = fib / np.abs(fib).max()
    lab[..., 0] += 3.5 * fib                                                  # fibres in lightness
    lab[..., 1:] *= (1 + 0.05 * fib)[..., None]
    coll = np.exp(-((t - 0.36) / 0.05) ** 2) * (0.7 + 0.3 * np.sin(18 * th + rng.uniform(0, 6)))
    lab[..., 0] += 3.0 * coll                                                 # collarette, scalloped
    crypt = np.exp(-((t - 0.48) / 0.05) ** 2) * np.clip(fbm_angular(th, t, rng, [(23, 1), (37, 0.6)]), 0, None)
    lab[..., 0] -= 4.0 * crypt
    lab[..., 0] -= 5.0 * np.exp(-((t - 0.02) / 0.04) ** 2)                    # pupillary ruff, a thin darker margin
    limb = np.clip((t - 0.86) / 0.14, 0, 1) ** 1.3
    lab[..., 0] = lab[..., 0] * (1 - 0.62 * limb); lab[..., 1:] *= (1 - 0.35 * limb)[..., None]
    rgb = np.clip(lab2rgb(lab), 0, 1)
    rim = rgb[(r > 0.97) & (r < 1.0)].mean(0)
    outside = np.clip((r - 1.0) / 0.06, 0, 1)[..., None]
    rgb = rgb * (1 - outside) + (rim * 0.75) * outside                        # under the lids
    px_mm = T * 1.0807 / 22.0                                                  # texture px per mm off the axis (v4.9 eye UVs)
    pup = np.clip((PUPIL_R - r) * IRIS_R * T / 2 / (0.3 * px_mm) + 0.5, 0, 1)[..., None]   # 0.3 mm feathered edge
    pup = pup * pup * (3 - 2 * pup)
    rgb = rgb * (1 - pup) + np.array([0.018, 0.016, 0.016]) * pup
    return (rgb * 255 + 0.5).astype(np.uint8)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=str(H2 / 'final49'))
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    views = json.loads((H2 / 'views.json').read_text())['views']
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    wref = ref_white()
    meas, crops = {}, []
    for vn in ('front__ph_IMG_1719_(1)_JPG', '34_left__ph_PXL_20220318_171139698.MP_jpg'):
        v = views[vn]; L = v['landmarks']
        img = cv2.cvtColor(cv2.imread(v['source_image']), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        g = wref / white_of(img, full_mask(idx[v['index']], img.shape) > 127)
        img = np.clip(img * g, 0, 1)
        iod = float(np.linalg.norm(np.array(L['eye_left']) - np.array(L['eye_right'])))
        for k in ('eye_left', 'eye_right'):
            lab, n, chk = iris_pixels(img, L[k], iod)
            nm = vn.split('__')[0] + '_' + k
            rgb = np.clip(lab2rgb(lab[None, None])[0, 0], 0, 1)
            meas[nm] = dict(lab=np.round(lab, 1).tolist(), hex='#%02x%02x%02x' % tuple((rgb * 255).round().astype(int)), pixels=n,
                            chroma=round(float(np.hypot(lab[1], lab[2])), 1))
            c2 = cv2.resize(cv2.cvtColor(chk, cv2.COLOR_RGB2BGR), (400, 400))
            cv2.putText(c2, f"{nm} {meas[nm]['hex']}", (6, 24), 0, 0.6, (0, 255, 0), 2)
            crops.append(c2)
            print(nm, meas[nm], flush=True)
    inner_m = np.array(meas['34_left_eye_left']['lab'])                     # the daylight eye that faces the camera
    texs = {}
    for k, s, seed in (('eye_left', 'L', 11), ('eye_right', 'R', 12)):
        outer = np.array(meas[f'front_{k}']['lab'])
        # the daylight photo is darker overall (window backlight): take its hue and chroma, at the portrait's lightness - 6
        # her 1719 hue (olive-yellow) throughout; the inner zone only a little darker and a quarter of the way to amber
        inner = np.array([outer[0] - 5, 0.75 * outer[1] + 0.25 * inner_m[1], 0.75 * outer[2] + 0.25 * inner_m[2]])
        tex = make_tex(inner, outer, seed)
        cv2.imwrite(str(out / f'iris_{s}.png'), cv2.cvtColor(tex, cv2.COLOR_RGB2BGR))
        texs[s] = cv2.resize(cv2.cvtColor(tex, cv2.COLOR_RGB2BGR), (400, 400))
    sheet = np.concatenate([np.concatenate(crops[:2] + [texs['L']], 1), np.concatenate(crops[2:4] + [texs['R']], 1)], 0)
    cv2.imwrite(str(out / 'iris_check.jpg'), sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])
    (out / 'iris49.json').write_text(json.dumps(dict(
        measured_after_fur_white_balance=meas, inner_from='34_left_eye_left (daylight)', outer_from='front_eye_left / front_eye_right (IMG_1719)',
        mapping=f'orthographic front view of the ball: centre on the gaze axis, half-width = ball radius, iris edge at {IRIS_R} of the '
                f'half-width (8.55 mm off the gaze axis on the 11 mm v4.9 ball), pupil {PUPIL_R} of the iris radius; u right, v down seen from the front',
        tex_px=TEX), indent=1))


if __name__ == '__main__':
    main()
