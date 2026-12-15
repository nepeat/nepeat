"""Head colour, photo vs render from the same head camera (head_cams): pixels inside the photo's head box that are on
her matte and on the render's alpha, in CIELAB; the render is exposure-matched to the photo on the bright (white)
fur (L* 90th percentile), then compared per tone band (dark / mid / bright thirds of the photo's L*).

  env/run base python -m emma3d.fur.head_colour --render DIR/PREFIX [--cams ...] [--only v,v]
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from emma3d.fur.head_sheet import ROOT, crop


def main():
    from skimage.color import rgb2lab
    from emma3d.paint.mv_views import full_mask
    ap = argparse.ArgumentParser()
    ap.add_argument('--render', required=True)
    ap.add_argument('--cams', default=str(ROOT / 'data/out/fur/groom2/head_cams_v45.json'))
    ap.add_argument('--only', default='')
    a = ap.parse_args()
    views = json.loads((ROOT / 'data/out/paint/head2/views.json').read_text())['views']
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    res = {}
    for c in json.loads(Path(a.cams).read_text()):
        if a.only and c['id'] not in a.only.split(','):
            continue
        rp = Path(f"{a.render}_{c['id']}.png")
        if not rp.exists():
            continue
        img = cv2.imread(c['source_image'])
        if img.shape[1] != c['image_wh'][0]:
            img = cv2.resize(img, tuple(c['image_wh']), interpolation=cv2.INTER_AREA)
        px = c['W']
        ph = crop(img, c['crop'], px); pm = crop(full_mask(idx[c['index']], img.shape), c['crop'], px) > 127
        R = cv2.imread(str(rp), cv2.IMREAD_UNCHANGED)
        rm = R[..., 3] > 250
        b = views[c['id']]['head_box']; k = c['scale']; x0, y0 = c['crop'][:2]
        hb = np.zeros_like(pm); hb[int((b[1] - y0) * k):int((b[3] - y0) * k), int((b[0] - x0) * k):int((b[2] - x0) * k)] = True
        m = pm & rm & hb
        m = cv2.erode(m.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
        P = rgb2lab(ph[..., ::-1][m] / 255.0); Q = rgb2lab(R[..., 2::-1][m] / 255.0)
        # exposure match: scale render linear luminance so its L* p90 equals the photo's
        def lin(L): return np.where(L > 8, ((L + 16) / 116) ** 3, L / 903.3)
        def Lstar(Y): return np.where(Y > 0.008856, 116 * np.cbrt(Y) - 16, 903.3 * Y)
        g = lin(np.percentile(P[:, 0], 90)) / max(lin(np.percentile(Q[:, 0], 90)), 1e-6)
        QL = Lstar(np.clip(lin(Q[:, 0]) * g, 0, 1))
        t1, t2 = np.percentile(P[:, 0], [33, 67])
        out = {'n': int(m.sum()), 'gain': round(float(g), 3)}
        for nm, sel in (('dark', P[:, 0] < t1), ('mid', (P[:, 0] >= t1) & (P[:, 0] < t2)), ('bright', P[:, 0] >= t2)):
            out[nm] = dict(photo_L=round(float(np.median(P[sel, 0])), 1), render_L=round(float(np.median(QL[sel])), 1),
                           photo_C=round(float(np.median(np.hypot(P[sel, 1], P[sel, 2]))), 1),
                           render_C=round(float(np.median(np.hypot(Q[sel, 1], Q[sel, 2]))), 1),
                           photo_ab=[round(float(np.median(P[sel, 1])), 1), round(float(np.median(P[sel, 2])), 1)],
                           render_ab=[round(float(np.median(Q[sel, 1])), 1), round(float(np.median(Q[sel, 2])), 1)])
        out['photo_L_p10_50_90'] = np.percentile(P[:, 0], [10, 50, 90]).round(1).tolist()
        out['render_L_p10_50_90'] = np.percentile(QL, [10, 50, 90]).round(1).tolist()
        res[c['id']] = out
        print(c['id'].split('__')[0], json.dumps(out))
    Path(f'{a.render}_head_colour.json').write_text(json.dumps(res, indent=1))


if __name__ == '__main__':
    main()
