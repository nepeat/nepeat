"""Put a fresh head bake on the v4.9 mesh into the accepted head albedo, only round the eyes (lids, inner corners and
~20 mm round them), where v4.9 moved the lid skin.

  env/run base python -m emma3d.paint.eye_rebake --rig RIG_V49.npz --raw RAW.png --base HEAD46.png --zone eye_zone.json --out OUT.png

Mask per head-tile texel from its rest position: 1 within (radius - feather) of either eye centre, 0 beyond radius.
The raw bake is matched in colour to the base on the ring just outside the zone (per-channel gain), then blended.
"""
from __future__ import annotations

import argparse
import json

import cv2
import numpy as np
import torch

from .body_paint import Texels
from .mv_measure import Ctx, DEV


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rig', required=True)
    ap.add_argument('--raw', required=True)
    ap.add_argument('--base', required=True)
    ap.add_argument('--zone', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--min-island', type=int, default=400, help='texels: smaller UV islands keep the base paint')
    ap.add_argument('--balls', default='data/out/asset_v4/v49work/eyes_v49_balls.json')
    ap.add_argument('--lid-bgr', type=float, nargs=3, default=[30, 38, 48], help='lid line colour (BGR 0-255): her lid margin, dark brown')
    a = ap.parse_args()
    d = np.load(a.rig); F, UV, V = d['skin_F'], d['skin_UV'], d['skin_V']
    tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    raw = cv2.imread(a.raw).astype(np.float32) / 255; base = cv2.imread(a.base).astype(np.float32) / 255
    res = base.shape[0]
    if raw.shape != base.shape:
        raw = cv2.resize(raw, (res, res), interpolation=cv2.INTER_AREA)
    tx = Texels(Ctx(), F, UV, tiles, 1, res)
    P = tx.interp(torch.tensor(F, device=DEV).long(), torch.tensor(V, dtype=torch.float32, device=DEV)).cpu().numpy()
    Z = json.loads(open(a.zone).read())
    dmin = np.min([np.linalg.norm(P - np.array(c), axis=1) for c in Z['centres_rest'].values()], 0)
    r, fe = Z['radius_m'], Z['feather_m']
    w = np.clip((r - dmin) / fe, 0, 1)
    # tiny UV islands get unreliable bakes (lone light or grey shards in the renders): their colour is re-made in 3D,
    # from the vertex colours of the texels on the large islands round them
    chart = np.zeros((res, res), np.uint8); chart[tx.yx[:, 0].cpu().numpy(), tx.yx[:, 1].cpu().numpy()] = 1
    ncc, lab_cc, st_cc, _ = cv2.connectedComponentsWithStats(chart, connectivity=4)
    yx0 = tx.yx.cpu().numpy()
    small_t = (st_cc[:, cv2.CC_STAT_AREA] < a.min_island)[lab_cc[yx0[:, 0], yx0[:, 1]]]
    ring = (dmin > r) & (dmin < r + 0.006)
    yx = tx.yx.cpu().numpy()
    rb, bb = raw[yx[:, 0], yx[:, 1]], base[yx[:, 0], yx[:, 1]]
    gain = np.median(bb[ring], 0) / np.maximum(np.median(rb[ring], 0), 1e-4)
    nb = np.clip(rb * gain, 0, 1)
    # lids: the v4.9 opening is not exactly where her eye is in every photo, so iris (or pupil) colour lands on the lid
    # skin next to the ball; on the band of lid skin within 5 mm of the ball, texels coloured like an iris (saturated
    # yellow / green / amber) or near-black are refilled from the lid fur round them, then the lid margin itself
    # (the skin lying on the ball, < 0.9 mm off its surface) gets her thin dark lid line
    Bz = json.loads(open(a.balls).read())['balls']
    off = np.full(len(P), 9.0); ang = np.full(len(P), 180.0)
    for k in ('eye_L', 'eye_R'):
        c = np.array(Bz[k]['centre']); ax = np.array(Bz[k]['axis']); rr = Bz[k]['radius']
        rel = P - c; dd = np.linalg.norm(rel, axis=1); o = dd - rr
        an = np.degrees(np.arccos(np.clip((rel @ ax) / np.maximum(dd, 1e-9), -1, 1)))
        closer = o < off; off[closer] = o[closer]; ang[closer] = an[closer]
    band = (off < 0.005) & (ang < 95)
    rgb = nb[:, ::-1]
    from skimage.color import rgb2lab
    lab = rgb2lab(rgb[None])[0]; chh = np.hypot(lab[:, 1], lab[:, 2])
    irisy = band & (((chh > 16) & (lab[:, 2] > 12) & (lab[:, 0] < 78)) | (lab[:, 0] < 38))
    img_nb = np.zeros_like(raw); img_nb[yx[:, 0], yx[:, 1]] = nb
    valid = np.zeros(raw.shape[:2], bool); valid[yx[:, 0], yx[:, 1]] = ~irisy
    from .body_paint import pushpull
    # local fill (normalised convolution over ~8 texels; push-pull only where nothing valid is near), so no colour is
    # carried in from a far-away chart
    vf_ = valid.astype(np.float32)
    num = cv2.GaussianBlur(img_nb * vf_[..., None], (0, 0), 8); den = cv2.GaussianBlur(vf_, (0, 0), 8)
    loc = num / np.maximum(den, 1e-6)[..., None]
    pp = pushpull(img_nb, valid)
    filled = np.where((den > 0.05)[..., None], loc, pp)[yx[:, 0], yx[:, 1]]
    nb = np.where(irisy[:, None], filled, nb)
    line = np.clip((0.0009 - off) / 0.0003, 0, 1) * (ang < 85)
    dark = np.array(a.lid_bgr) / 255
    nb = nb * (1 - 0.9 * line[:, None]) + dark * 0.9 * line[:, None]
    print('lid band texels', int(band.sum()), 'iris-coloured refilled', int(irisy.sum()), 'lid-line texels', int((line > 0).sum()))
    fcs = tx.face.cpu().numpy(); bary = tx.bary.cpu().numpy(); big = ~small_t
    acc = np.zeros((len(V), 3)); wa = np.zeros(len(V))
    for k3 in range(3):
        np.add.at(acc, F[fcs[big], k3], nb[big] * bary[big, k3:k3 + 1]); np.add.at(wa, F[fcs[big], k3], bary[big, k3])
    vc = acc / np.maximum(wa, 1e-9)[:, None]; has = wa > 1e-6
    sm_col = sum(vc[F[fcs[small_t], k3]] * bary[small_t, k3:k3 + 1] for k3 in range(3))
    ok = np.all([has[F[fcs[small_t], k3]] for k3 in range(3)], 0)
    nb2 = nb.copy(); idx_s = np.where(small_t)[0]
    nb2[idx_s[ok]] = sm_col[ok]
    nb = nb2
    print('small-island texels re-made in 3D', int(ok.sum()), 'of', int(small_t.sum()))
    out = base.copy()
    out[yx[:, 0], yx[:, 1]] = nb * w[:, None] + bb * (1 - w[:, None])
    cv2.imwrite(a.out, (out * 255 + 0.5).astype(np.uint8))
    m = np.zeros((res, res), np.uint8); m[yx[:, 0], yx[:, 1]] = (w * 255).astype(np.uint8)
    cv2.imwrite(a.out.replace('.png', '_mask.png'), m)
    print('zone texels', int((w > 0).sum()), 'gain BGR', gain.round(3).tolist())


if __name__ == '__main__':
    main()
