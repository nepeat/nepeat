"""Her eyes, measured on the sharpest frontal gallery photos: iris and pupil size (relative to the eye-centre distance),
iris colours (white-balanced to the p24 portrait), and an iris texture per eye for the eyeball's front cap.

  env/run base python -m emma3d.paint.mv_eyes [--views front__ front_below 34_left] [--out data/out/paint/head2/eyes]

Per eye: crop around the picked eye centre, iris = saturated yellow / amber / green pixels, pupil = the dark blob
inside it, catchlights (near-white blobs) inpainted. Circles from the iris contour (min enclosing circle of the largest
iris component, pupil filled in). The texture is the crop rescaled so the iris radius is IRIS_R of the half-width, the
iris continued outward as a dark limbal rim. Writes eye_measure.json, iris_<view>_<eye>.png, iris_L.png / iris_R.png
(the chosen ones) and a check sheet.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from .mv_measure import H2, ROOT
from .mv_paint import ref_white, white_of
from .mv_views import full_mask

IRIS_R = 0.84          # iris radius / texture half-width, the half-width being the ball radius (orthographic front view);
                       # = 2 x graft EYE iris_r (generated units, 0.5 = ball silhouette)
TEX = 512


def hexs(c):
    c = np.clip(np.asarray(c) * 255, 0, 255).round().astype(int)
    return '#%02x%02x%02x' % tuple(c)


# geometry read off gridded crops of the sharp front portrait (IMG_1719, interocular 110 px): iris diameter 45-46 px,
# eye opening 51 px wide and 38 px tall, pupil 27 x 29 px (dilated, lamp light); ratios to the eye-centre distance
GEOM = dict(iris_r_over_iod=0.205, open_w_over_iod=0.465, open_h_over_w=0.75, pupil_r_over_iris_photo=0.62)
PUPIL_R = 0.50          # rendered pupil radius / iris radius: medium and round (the owner's description), not the dilated 0.62
TEX = 512


def measure_eye(img, c, iod):
    """Iris colour profile and an iris texture around the picked eye centre (= iris centre within ~1.5 px)."""
    ri = GEOM['iris_r_over_iod'] * iod
    up = 8; half = int(np.ceil(1.15 * ri)) + 2
    x0, y0 = int(round(c[0])) - half, int(round(c[1])) - half
    crop = cv2.resize(img[y0:y0 + 2 * half, x0:x0 + 2 * half], None, fx=up, fy=up, interpolation=cv2.INTER_CUBIC)
    cx, cy = (c[0] - x0) * up, (c[1] - y0) * up; R_ = ri * up
    H, W = crop.shape[:2]
    yy, xx = np.mgrid[0:H, 0:W]; rho = np.hypot(xx - cx, yy - cy) / R_; th = np.arctan2(yy - cy, xx - cx)
    hsv = cv2.cvtColor((np.clip(crop, 0, 1) * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)
    v_, s_ = hsv[..., 2] / 255, hsv[..., 1] / 255
    lid_top = (yy - cy) < -0.62 * R_                                  # upper lid covers the top of the iris
    ok = ~((v_ > 0.8) & (s_ < 0.3)) & ~lid_top & (v_ > 0.18)          # no catchlight, lid or pupil
    prof = []
    for r0 in np.arange(0.0, 1.0, 0.05):
        m = ok & (rho >= r0) & (rho < r0 + 0.05)
        if m.sum() > 30:                                               # the brighter half: lid shadow and blur pull down
            px = crop[m]; lum = px.mean(1); px = px[lum >= np.median(lum)]
            prof.append(np.median(px, 0))
        else:
            prof.append(np.full(3, np.nan))
    prof = np.array(prof)
    good = ~np.isnan(prof[:, 0]) & (np.arange(20) * 0.05 >= GEOM['pupil_r_over_iris_photo'] + 0.03)
    first = np.argmax(good)
    prof[:first] = prof[first]                                         # inside the photo's pupil: extend the inner iris
    prof[~good & (np.arange(20) > first)] = np.nan
    for i in range(20):
        if np.isnan(prof[i, 0]):
            prof[i] = prof[i - 1]
    ring = lambda a, b: np.nanmedian(prof[int(a * 20):int(b * 20)], 0)
    prof[17:] = prof[16]                                               # past 0.85 the lids and fur creep in
    inner, outer = ring(0.66, 0.8), ring(0.8, 0.88)
    rim = outer * 0.32                                                 # her dark limbal ring
    # texture: polar resample of the photo where it is valid, radial profile elsewhere; medium round pupil
    T = TEX; ty, tx = np.mgrid[0:T, 0:T]; trho = np.hypot(tx - T / 2, ty - T / 2) / (IRIS_R * T / 2)
    tth = np.arctan2(ty - T / 2, tx - T / 2)
    # iris radius rho_t in [PUPIL_R, 1] maps to photo radius in [photo pupil + 0.03, 1]
    p0 = GEOM['pupil_r_over_iris_photo'] + 0.03
    rph = np.where(trho < 1, p0 + (trho - PUPIL_R) / (1 - PUPIL_R) * (1 - p0), trho)
    sx = (cx + rph * R_ * np.cos(tth)).astype(np.float32); sy = (cy + rph * R_ * np.sin(tth)).astype(np.float32)
    samp = cv2.remap(crop.astype(np.float32), sx, sy, cv2.INTER_LINEAR)
    okt = cv2.remap(ok.astype(np.float32), sx, sy, cv2.INTER_NEAREST) > 0.5
    profi = np.array([np.interp(np.clip(trho, 0, 0.999), np.arange(20) * 0.05 + 0.025, prof[:, k]) for k in range(3)]).transpose(1, 2, 0)
    detail = samp - cv2.GaussianBlur(samp, (0, 0), 6)                  # fibres, not the photo's shading
    tex = np.where((okt & (trho < 0.86))[..., None], profi + 0.8 * detail, profi)
    tex = np.where((trho < PUPIL_R)[..., None], np.array([0.025, 0.02, 0.02]), tex)
    edge = np.clip((trho - 0.9) / 0.1, 0, 1)[..., None]
    tex = tex * (1 - edge) + rim * edge
    tex = np.where((trho >= 1)[..., None], rim * np.clip(1.4 - 0.4 * trho, 0.4, 1)[..., None], tex)
    tex = (np.clip(tex, 0, 1) * 255).astype(np.uint8)
    chk = (np.clip(crop, 0, 1) * 255).astype(np.uint8).copy()
    cv2.circle(chk, (int(cx), int(cy)), int(R_), (0, 255, 0), 2)
    cv2.circle(chk, (int(cx), int(cy)), int(R_ * GEOM['pupil_r_over_iris_photo']), (255, 0, 255), 2)
    return dict(iris_inner=inner, iris_outer=outer, iris_rim=rim, profile=prof, tex=tex, crop=chk)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--views', nargs='*', default=['front__', 'front_below', 'front34_right', '34_left'])
    ap.add_argument('--out', default=str(H2 / 'eyes'))
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    views = json.loads((H2 / 'views.json').read_text())['views']
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    wref = ref_white()
    res, tiles = {}, []
    for vn, v in views.items():
        if not any(vn.startswith(p) for p in a.views):
            continue
        L = v['landmarks']
        if 'eye_left' not in L or 'eye_right' not in L:
            continue
        img = cv2.cvtColor(cv2.imread(v['source_image']), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        g = wref / white_of(img, full_mask(idx[v['index']], img.shape) > 127)
        img = np.clip(img * g, 0, 1)
        iod = float(np.linalg.norm(np.array(L['eye_left']) - np.array(L['eye_right'])))
        for k in ('eye_left', 'eye_right'):
            r = measure_eye(img, L[k], iod)
            if r is None:
                continue
            nm = f"{vn.split('__')[0]}_{k}"
            cv2.imwrite(str(out / f'iris_{nm}.png'), cv2.cvtColor(r['tex'], cv2.COLOR_RGB2BGR))
            cr = cv2.cvtColor(r['crop'], cv2.COLOR_RGB2BGR)
            t1 = cv2.resize(cr, (400, 400)); t2 = cv2.resize(cv2.cvtColor(r['tex'], cv2.COLOR_RGB2BGR), (400, 400))
            cv2.putText(t1, nm, (6, 22), 0, 0.6, (0, 255, 0), 2)
            tiles.append(np.concatenate([t1, t2], 1))
            res[nm] = {k_: hexs(r[k_]) for k_ in ('iris_inner', 'iris_outer', 'iris_rim')}
            res[nm]['iod_px'] = round(iod, 1)
            print(nm, res[nm], flush=True)
    sheet = np.concatenate([np.concatenate(tiles[i:i + 2] + [np.zeros_like(tiles[0])] * (2 - len(tiles[i:i + 2])), 1)
                            for i in range(0, len(tiles), 2)], 0)
    cv2.imwrite(str(out / 'eye_check.jpg'), sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])
    # the eyes the graft gets: iris textures from the sharp front portrait (lamp light, white-balanced to p24), colours
    # the median over the frontal views; sizes from GEOM
    import shutil
    for k, s in (('eye_left', 'L'), ('eye_right', 'R')):
        src = out / f'iris_front_{k}.png'
        if src.exists():
            shutil.copy(src, out / f'iris_{s}.png')
    cols = {c: np.median([[int(v[c][i:i + 2], 16) / 255 for i in (1, 3, 5)] for n, v in res.items() if n.startswith(('front_', 'front34'))], 0)
            for c in ('iris_inner', 'iris_outer', 'iris_rim')}
    cfg = dict(ball_r=0.245, proud=-0.0004, open_w=GEOM['open_w_over_iod'], open_h=GEOM['open_h_over_w'], tilt_deg=8.0,
               iris_r=round(GEOM['iris_r_over_iod'] / (2 * 0.245), 3), pupil_r=PUPIL_R, pupil_w_over_h=0.92,
               iris_inner=hexs(cols['iris_inner']), iris_outer=hexs(cols['iris_outer']), iris_rim=hexs(cols['iris_rim']),
               sclera='#3a2c1e')
    (out / 'eye_measure.json').write_text(json.dumps(dict(
        geometry_over_iod=GEOM, rendered_pupil_r_over_iris=PUPIL_R, per_view=res, graft_eye_cfg=cfg,
        textures=dict(L=str(out / 'iris_L.png'), R=str(out / 'iris_R.png'),
                      mapping=f'orthographic front view of the ball: texture centre on the gaze axis, half-width = ball radius, '
                              f'iris radius = {IRIS_R} of the half-width; u right, v down as seen from the front'),
        notes=['graft EYE: iris_r is in generated units (0.5 = ball silhouette) = iris radius / ball diameter',
               'proud < 0: the ball sits 0.4 mm under the lid surface so the lids overlap it (v3.2 bulged at +0.8 mm)',
               'iris colours are lit colours (white-balanced photo medians); daylight eyes (34_left) read more amber']), indent=1))


if __name__ == '__main__':
    main()
