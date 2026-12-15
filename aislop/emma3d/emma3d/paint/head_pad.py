"""Whisker-pore dots: the head tile has ~2,240 UV islands under 60 texels on the muzzle; bilinear / mip filtering
pulls in the padding around them (push-pull averages of other islands), which shows as light or dark flecks.
Fix in texture space: every texel outside the head charts within PAD texels of one takes the colour of its nearest
chart texel (its own island's colour), so filtering at the island border only sees the island itself.

  env/run base python -m emma3d.paint.head_pad --head PNG --out PNG [--pad 12]
"""
from __future__ import annotations

import argparse

import cv2
import numpy as np
import torch

from .body_fit import B46
from .body_paint import Texels
from .mv_measure import Ctx
from .rig_lbs import Rig


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--head', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--rig', default=str(B46 / 'rig_v46.npz'))
    ap.add_argument('--pad', type=int, default=12)
    a = ap.parse_args()
    img = cv2.imread(a.head)
    n = img.shape[0]
    rig = Rig(a.rig); d = rig.d
    tiles = np.floor(d['skin_UV'][:, :, 0].mean(1)).astype(int)
    tx = Texels(Ctx(), d['skin_F'], d['skin_UV'], tiles, 1, n)
    chart = tx.valid
    # islands, for the report
    nl, lab, st, _ = cv2.connectedComponentsWithStats(chart.astype(np.uint8), connectivity=8)
    small = (st[1:, cv2.CC_STAT_AREA] < 60).sum()
    # nearest chart texel for every texel (labels of the zero pixels of ~chart)
    dist, lbl = cv2.distanceTransformWithLabels((~chart).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    ys, xs = np.nonzero(chart)
    idx = np.zeros(lbl.max() + 1, np.int64)
    # label k (1-based) belongs to the k-th zero pixel in scan order
    zy, zx = np.nonzero(chart)
    lab_at = lbl[zy, zx]
    src_y = np.zeros(lbl.max() + 1, np.int64); src_x = np.zeros(lbl.max() + 1, np.int64)
    src_y[lab_at] = zy; src_x[lab_at] = zx
    near = (~chart) & (dist <= a.pad)
    out = img.copy()
    out[near] = img[src_y[lbl[near]], src_x[lbl[near]]]
    cv2.imwrite(a.out, out)
    print('islands', nl - 1, 'under 60 texels', int(small), 'padded texels', int(near.sum()))


if __name__ == '__main__':
    main()
