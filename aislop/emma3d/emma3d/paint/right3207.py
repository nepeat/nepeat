"""Her right side from IMG_3207 alone: every body and neck texel the level side photo sees at a usable angle on her
right (flank, the back from the spine line down, shoulder, rump, haunch, outer hind leg, the right of the tail and of
the neck where her head does not cover it) takes 3207's colour, replacing 0972 and the fallback there.

Colour: one gain per channel for the whole photo (her white fur to palette white, normalise(flat=True)); no shading
field, no per-class tone: her darks stay as dark as that gain leaves them. Forelegs below the elbow and the paws keep
their white (legs_white). Where 3207 meets the rest (left side, top, legs, what 3207 cannot see) the change is feathered
over --feather-mm inward. Writes the tiles in place (backups *.preright.png).

  env/run base python -m emma3d.paint.right3207 --dir data/out/paint/head2/final49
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
from skimage.color import rgb2lab

from . import body_paint as bp
from .body_fit import B46, records
from .mv_measure import DEV, H2, Ctx
from .rig_lbs import Rig

PID = 'ph_IMG_3207_jpg'
TILES = {0: 'albedo_body46b_4k.png', 2: 'albedo_neck46b_4k.png'}


def legs_weight(rig):
    d = rig.d; W = d['skin_W']; X = d['skin_V']; names = sorted(rig.idx.keys())
    w = sum((W[:, rig.idx[b]] for b in names if b.startswith(('wrist', 'front_paw', 'hind_paw'))), np.zeros(len(X)))
    for b in [b for b in names if b.startswith('elbow')]:
        zj = d['bone_rest'][rig.idx[b]][2, 3]
        w = w + W[:, rig.idx[b]] * np.clip((zj + 0.01 - X[:, 2]) / 0.015 + 0.5, 0, 1)
        sh = 'shoulder' + b[len('elbow'):]
        w = w + W[:, rig.idx[sh]] * np.clip((zj + 0.025 - X[:, 2]) / 0.015 + 0.5, 0, 1)
    return np.clip(w, 0, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', required=True)
    ap.add_argument('--pose', default=str(H2 / 'body46b' / 'poses' / f'{PID}.json'))
    ap.add_argument('--feather-mm', type=float, default=18.0)
    ap.add_argument('--cos-min', type=float, default=0.15)
    ap.add_argument('--nx', type=float, default=-0.05, help='rest normal x below this = her right side')
    ap.add_argument('--midline', type=float, default=0.02, help='rest x below this (her midline is x ~0.02) = her right side too')
    ap.add_argument('--headzone', type=float, default=0.01)
    ap.add_argument('--chest', type=int, nargs=4, default=[700, 500, 790, 640], help='her white chest fur, index-image box')
    ap.add_argument('--white-lab', type=float, nargs=3, default=[83.5, -0.7, 6.9], help='albedo white the chest maps to (final49 body tile)')
    a = ap.parse_args()
    D = Path(a.dir)
    rig = Rig(str(B46 / 'rig_v46.npz')); cx = Ctx(); recs = records(); d = rig.d
    Fn = d['skin_F']; UV = d['skin_UV']; Xr = d['skin_V']; nv = len(Xr)
    tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    Fl = rig.F.long()
    res = cv2.imread(str(D / TILES[0]), cv2.IMREAD_UNCHANGED).shape[0]
    texs = [bp.Texels(cx, Fn, UV, tiles, 0, res), bp.Texels(cx, Fn, UV, tiles, 2, res)]
    tiles_v = np.full(nv, -1)
    for t in (0, 2, 1):
        tiles_v[Fn[tiles == t].ravel()] = t
    hv = np.unique(Fn[tiles == 1]); head_v = torch.tensor(hv[d['skin_W'][hv, rig.idx['head']] > 0.98][::50], device=DEV)
    nb = d['bone_rest'][rig.idx['neck']]; hb = d['bone_rest'][rig.idx['head']]
    p0, p1 = nb[:3, 3], hb[:3, 3]
    tseg = np.clip(((Xr - p0) @ (p1 - p0)) / ((p1 - p0) @ (p1 - p0)), -0.6, 1.0)
    dseg = np.linalg.norm(Xr - (p0 + tseg[:, None] * (p1 - p0)), axis=1)
    collar_v = torch.tensor((dseg < 0.06) & (tiles_v != 1), dtype=torch.float32, device=DEV)
    bp.FLAT = True; bp.TONE = None; bp.COS_MIN = a.cos_min; bp.HEADZONE_DIL = a.headzone
    pose = json.loads(Path(a.pose).read_text())
    wv, out, info = bp.project_photo(cx, rig, pose, recs[PID], texs, Fl, head_v, collar_v)
    print('3207', json.dumps(info['colour']), 'warp', json.dumps(info['warp']), flush=True)
    # one global gain per channel: her white chest fur onto the albedo white
    img0, mask0 = bp.photo(recs[PID])
    alb0, _, _, _ = bp.normalise(img0, mask0, flat=True)
    sc_ = mask0.shape[1] / 1333; x0, y0, x1, y1 = [int(v * sc_) for v in a.chest]
    box = alb0[y0:y1, x0:x1]; mb = mask0[y0:y1, x0:x1] > 127
    lb = rgb2lab(np.clip(bp.l2s(box), 0, 1)); wb = mb & (np.hypot(lb[..., 1], lb[..., 2]) < 14) & (lb[..., 0] > 50)
    chest = np.median(box[wb], 0)
    from skimage.color import lab2rgb
    tgt = bp.s2l(np.clip(lab2rgb(np.array([[a.white_lab]])), 0, 1))[0, 0]
    corr = (tgt / chest).astype(np.float32)
    gain_total = np.array(info['colour']['gain']) * corr
    print('chest white (lin)', chest.round(4).tolist(), 'correction', corr.round(3).tolist(), 'global gain', gain_total.round(3).tolist(), flush=True)
    rest_N = bp.vertex_normals(rig.V, Fl)
    legw = torch.tensor(legs_weight(rig)[:, None], dtype=torch.float32, device=DEV)
    fa = 0.5 * np.linalg.norm(np.cross(Xr[Fn[:, 1]] - Xr[Fn[:, 0]], Xr[Fn[:, 2]] - Xr[Fn[:, 0]]), axis=1)
    rep = {}
    for ti, tx in enumerate(texs):
        nm = TILES[tx.tile]
        tpm = math.sqrt(len(tx.face) / fa[tiles == tx.tile].sum())
        yx = tx.yx.cpu().numpy(); M = len(yx)
        col, wt, wg = out[ti]
        col = col.astype(np.float32) * corr[None]
        nx = torch.nn.functional.normalize(tx.interp(Fl, rest_N), dim=1)[:, 0].cpu().numpy()
        lw = tx.interp(Fl, legw)[:, 0].cpu().numpy()
        px = tx.interp(Fl, rig.V)[:, 0].cpu().numpy()
        right = ((nx < a.nx) | (px < a.midline)) & (lw < 0.5)
        valid = (wt > 0) & right
        # close small holes in 3207's view (a hair of occlusion, grazing fur) inside the right side: ~1 cm
        vimg = tx.image(valid.astype(np.float32)) > 0
        k = int(round(0.01 * tpm)) | 1
        closed = cv2.morphologyEx(vimg.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))) > 0
        # drop specks: components under 2 cm2
        n, cc, st, _ = cv2.connectedComponentsWithStats(closed.astype(np.uint8), connectivity=8)
        keep = np.isin(cc, np.where(st[:, cv2.CC_STAT_AREA] >= 2e-4 * tpm ** 2)[0][1:]) if n > 1 else closed
        rimg = keep & (tx.image(right.astype(np.float32)) > 0)
        cimg = bp.pushpull(tx.image(col.astype(np.float32)), vimg)
        # feather centred on the region edge (half inside, half outside, so 3207 reaches the spine line), except
        # toward the white legs, where it only runs inward; the outside half grows along the chart (no jumps across
        # UV gaps)
        h = a.feather_mm / 2000 * tpm
        dt = cv2.distanceTransform((rimg | ~tx.valid).astype(np.uint8), cv2.DIST_L2, 5)
        legimg = tx.image((lw >= 0.5).astype(np.float32)) > 0
        dleg = cv2.distanceTransform((~legimg).astype(np.uint8), cv2.DIST_L2, 5)
        cur = rimg.copy(); dout = np.full(rimg.shape, np.inf, np.float32); allow = tx.valid & ~legimg
        for it in range(1, int(math.ceil(h)) + 1):
            g = cv2.dilate(cur.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & allow & ~cur
            dout[g] = it; cur |= g
        s_ = np.where(rimg, dt, -dout)
        f = np.clip((s_ + h) / (2 * h), 0, 1)
        f = np.where(rimg, np.minimum(f, np.clip(dleg / (2 * h), 0, 1)), f)          # inward only next to the legs
        f = f * f * (3 - 2 * f)
        wf = f[yx[:, 0], yx[:, 1]]
        c3 = cimg[yx[:, 0], yx[:, 1]]
        bk = D / nm.replace('.png', '.preright.png')
        if not bk.exists():
            shutil.copy(D / nm, bk)
        img = cv2.imread(str(bk))[..., ::-1].astype(np.float32) / 255           # always composite onto the backup
        base = bp.s2l(img[yx[:, 0], yx[:, 1]])
        lin = base * (1 - wf[:, None]) + c3 * wf[:, None]
        full = img.copy(); full[yx[:, 0], yx[:, 1]] = np.clip(bp.l2s(lin), 0, 1)
        cv2.imwrite(str(D / nm), (full[..., ::-1] * 255 + 0.5).astype(np.uint8))
        # dark patches of her right side as painted: patch-scale (blurred ~1 cm) L* where chroma is low and L < 45
        core = wf > 0.99
        lab = rgb2lab(np.clip(bp.l2s(c3[core]), 0, 1)[None])[0]
        labb = rgb2lab(np.clip(cv2.GaussianBlur(np.clip(bp.l2s(cimg), 0, 1), (0, 0), 0.005 * tpm), 0, 1))[yx[:, 0], yx[:, 1]][core]
        dk = (labb[:, 0] < 45) & (np.hypot(labb[:, 1], labb[:, 2]) < 16)
        wh = (labb[:, 0] > 72) & (np.hypot(labb[:, 1], labb[:, 2]) < 12)
        rep[nm] = dict(texels_3207=int(core.sum()), feathered=int(((wf > 0) & (wf < 0.99)).sum()), tile_texels=M,
                       dark_L_p10_p50=np.quantile(labb[dk, 0], [0.1, 0.5]).round(1).tolist() if dk.sum() > 100 else None,
                       dark_share=round(float(dk.mean()), 3),
                       white_L_p50=round(float(np.median(labb[wh, 0])), 1) if wh.sum() > 100 else None,
                       texel_dark_L_p05=round(float(np.quantile(lab[:, 0], 0.05)), 1) if len(lab) else None)
        dbg = np.full((M, 3), 0.5, np.float32)
        dbg[right] = [0.1, 0.1, 0.9]                                           # right side, 3207 sees it not at all
        dbg[right & (wg > 0) & ~(wt > 0)] = [0.9, 0.1, 0.1]                    # seen, excluded (collar / strap mask)
        dbg[right & (wt > 0)] = [0.1, 0.9, 0.1]                                # seen and used
        dbg[(lw >= 0.5)] = [1, 1, 1]
        dimg = np.zeros((tx.res, tx.res, 3), np.float32); dimg[yx[:, 0], yx[:, 1]] = dbg
        cv2.imwrite(str(D.parent / 'review' / 'final49' / f'right3207_dbg_{tx.tile}.png'), (dimg[..., ::-1] * 255).astype(np.uint8))
        vis = (np.clip(img, 0, 1) * 255).astype(np.uint8)
        vis[rimg] = (0.6 * vis[rimg] + [0, 100, 0]).astype(np.uint8)
        cv2.imwrite(str(D.parent / 'review' / 'final49' / f'right3207_mask_{tx.tile}.jpg'),
                    cv2.resize(vis[..., ::-1], (2048, 2048), interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
    print(json.dumps(rep, indent=1))


if __name__ == '__main__':
    main()
