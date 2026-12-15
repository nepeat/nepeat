"""Fur colour calibration: a furred render under neutral (uniform white) light should reproduce the flat albedo.

Renders (groom_render.py, calibrated cameras calib_cams_v46.json, Standard view, --light uniform):
  flat_<view>.png             --what flat: the albedo itself (emission, no fur)
  sweep/calib_<a>_<b>_<c>__<view>.png   --what calib: every strand (and the skin) one constant linear colour, a / b / c
                              per channel (the hair response is per channel under white light: three levels a render)
  <prefix>_<view>.png         --what keyframes: the furred model with its real colour transform

  env/run base python -m emma3d.fur.fur_calib fit --dir D [--out curves.json]   per patch response, inverse curves
  env/run base python -m emma3d.fur.fur_calib table --dir D --prefix P          Lab dE furred vs flat per patch, sheet

Patches: about a dozen uniform spots on the head and body (white muzzle, cream cheek, grey crown, white chest, dark
and cream body patches...), each a view, a pixel centre and a radius; the centre moves (within --search px) to the
most uniform spot of the flat albedo, so a patch never straddles a colour edge.
"""
from __future__ import annotations

import argparse
import glob
import json
import re
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]

# (name, view, x, y, radius px, group): group = the material that colours it (head = face / ruff layers, body = coat)
PATCHES = [
    ('white muzzle', 'front', 470, 650, 9, 'head'),
    ('white forehead', 'front', 550, 540, 9, 'head'),
    ('cream cheek (front)', 'front', 690, 545, 8, 'head'),
    ('grey-brown crown', 'front', 540, 445, 7, 'head'),
    ('white chest (front)', 'front', 540, 860, 22, 'body'),
    ('cream crown (profile)', 'profile_left', 470, 425, 9, 'head'),
    ('cream cheek (profile)', 'profile_left', 520, 560, 10, 'head'),
    ('white chest (profile)', 'profile_left', 450, 790, 22, 'body'),
    ('grey-brown flank', 'profile_left', 900, 600, 14, 'body'),
    ('cream-brown shoulder', 'profile_left', 790, 560, 14, 'body'),
    ('dark back patch', 'side_right_z', 620, 330, 14, 'body'),
    ('brown flank', 'side_right_z', 820, 560, 14, 'body'),
    ('grey nape', 'side_right_z', 920, 380, 14, 'body'),
    ('white belly', 'side_right_z', 640, 650, 10, 'body'),
    ('cream back', 'side_left_z', 720, 200, 14, 'body'),
    ('grey saddle', 'side_left_z', 480, 400, 14, 'body'),
    ('white flank', 'side_left_z', 950, 560, 14, 'body'),
]


def lin(bgr8):
    s = bgr8[..., ::-1].astype(float) / 255
    return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)


def lab(rgb_lin):
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    X = rgb_lin @ M.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(X > (6 / 29) ** 3, np.cbrt(X), X / (3 * (6 / 29) ** 2) + 4 / 29)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def load(path):
    im = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    return lin(im[..., :3]), im[..., 3].astype(float) / 255


def disk(shape, x, y, r):
    yy, xx = np.mgrid[:shape[0], :shape[1]]
    return (xx - x) ** 2 + (yy - y) ** 2 <= r * r


REF = 'rootflat'      # the reference: the root albedo of the strand seen at each pixel (groom_render --what rootflat)


def place(D, search=25):
    """Patch centres moved to the most uniform spot of the reference (lowest Lab spread, fully covered)."""
    out, cache = [], {}
    for name, view, x, y, r, grp in PATCHES:
        if view not in cache:
            rgb, al = load(D / f'{REF}_{view}.png')
            cache[view] = (lab(rgb), al)
        L, al = cache[view]
        yy, xx = np.mgrid[-r:r + 1, -r:r + 1]; k = xx ** 2 + yy ** 2 <= r * r
        best = (np.inf, x, y)
        for dy in range(-search, search + 1, 3):
            for dx in range(-search, search + 1, 3):
                cx, cy = x + dx, y + dy
                win = (slice(cy - r, cy + r + 1), slice(cx - r, cx + r + 1))
                if al[win][k].min() < 0.97:
                    continue
                s = L[win][k].std(0).sum() + 0.02 * np.hypot(dx, dy)
                if s < best[0]:
                    best = (s, cx, cy)
        out.append(dict(name=name, view=view, x=int(best[1]), y=int(best[2]), r=r, group=grp))
    return out


def patch_mean(path, p):
    rgb, al = load(path)
    m = disk(al.shape, p['x'], p['y'], p['r']) & (al > 0.99)
    return rgb[m].mean(0)


def fit(D, out):
    pts = place(D)
    lev = {}
    for f in sorted(glob.glob(str(D / 'sweep' / 'calib_*__*.png'))):
        g = re.match(r'calib_(.+)__(.+)\.png', Path(f).name)
        lev.setdefault(g.group(2), []).append(([float(v) for v in g.group(1).split('_')], f))
    res = {}
    for p in pts:
        a = patch_mean(D / f"{REF}_{p['view']}.png", p)
        cs, rs = [], []
        for levels, f in lev[p['view']]:
            r = patch_mean(f, p)
            cs += levels; rs += r.tolist()
        o = np.argsort(cs); cs, rs = np.array(cs)[o], np.array(rs)[o]
        rs = np.maximum.accumulate(rs)        # the response is monotone; noise only
        need = np.interp(a, rs, cs, right=np.nan)     # hair colour that renders the albedo (nan: out of reach)
        res[p['name']] = dict(p, albedo=a.tolist(), c=cs.tolist(), response=rs.tolist(), need=need.tolist())
        print(f"{p['name']:26s} {p['group']:4s} albedo {np.round(a, 3)}  R(1) {rs[-1]:.3f}  need {np.round(need, 3)}")
    curves = {}
    for grp in ('head', 'body'):
        A = np.concatenate([res[k]['albedo'] for k in res if res[k]['group'] == grp])
        C = np.concatenate([res[k]['need'] for k in res if res[k]['group'] == grp])
        # the group's mean response (the patches' responses averaged), inverted on a grid: one curve, every channel
        R_ = np.mean([np.interp(np.linspace(0, 1, 41), res[k]['c'], res[k]['response']) for k in res if res[k]['group'] == grp], 0)
        grid = np.linspace(0, 1, 41)
        xs = np.array([0.01, 0.02, 0.04, 0.07, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9])
        xs = xs[xs < R_[-1]]
        ys = np.interp(xs, R_, grid)
        curve = [[round(float(x), 4), round(float(y), 4)] for x, y in zip(xs, ys)] + [[round(float(R_[-1]), 4), 1.0]]
        curves[grp] = dict(curve=curve, response=[[round(float(g), 3), round(float(r), 4)] for g, r in zip(grid, R_)],
                           patch_albedo=A.round(4).tolist(), patch_need=np.nan_to_num(C, nan=1.0).round(4).tolist())
        print(grp, 'R(1)', round(float(R_[-1]), 3), 'curve', curve)
    Path(out).write_text(json.dumps(dict(patches=res, curves=curves), indent=1))
    for grp in ('head', 'body'):
        (Path(out).parent / f'precomp_{grp}.json').write_text(json.dumps(dict(
            curve=curves[grp]['curve'], _doc=f'{grp} fur: hair colour c = R^-1(albedo), R = the mean response of the {grp} patches '
            'under a uniform white world (fur_calib fit), linear light, every channel')))


def table(D, prefix, out_img=None):
    pts = place(D)
    rows = []
    for p in pts:
        a = patch_mean(D / f"{REF}_{p['view']}.png", p)
        s = patch_mean(D / f"flat_{p['view']}.png", p)
        r = patch_mean(D / f"{prefix}_{p['view']}.png", p)
        La, Lr, Ls = lab(a), lab(r), lab(s)
        dE = float(np.linalg.norm(La - Lr))
        rows.append(dict(name=p['name'], group=p['group'], view=p['view'], x=p['x'], y=p['y'], r=p['r'],
                         flat_lab=La.round(1).tolist(), skin_lab=Ls.round(1).tolist(), fur_lab=Lr.round(1).tolist(),
                         dE=round(dE, 1), dE_skin=round(float(np.linalg.norm(Ls - Lr)), 1), dL=round(float(Lr[0] - La[0]), 1),
                         dC=round(float(np.hypot(*Lr[1:]) - np.hypot(*La[1:])), 1)))
        print(f"{p['name']:26s} root albedo L {La[0]:5.1f} a {La[1]:5.1f} b {La[2]:5.1f} | fur L {Lr[0]:5.1f} a {Lr[1]:5.1f} b {Lr[2]:5.1f} | dE {dE:4.1f}"
              f"  (skin albedo L {Ls[0]:5.1f} a {Ls[1]:5.1f} b {Ls[2]:5.1f})")
    print('median dE', np.median([r['dE'] for r in rows]), 'max', max(r['dE'] for r in rows))
    (D / f'{prefix}_patches.json').write_text(json.dumps(rows, indent=1))
    if out_img:
        sheet(D, prefix, pts, rows, out_img)
    return rows


def sheet(D, prefix, pts, rows, out_img):
    """Flat | furred per view with the patches ringed and numbered, then the table."""
    panels = []
    for view in dict.fromkeys(p['view'] for p in pts):
        pair = []
        for kind in (REF, prefix):
            im = cv2.imread(str(D / f'{kind}_{view}.png'), cv2.IMREAD_UNCHANGED).astype(float)
            a = im[..., 3:] / 255
            c = (im[..., :3] * a + 118 * (1 - a)).astype(np.uint8)
            for i, p in enumerate(pts):
                if p['view'] == view:
                    cv2.circle(c, (p['x'], p['y']), p['r'] + 2, (0, 0, 255), 2, cv2.LINE_AA)
                    cv2.putText(c, str(i + 1), (p['x'] + p['r'] + 4, p['y'] + 5), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 2)
            cv2.putText(c, f"{view}: {'flat albedo at the root of each visible strand' if kind == REF else 'furred, uniform white light'}", (10, 30),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
            pair.append(c)
        h = max(x.shape[0] for x in pair)
        panels.append(np.hstack([cv2.copyMakeBorder(x, 0, h - x.shape[0], 0, 0, cv2.BORDER_CONSTANT, value=(40, 40, 40)) for x in pair]))
    W = max(p.shape[1] for p in panels)
    panels = [cv2.copyMakeBorder(p, 0, 0, 0, W - p.shape[1], cv2.BORDER_CONSTANT, value=(40, 40, 40)) for p in panels]
    tb = np.full((40 + 34 * len(rows), W, 3), 30, np.uint8)
    cv2.putText(tb, '#  patch                      flat L* a* b*         furred L* a* b*        dE', (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
    for i, r in enumerate(rows):
        col = (120, 255, 120) if r['dE'] <= 4 else (80, 160, 255)
        s = (f"{i + 1:<3d}{r['name']:<27s}{r['flat_lab'][0]:6.1f}{r['flat_lab'][1]:6.1f}{r['flat_lab'][2]:6.1f}      "
             f"{r['fur_lab'][0]:6.1f}{r['fur_lab'][1]:6.1f}{r['fur_lab'][2]:6.1f}     {r['dE']:5.1f}")
        cv2.putText(tb, s, (10, 64 + 34 * i), cv2.FONT_HERSHEY_SIMPLEX, 0.8, col, 2)
    cv2.imwrite(str(out_img), np.vstack(panels + [tb]), [cv2.IMWRITE_JPEG_QUALITY, 92])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['fit', 'table'])
    ap.add_argument('--dir', required=True)
    ap.add_argument('--out', default=None)
    ap.add_argument('--prefix', default='cur64')
    ap.add_argument('--sheet', default=None)
    a = ap.parse_args()
    D = ROOT / a.dir if not a.dir.startswith('/') else Path(a.dir)
    if a.cmd == 'fit':
        fit(D, a.out or D / 'calib_fit.json')
    else:
        table(D, a.prefix, a.sheet)


if __name__ == '__main__':
    main()
