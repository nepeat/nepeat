"""Eye close-up sheets: per photo-matched head view, her photo | the model in grey | the model with the head albedo, each
zoomed about the eyes exactly as eye_views.py --cams zoomed the renders; several model versions stack as rows (old
above new).

  env/run base python -m emma3d.asset.eye_sheet --cams head_cams_v45.json --rows LABEL=DIR [LABEL=DIR ...] --ids id,id
        --out OUT_DIR [--px 900]
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


NAMES = {'geo': 'grey', 'flat': 'head albedo', 'litL': 'lit grey, key upper left', 'litR': 'lit grey, key upper right'}


def crop(img, box, px):
    x0, y0, x1, y1 = box
    k = px / (x1 - x0)
    M = np.array([[k, 0, -x0 * k], [0, k, -y0 * k]], np.float32)
    return cv2.warpAffine(img, M, (px, px), flags=cv2.INTER_CUBIC, borderValue=(40, 40, 40))


def label(im, t):
    cv2.rectangle(im, (0, 0), (im.shape[1], 34), (0, 0, 0), -1)
    cv2.putText(im, t, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2, cv2.LINE_AA)
    return im


def over_grey(png):
    im = cv2.imread(str(png), cv2.IMREAD_UNCHANGED)
    if im is None:
        return None
    if im.shape[2] == 4:
        a = im[:, :, 3:4] / 255.0
        im = (im[:, :, :3] * a + 60 * (1 - a)).astype(np.uint8)
    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cams', default=str(ROOT / 'data/out/fur/groom2/head_cams_v45.json'))
    ap.add_argument('--rows', nargs='+', required=True); ap.add_argument('--ids', required=True)
    ap.add_argument('--out', required=True); ap.add_argument('--px', type=int, default=900)
    ap.add_argument('--kinds', default='geo,flat', help='render kinds per row: geo, flat, litL, litR')
    ap.add_argument('--prefix', default='eyes')
    a = ap.parse_args()
    cams = {c['id']: c for c in json.load(open(a.cams))}
    rows = [r.split('=', 1) for r in a.rows]
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    for vid in a.ids.split(','):
        c = cams[vid]
        src = cv2.imread(str(ROOT / c['source_image'])) if not Path(c['source_image']).is_absolute() else cv2.imread(c['source_image'])
        head = crop(src, c['crop'], c['W'])
        meta = json.load(open(Path(rows[0][1]) / 'eye_cams.json'))[vid]
        e, z = np.array(meta['eye_px']), meta['zoom']
        M = np.array([[z, 0, c['W'] / 2 - z * e[0]], [0, z, c['H'] / 2 - z * e[1]]], np.float32)
        photo = cv2.warpAffine(head, M, (c['W'], c['H']), flags=cv2.INTER_CUBIC, borderValue=(40, 40, 40))
        photo = cv2.resize(photo, (a.px, a.px), interpolation=cv2.INTER_AREA)
        lines = []
        for lab, d in rows:
            pan = [label(photo.copy(), f'photo {vid[:40]}')]
            for kind in a.kinds.split(','):
                im = over_grey(Path(d) / f'eye_{vid}_{kind}.png')
                im = np.zeros_like(photo) if im is None else cv2.resize(im, (a.px, a.px), interpolation=cv2.INTER_AREA)
                pan.append(label(im, f'{lab}: {NAMES[kind]}'))
            lines.append(np.concatenate(pan, 1))
        sheet = np.concatenate(lines, 0)
        p = out / f'{a.prefix}_{vid.split("__")[0]}.jpg'
        cv2.imwrite(str(p), sheet, [cv2.IMWRITE_JPEG_QUALITY, 90])
        print('SHEET', p, sheet.shape)


if __name__ == '__main__':
    main()
