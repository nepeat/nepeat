"""Forelegs from the elbow down and all four paws white (she is white there in every photo: 3207, 0652, 2957, 1719,
1239), and the dark smear behind her left cheek replaced with the cream round it (9845), in finished albedo tiles.

White: the median of the tile's own white texels; shading kept only as the soft low-frequency lightness the white
regions have elsewhere (texture lightness blurred over ~1 cm, clamped to -8 % / +3 % of the white), blended in by the
skin weight of the foreleg-below-elbow and paw bones with a ~1 cm feather.

  env/run base python -m emma3d.paint.legs_white --dir data/out/paint/head2/final49
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
from pathlib import Path

import cv2
import numpy as np
import torch
from skimage.color import lab2rgb, rgb2lab

from .body_fit import B46
from .body_paint import Texels, pushpull
from .mv_measure import DEV, Ctx
from .rig_lbs import Rig

TILES = {0: 'albedo_body46b_4k.png', 2: 'albedo_neck46b_4k.png', 1: 'albedo_head_v49_4k.png'}
LEG_BONES = ('wrist', 'front_paw', 'hind_paw')       # below the elbow, and the hind paws; plus the lower half of the forearm
FOREARM = 'elbow'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', required=True)
    ap.add_argument('--probe', action='store_true')
    ap.add_argument('--smear', type=float, nargs=4, default=None, help='x y z radius (rest frame, m): dark texels in this ball get the cream round it')
    a = ap.parse_args()
    D = Path(a.dir)
    rig = Rig(str(B46 / 'rig_v46.npz')); d = rig.d
    names = sorted(rig.idx.keys())
    if a.probe:
        print(names)
    Fn = d['skin_F']; UV = d['skin_UV']; X = d['skin_V']; W = d['skin_W']
    tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    fa = 0.5 * np.linalg.norm(np.cross(X[Fn[:, 1]] - X[Fn[:, 0]], X[Fn[:, 2]] - X[Fn[:, 0]]), axis=1)
    bone = lambda pre: sum((W[:, rig.idx[b]] for b in names if any(b.startswith(p) for p in pre)), np.zeros(len(X)))
    legw = bone(LEG_BONES)
    # forearm: elbow-bone vertices count from the elbow joint down (below the joint's height on the rest mesh)
    fe = [b for b in names if b.startswith(FOREARM)]
    if fe:
        zj = {b: d['bone_rest'][rig.idx[b]][2, 3] for b in fe}
        for b in fe:
            legw = legw + W[:, rig.idx[b]] * np.clip((zj[b] + 0.01 - X[:, 2]) / 0.015 + 0.5, 0, 1)
        # the knot at the elbow sits just above the joint on the upper-arm (shoulder) bone: white up to 2.5 cm above it
        for b in fe:
            sh = 'shoulder' + b[len(FOREARM):]
            if sh in rig.idx:
                legw = legw + W[:, rig.idx[sh]] * np.clip((zj[b] + 0.025 - X[:, 2]) / 0.015 + 0.5, 0, 1)
    legw = np.clip(legw, 0, 1)
    rep = {}
    Fl = rig.F.long()
    for ti, nm in TILES.items():
        img = cv2.imread(str(D / nm))[..., ::-1].astype(np.float32) / 255
        res = img.shape[0]
        tx = Texels(Ctx(), Fn, UV, tiles, ti, res)
        tpm = math.sqrt(len(tx.face) / fa[tiles == ti].sum())
        yx = tx.yx.cpu().numpy()
        P = tx.interp(Fl, torch.tensor(X, dtype=torch.float32, device=DEV)).cpu().numpy()
        lw = tx.interp(Fl, torch.tensor(legw[:, None], dtype=torch.float32, device=DEV)).cpu().numpy()[:, 0]
        col = img[yx[:, 0], yx[:, 1]]
        lab = rgb2lab(col[None])[0]
        ch = np.hypot(lab[:, 1], lab[:, 2])
        white = (ch < 10) & (lab[:, 0] > 72)
        out = col.copy(); r = {}
        if ti != 1 and (lw > 0.02).any():
            wl = np.median(lab[white], 0) if white.sum() > 1000 else np.array([84.0, 0.5, 4.0])
            # soft shading: lightness blurred over ~1 cm inside the chart, as a ratio to the white, clamped
            Limg = tx.image(lab[:, 0].astype(np.float32)); v = tx.image(np.ones(len(yx), np.float32))
            sig = 0.01 * tpm / 2
            Lb = (cv2.GaussianBlur(Limg, (0, 0), sig) / np.maximum(cv2.GaussianBlur(v, (0, 0), sig), 1e-6))[yx[:, 0], yx[:, 1]]
            shade = np.clip(Lb / wl[0], 0.92, 1.03)
            tgt = np.stack([wl[0] * shade, np.full(len(yx), wl[1]), np.full(len(yx), wl[2])], 1)
            # fine grain of the original white fur where it was already white; flat where it was dark or olive
            grain = np.where(white, lab[:, 0] - Lb, 0.0)
            tgt[:, 0] += np.clip(grain, -4, 4)
            trgb = np.clip(lab2rgb(tgt[None])[0], 0, 1).astype(np.float32)
            wv = np.clip((lw - 0.25) / 0.5, 0, 1)
            wv = cv2.GaussianBlur(tx.image(wv.astype(np.float32)), (0, 0), 0.005 * tpm)[yx[:, 0], yx[:, 1]] / \
                np.maximum(cv2.GaussianBlur(v, (0, 0), 0.005 * tpm)[yx[:, 0], yx[:, 1]], 1e-6)
            out = col * (1 - wv[:, None]) + trgb * wv[:, None]
            r['legs_texels'] = int((wv > 0.5).sum()); r['white_used'] = np.round(wl, 1).tolist()
            r['dark_before'] = int(((lab[:, 0] < 60) & (wv > 0.5)).sum())
        if a.smear is not None:
            c = np.array(a.smear[:3]); rad = a.smear[3]
            near = np.linalg.norm(P - c, axis=1) < rad
            if near.any():
                bad = near & (lab[:, 0] < np.median(lab[near, 0]) - 8)
                m = tx.image(bad.astype(np.float32)) > 0
                m = cv2.dilate(m.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool) & tx.valid
                fill = pushpull(tx.image(out), tx.valid & ~m)[yx[:, 0], yx[:, 1]]
                mm = m[yx[:, 0], yx[:, 1]]
                out[mm] = fill[mm]; r['smear_texels'] = int(mm.sum())
        if not r:
            continue
        bk = D / nm.replace('.png', '.prelegs.png')
        if not bk.exists():
            shutil.copy(D / nm, bk)
        full = img.copy(); full[yx[:, 0], yx[:, 1]] = out
        full = pushpull(full, tx.valid) * (~tx.valid[..., None]) + full * tx.valid[..., None]
        cv2.imwrite(str(D / nm), (np.clip(full, 0, 1)[..., ::-1] * 255 + 0.5).astype(np.uint8))
        rep[nm] = r
    print(json.dumps(rep, indent=1))


if __name__ == '__main__':
    main()
