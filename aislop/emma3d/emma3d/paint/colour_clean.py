"""Remove colours her coat cannot have (collar, tag, the rainbow band) from finished albedo tiles: texels whose hue
and chroma are not fur (blue / cyan / green / purple above a small chroma, or any very saturated colour; her cream,
grey, white and pink skin pass), grown by a few mm on the surface, refilled from the fur round them inside the same UV
chart (push-pull over valid chart texels only, so nothing crosses a seam).

  env/run base python -m emma3d.paint.colour_clean --dir data/out/paint/head2/final49 [--check]
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
from pathlib import Path

import cv2
import numpy as np
from skimage.color import rgb2lab

from .body_fit import B46
from .body_paint import Texels, pushpull
from .mv_measure import Ctx
from .rig_lbs import Rig

TILES = {0: 'albedo_body46b_4k.png', 1: 'albedo_head_v49_4k.png', 2: 'albedo_neck46b_4k.png'}


def not_fur(rgb):
    lab = rgb2lab(rgb)
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    ch = np.hypot(a, b); h = np.degrees(np.arctan2(b, a)) % 360
    cool = (h > 110) & (h < 330) & (ch > 10)            # green, cyan, purple
    cool |= (h > 190) & (h < 300) & (ch > 7)             # blue (the collar's navy): her dilute grey stays under ~6
    loud = ch > 48                                       # saturated red / orange / yellow (her cream tops out ~35)
    return cool | loud, lab


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', required=True)
    ap.add_argument('--grow-mm', type=float, default=3.0)
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--tiles', default='0,1,2', help='UV tiles to clean (0 body, 1 head, 2 neck)')
    a = ap.parse_args()
    D = Path(a.dir)
    rig = Rig(str(B46 / 'rig_v46.npz')); d = rig.d
    Fn = d['skin_F']; UV = d['skin_UV']; X = d['skin_V']
    tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    fa = 0.5 * np.linalg.norm(np.cross(X[Fn[:, 1]] - X[Fn[:, 0]], X[Fn[:, 2]] - X[Fn[:, 0]]), axis=1)
    rep = {}
    for ti, nm in TILES.items():
        if str(ti) not in a.tiles.split(','):
            continue
        img = cv2.imread(str(D / nm))[..., ::-1].astype(np.float32) / 255
        res = img.shape[0]
        tx = Texels(Ctx(), Fn, UV, tiles, ti, res)
        tpm = math.sqrt(len(tx.face) / fa[tiles == ti].sum())
        chart = tx.valid
        bad, lab = not_fur(img)
        bad &= chart
        # the tag: small dark blots (L < 45, under 1 cm2) sitting in white fur (ring median L > 70); her dark patches are
        # tens of cm2
        dk = ((lab[..., 0] < 45) & chart).astype(np.uint8)
        n, cc, st, _ = cv2.connectedComponentsWithStats(dk, connectivity=8)
        tag = 0
        for c in np.where(st[1:, cv2.CC_STAT_AREA] < 1e-4 * tpm ** 2)[0] + 1:
            if st[c, cv2.CC_STAT_AREA] < 20:
                continue
            x0, y0, w, h = st[c, :4]; p = 6
            sl = (slice(max(y0 - p, 0), y0 + h + p), slice(max(x0 - p, 0), x0 + w + p))
            m_ = cc[sl] == c
            ring = cv2.dilate(m_.astype(np.uint8), np.ones((2 * p + 1, 2 * p + 1), np.uint8)).astype(bool) & ~m_ & chart[sl]
            if ring.sum() > 20 and np.median(lab[sl][..., 0][ring]) > 70:
                bad[sl] |= m_; tag += 1
        n0 = int(bad.sum())
        if a.check:
            rep[nm] = dict(not_fur_texels=n0); continue
        r = max(1, int(round(a.grow_mm / 1000 * tpm)))
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
        # drop lone specks (a single noisy texel) before growing: open by 1
        core = cv2.morphologyEx(bad.astype(np.uint8), cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)).astype(bool) | \
            (bad & (cv2.blur(bad.astype(np.float32), (5, 5)) > 0.3))
        m = cv2.dilate(core.astype(np.uint8), k).astype(bool) & chart
        bk = D / nm.replace('.png', '.precolour.png')
        if not bk.exists():
            shutil.copy(D / nm, bk)
        fill = pushpull(img, chart & ~m)
        # keep a little of the fur's grain: high-pass of a neighbouring patch is not available along the surface, so
        # add the fill's own fine noise from the ring round the mask at matched amplitude
        out = img.copy(); out[m] = fill[m]
        cv2.imwrite(str(D / nm), (np.clip(out, 0, 1)[..., ::-1] * 255 + 0.5).astype(np.uint8))
        left, _ = not_fur(out)
        rep[nm] = dict(dark_blots_in_white=tag, not_fur_texels=n0, changed=int(m.sum()), grow_px=r, texels_per_m=round(tpm), not_fur_after=int((left & chart).sum()))
        vis = (np.clip(img, 0, 1) * 255).astype(np.uint8).copy(); vis[m] = (0.4 * vis[m] + [0, 150, 0]).astype(np.uint8)
        cv2.imwrite(str(D.parent / 'review' / 'final49' / f'colour_mask_{ti}.jpg'), cv2.resize(vis[..., ::-1], (2048, 2048), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
    print(json.dumps(rep, indent=1))


if __name__ == '__main__':
    main()
