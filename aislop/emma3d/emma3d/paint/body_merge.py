"""Take body46 back where it was better than the one-photo-per-region paint: the lower right flank where body46 had
it from 1532, and the top of the back where body46 had it from the deck photo (her white band across the shoulders).
Masks come from body46's coverage map (which photo won each texel) and the rest-pose normals, are cleaned to large
patches and feathered over ~1.5 cm, then body46 is blended in (linear light).

  env/run base python -m emma3d.paint.body_merge --new data/out/paint/head2/body46c/albedo_body46c_4k.png \
      --out data/out/paint/head2/body46c/albedo_body46c_merged_4k.png
"""
from __future__ import annotations

import argparse
import json

import cv2
import numpy as np

from .body_paint import B46, H2, Texels, l2s, s2l, vertex_normals
from .mv_measure import Ctx
from .rig_lbs import Rig

TAKE = [  # (body46 photo, rest-normal condition, name)
    ('ph_IMG_1532_jpg', lambda n: (n[:, 0] < -0.3) & (n[:, 2] < 0.35) & (n[:, 2] > -0.6), 'lower right flank (1532)'),
    ('ph_PXL_20210605_025146753_jpg', lambda n: n[:, 2] > 0.3, 'top of the back (deck)'),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--new', required=True)
    ap.add_argument('--old', default=str(H2 / 'body46' / 'albedo_body46_4k.png'))
    ap.add_argument('--old-cov', default=str(H2 / 'body46' / 'coverage_body46.png'))
    ap.add_argument('--old-json', default=str(H2 / 'body46' / 'body46.json'))
    ap.add_argument('--rig', default=str(B46 / 'rig_v46.npz'))
    ap.add_argument('--feather-cm', type=float, default=1.5)
    ap.add_argument('--min-cm2', type=float, default=6.0)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    rig = Rig(a.rig); d = rig.d
    Fn = d['skin_F']; UV = d['skin_UV']; tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    new = cv2.imread(a.new)[..., ::-1].astype(np.float32) / 255
    res = new.shape[0]
    tx = Texels(Ctx(), Fn, UV, tiles, 0, res)
    yx = tx.yx.cpu().numpy()
    import torch
    N = tx.interp(rig.F.long(), vertex_normals(rig.V, rig.F.long())).cpu().numpy()
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    legend = json.loads(open(a.old_json).read())['legend']
    cov = cv2.imread(a.old_cov)[..., ::-1]
    cov = cv2.resize(cov, (res, res), interpolation=cv2.INTER_NEAREST)[yx[:, 0], yx[:, 1]].astype(int)
    tpm = 5686.0 * res / 4096
    w = np.zeros(len(yx), np.float32); report = {}
    for pid, cond, nm in TAKE:
        m = (np.abs(cov - np.array(legend[pid])).sum(1) < 6) & cond(N)
        img = tx.image(m.astype(np.float32))
        img = cv2.morphologyEx(img, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25)))
        n, cc, st, _ = cv2.connectedComponentsWithStats((img > 0.5).astype(np.uint8))
        keep = np.isin(cc, np.where(st[:, cv2.CC_STAT_AREA] >= a.min_cm2 * 1e-4 * tpm ** 2)[0][1:] if n > 1 else [])
        val = tx.image(np.ones(len(yx), np.float32)) > 0
        sig = a.feather_cm / 100 * tpm / 2
        num = cv2.GaussianBlur(keep.astype(np.float32) * val, (0, 0), sig); den = cv2.GaussianBlur(val.astype(np.float32), (0, 0), sig)
        wi = np.clip((num / np.maximum(den, 1e-6))[yx[:, 0], yx[:, 1]] * 1.6 - 0.3, 0, 1)
        report[nm] = dict(texels=int((wi > 0.5).sum()), cm2=round(float((wi > 0.5).sum() / tpm ** 2 * 1e4), 1))
        w = np.maximum(w, wi)
    old = cv2.imread(a.old)[..., ::-1].astype(np.float32) / 255
    old = cv2.resize(old, (res, res), interpolation=cv2.INTER_AREA)
    lin = s2l(new[yx[:, 0], yx[:, 1]]) * (1 - w[:, None]) + s2l(old[yx[:, 0], yx[:, 1]]) * w[:, None]
    out = new.copy(); out[yx[:, 0], yx[:, 1]] = l2s(lin)
    cv2.imwrite(a.out, (np.clip(out, 0, 1)[..., ::-1] * 255 + 0.5).astype(np.uint8))
    print(json.dumps(report))


if __name__ == '__main__':
    main()
