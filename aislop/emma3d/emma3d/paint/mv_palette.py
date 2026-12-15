"""Her head palette in CIE Lab (D65), from the multi-photo head paint, for matching the body paint at the neck.

  env/run base python -m emma3d.paint.mv_palette [--albedo PNG] [--out data/out/paint/head2/palette.json]

Only texels a photo painted (the _source.png map is not magenta) count; the eyes, nose and inner ears are left out by
colour (saturated pink, dark pupil). Classes: white (L > 78, chroma < 14), grey (L 25-70, chroma < 12), cream / orange
(chroma >= 14, hue 45-95 deg, L > 45). Medians and interquartile ranges per class; white-balanced like the paint (white
fur matched to the p24 portrait).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from .mv_measure import H2


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--albedo', default=str(H2 / 'head_v4b/albedo_head_v4b_4k.png'))
    ap.add_argument('--out', default=str(H2 / 'palette.json'))
    a = ap.parse_args()
    img = cv2.cvtColor(cv2.imread(a.albedo), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    src = cv2.cvtColor(cv2.imread(a.albedo.replace('.png', '_source.png')), cv2.COLOR_BGR2RGB)
    painted = ~np.all(src == [255, 0, 255], 2) & (src.sum(2) > 0)
    lab = cv2.cvtColor(img, cv2.COLOR_RGB2Lab)[painted]
    L, A, B = lab.T; C = np.hypot(A, B); h = np.degrees(np.arctan2(B, A)) % 360
    cls = {'white': (L > 78) & (C < 14), 'grey': (L > 25) & (L < 70) & (C < 12),
           'cream': (C >= 14) & (h > 45) & (h < 95) & (L > 45)}
    res = {}
    for k, m in cls.items():
        q = np.percentile(lab[m], [25, 50, 75], 0)
        res[k] = dict(lab_median=q[1].round(2).tolist(), lab_q25=q[0].round(2).tolist(), lab_q75=q[2].round(2).tolist(),
                      frac_of_painted=round(float(m.mean()), 4))
        print(k, res[k], flush=True)
    Path(a.out).write_text(json.dumps(dict(
        source=a.albedo, space='CIE L*a*b*, D65, from sRGB (OpenCV float conversion)', classes=res,
        how='photo-painted texels only; white fur white-balanced to the p24 portrait, per-photo gains harmonised (mv_paint)'),
        indent=1))


if __name__ == '__main__':
    main()
