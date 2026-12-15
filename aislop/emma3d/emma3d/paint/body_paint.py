"""Paint the body tile and the neck tile from gallery photos, each seen through the rig posed to that photo
(emma3d.paint.body_fit) and a residual 2D warp from the model's outline to hers.

  env/run base python -m emma3d.paint.body_paint --photos ID,... [--out DIR] [--res 4096]

Per photo:
  colour   linear RGB divided by a smooth shading field measured on her white fur (white-ish pixels, interpolated over
           the mask) and white-balanced so that white fur lands on palette.json white: patch colour and mottling stay,
           broad light and shadow go; texels darker than 0.45 of the white level are down-weighted (deep shadow).
  warp     outline correspondences (cyclic DTW on arc-length samples of the model's and her outer contour, pairs
           further apart than 6 % of her size dropped as occlusion / pose failures) plus the head's own points held
           fixed (the head camera is right there), a smoothed thin-plate spline from model pixels to photo pixels.
  weight   cos^2 of the view angle (0 past 66 deg), pixels per mm, a fade inside 14 px of the model's outline, inside
           her eroded mask after the warp, not on collar / tag / near-black pixels, and down-weighted where the warp
           moved the texel far (a large warp means the pose is wrong there).
Fusion: per-vertex weights (same terms at the vertices) diffused over the mesh (about 1.5 cm) so that blends are
seam-free across UV cuts, raised to the 3rd power, times each texel's own validity; texels are the weighted mean.
Fallback where no photo sees the surface: the daylight body albedo re-coloured to the palette (its layout is the
food-camera view from above), white on legs, paws and the underside; on the neck tile the accepted v4.6 neck tile.
Head-to-neck seam: the step between the accepted head tile and the new neck is carried into the neck by a screened
Laplace solve (2 cm), as in mv_neck.
Writes DIR/albedo_body46_4k.png, albedo_neck46_4k.png, coverage_body46.png / coverage_neck46.png (texels by source),
body46.json (per photo: texels won, warp residuals).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla
import torch
import torch.nn.functional as F
from scipy.interpolate import RBFInterpolator
from skimage.color import lab2rgb, rgb2lab

from .body_fit import B46, Cam, Fitter, photo, placed, records
from .mv_measure import DEV, H2, ROOT, Ctx
from .rig_lbs import Rig

PAL = json.loads((H2 / 'palette.json').read_text())['classes']
DAYLIGHT = ROOT / 'data/out/asset/albedo_paint_4k_daylight.png'
NECK46 = H2 / 'neck46' / 'albedo_neck_v46_4k.png'
HEAD46 = H2 / 'neck46' / 'albedo_head_v46_4k.png'
# photos whose light bakes in badly: the deck pair at sunset has the railing's hard shadows across her back
TRUST = {'ph_PXL_20210605_025146753_jpg': 0.35, 'ph_PXL_20210605_025136930_jpg': 0.35}
DEBUG = None
HEADZONE_DIL = 0.03                                                            # body mode: her head zone dilation (frame share)
FLAT = False                                                                   # normalise(flat=True) for every photo
COS_MIN = 0.5                                                                   # view angle cut (cos), per texel
# collar and tag, drawn by eye on gridded zooms (photo pixels at index image_wh): inpainted from the surrounding fur
# before anything else; lines are (points, thickness), rects (x0, y0, x1, y1)
COLLAR = {
    'ph_IMG_1532_jpg': [('line', [(300, 444), (345, 467), (385, 490)], 24), ('rect', (386, 492, 428, 574))],
    'ph_IMG_9845_JPG': [('line', [(449, 254), (388, 292), (362, 330), (338, 366), (292, 384), (255, 392)], 34), ('rect', (258, 390, 294, 444))],
    'ph_IMG_1719_(1)_JPG': [('rect', (508, 543, 572, 652))],
    'ph_IMG_2957_jpg': [('rect', (286, 572, 322, 642))],
}
TONE = None                                                                    # set by main: {'dark': L, 'cream': L}


def collar_inpaint(pid, img):
    spec = COLLAR.get(pid)
    if not spec:
        return img, None
    m = np.zeros(img.shape[:2], np.uint8)
    for kind, *rest in spec:
        if kind == 'line':
            pts, th = rest
            cv2.polylines(m, [np.array(pts, np.int32)], False, 255, th)
        else:
            x0, y0, x1, y1 = rest[0]
            cv2.rectangle(m, (x0, y0), (x1, y1), 255, -1)
    return cv2.inpaint(img, m, 9, cv2.INPAINT_TELEA), m > 0


def class_stats(alb, mask, excl):
    """L* medians of her white, dark and cream patches after the white normalisation: classes picked on patch scale
    (blurred Lab), then eroded so mixed fur at the patch borders and single dark hairs in white do not count."""
    lab = rgb2lab(np.clip(l2s(alb), 0, 1))
    H, W = mask.shape; sz = max(H, W)
    m = (cv2.erode((mask > 127).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) & ~excl
    mf = m.astype(np.float32); sg = 0.006 * sz
    blur = lambda x: cv2.GaussianBlur(x * mf, (0, 0), sg) / np.maximum(cv2.GaussianBlur(mf, (0, 0), sg), 1e-3)
    Lb, Ab, Bb = blur(lab[..., 0]), blur(lab[..., 1]), blur(lab[..., 2])
    chb = np.hypot(Ab, Bb)
    er = np.ones((max(3, int(0.01 * sz)) | 1,) * 2, np.uint8)
    core = lambda x: (cv2.erode(x.astype(np.uint8), er) > 0) & m
    dark = core((Lb < 45) & (chb < 14))
    cream = core((chb >= 14) & (Ab > 0) & (Bb > 8) & (Lb > 45))
    white = core((chb < 10) & (Lb > 72))
    L = lab[..., 0]
    f = lambda s_: (float(np.median(L[s_])), int(s_.sum())) if s_.sum() > 0.005 * m.sum() else (None, int(s_.sum()))
    return dict(dark=f(dark), cream=f(cream), white=f(white))


def tone(alb, st):
    """Piecewise-linear L* remap through this photo's dark and cream medians onto the targets (white fixed)."""
    if TONE is None:
        return alb
    xs, ys = [0.0], [0.0]
    for k in ('dark',):                     # cream is not remapped: its class picks up warm tabby fur in the darks
        if st[k][0] is not None and TONE.get(k) is not None:
            xs.append(st[k][0]); ys.append(TONE[k])
    xs += [float(PAL['white']['lab_median'][0]), 100.0]; ys += [float(PAL['white']['lab_median'][0]), 100.0]
    o = np.argsort(xs); xs = np.array(xs)[o]; ys = np.maximum.accumulate(np.array(ys)[o])
    lab = rgb2lab(np.clip(l2s(alb), 0, 1))
    lab[..., 0] = np.interp(lab[..., 0], xs, ys)
    return s2l(np.clip(lab2rgb(lab), 0, 1)).astype(np.float32)
LEGS = ('elbow.L', 'wrist.L', 'front_paw.L', 'elbow.R', 'wrist.R', 'front_paw.R', 'knee.L', 'hock.L', 'hind_paw.L',
        'knee.R', 'hock.R', 'hind_paw.R')


def s2l(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def l2s(x):
    x = np.clip(x, 0, None)
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def lab_lin(lab):
    return s2l(np.clip(lab2rgb(np.array(lab, float)[None, None])[0, 0], 0, 1))


WHITE_LIN = lab_lin(PAL['white']['lab_median'])
LUMA = np.array([0.2126, 0.7152, 0.0722])


# ---------------------------------------------------------------- per-photo colour
def normalise(img_bgr, mask, flat=False):
    """-> (albedo linear RGB float32, shading-confidence map, exclusion mask, stats). flat: one global gain per
    channel (white fur to palette white), no shading field, no near-black exclusion (her darks stay as dark as the
    gain leaves them)."""
    rgb = img_bgr[..., ::-1].astype(np.float32) / 255
    lin = s2l(rgb).astype(np.float32)
    H, W = mask.shape
    m = cv2.erode((mask > 127).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    # collar, tag, background bleed: saturated non-orange hues and near-black
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    hue, sat, val = hsv[..., 0].astype(int), hsv[..., 1].astype(int), hsv[..., 2].astype(int)
    excl = (sat > 115) & (val > 50) & ~((hue >= 5) & (hue <= 28))            # saturated, not orange: collar fabric
    Y = lin @ LUMA
    gain = np.ones(3, np.float32)
    for _ in range(3):                                                     # white candidates, white balance
        a = lin * gain
        lab = rgb2lab(np.clip(l2s(a), 0, 1))
        ch = np.hypot(lab[..., 1], lab[..., 2])
        Lm = lab[..., 0][m]
        top = np.quantile(Lm, 0.7)
        cand = m & ~excl & ((ch < 12) | ((lab[..., 2] < 4) & (ch < 22))) & (lab[..., 0] > min(top, 55)) & (lab[..., 0] < 99)
        if cand.sum() < 200:
            cand = m & ~excl & (lab[..., 0] >= top)
        # dilute grey fur is low-chroma as well: keep only candidates within 2.5x of the local white (max filter
        # over ~1/8 of the frame of the block-averaged candidate luminance)
        Ya = (lin * gain) @ LUMA
        kk = max(4, int(max(H, W) / 48)); sw_, sh_ = max(1, W // kk), max(1, H // kk)
        cy = cv2.resize(np.where(cand, Ya, 0).astype(np.float32), (sw_, sh_), interpolation=cv2.INTER_AREA)
        cd = cv2.resize(cand.astype(np.float32), (sw_, sh_), interpolation=cv2.INTER_AREA)
        cy = np.where(cd > 0.15, cy / np.maximum(cd, 1e-6), 0).astype(np.float32)
        loc = cv2.dilate(cy, np.ones((7, 7), np.uint8))
        loc = cv2.resize(loc, (W, H), interpolation=cv2.INTER_LINEAR)
        cand = cand & (Ya > 0.4 * loc)
        med = np.median(lin[cand], 0)
        gain = (WHITE_LIN / np.maximum(med, 1e-4)).astype(np.float32)
    if flat:
        alb = lin * gain
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        kb = max(15, int(round(0.022 * max(H, W)))) | 1
        bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kb, kb)))
        excl = excl | ((bh > 45) & (gray < 0.55 * (gray.astype(np.int32) + bh)))
        r_ = max(9, int(round(13 * max(H, W) / 1333)))
        excl = cv2.dilate(excl.astype(np.uint8), np.ones((r_, r_), np.uint8)) > 0
        st = dict(gain=gain.round(3).tolist(), white_px=int(cand.sum()), white_median_lin=np.round(med, 4).tolist(), flat=True)
        return alb.astype(np.float32), np.ones((H, W), np.float32), excl, st
    # shading field from white fur: ratio of the white-balanced luminance to the palette white luminance
    s = (lin * gain) / WHITE_LIN                                          # per channel: local white balance too
    sz = max(H, W)
    k = max(4, int(sz / 48))
    sw, sh = max(1, W // k), max(1, H // k)
    num = cv2.resize(np.where(cand[..., None], s, 0).astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)
    den = cv2.resize(cand.astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)[..., None]
    for sig in (1.5, 3, 6, 12):
        n2 = cv2.GaussianBlur(num, (0, 0), sig); d2 = cv2.GaussianBlur(den, (0, 0), sig)
        if d2.ndim == 2:
            d2 = d2[..., None]
        if sig == 1.5:
            S = n2 / np.maximum(d2, 1e-6); D = d2
        else:
            fill = D < 0.02
            S = np.where(fill, n2 / np.maximum(d2, 1e-6), S); D = np.maximum(D, d2)
    S = cv2.resize(S, (W, H), interpolation=cv2.INTER_LINEAR)
    Sy = np.clip(S @ LUMA, 0.45, 1.6)
    chroma = S / np.maximum(S @ LUMA, 1e-6)[..., None]                       # local cast, limited to +-25 %
    S = (Sy[..., None] * np.clip(chroma, 0.75, 1.25)).astype(np.float32)
    alb = lin * gain / S
    S = Sy.astype(np.float32)
    Lalb = rgb2lab(np.clip(l2s(alb), 0, 1))[..., 0]
    excl = excl | (Lalb < 24)                                                # near-black after normalisation: collar, tag shadow
    kb = max(15, int(round(0.022 * max(H, W)))) | 1                          # thin dark bands in lighter fur: the strap
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kb, kb)))
    clo = gray.astype(np.int32) + bh
    excl = excl | ((bh > 45) & (gray < 0.55 * clo))
    r_ = max(9, int(round(13 * max(H, W) / 1333)))
    excl = cv2.dilate(excl.astype(np.uint8), np.ones((r_, r_), np.uint8)) > 0
    conf = np.clip((S - 0.45) / 0.3, 0, 1).astype(np.float32)
    st = dict(gain=gain.round(3).tolist(), white_px=int(cand.sum()), shading_p5_p50_p95=np.quantile(S[m], [0.05, 0.5, 0.95]).round(3).tolist())
    return alb.astype(np.float32), conf, excl, st


# ---------------------------------------------------------------- outline warp
def outer(maskb):
    cs, _ = cv2.findContours(maskb.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea)[:, 0, :].astype(np.float64)
    return c


def resample(c, n):
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[c, c[:1]], axis=0), axis=1))]
    t = np.linspace(0, d[-1], n, endpoint=False)
    cc = np.r_[c, c[:1]]
    return np.stack([np.interp(t, d, cc[:, 0]), np.interp(t, d, cc[:, 1])], 1)


def dtw(A, B):
    n, m = len(A), len(B)
    C = ((A[:, None] - B[None]) ** 2).sum(-1)
    D = np.full((n + 1, m + 1), np.inf); D[0, 0] = 0
    for i in range(1, n + 1):
        row = C[i - 1]; prev = D[i - 1]
        diag = np.minimum(prev[:-1], prev[1:])                         # D[i-1, j-1], D[i-1, j]
        cur = D[i]
        for j in range(1, m + 1):
            cur[j] = row[j - 1] + min(diag[j - 1], cur[j - 1])
    i, j = n, m; path = []
    while i > 0 and j > 0:
        path.append((i - 1, j - 1))
        o = np.argmin([D[i - 1, j - 1], D[i - 1, j], D[i, j - 1]])
        i, j = (i - 1, j - 1) if o == 0 else ((i - 1, j) if o == 1 else (i, j - 1))
    return path[::-1]


def outline_warp(model_m, her_m, head_px, n=300):
    """TPS from model pixels to photo pixels; returns (grid displacement (gh, gw, 2) at step 4, info)."""
    H, W = her_m.shape
    a = resample(outer(model_m), n); b = resample(outer(her_m), n)
    i0 = int(np.argmin(((b - a[0]) ** 2).sum(1))); b = np.roll(b, -i0, 0)
    path = dtw(a, b)
    acc = {}
    for i, j in path:
        acc.setdefault(i, []).append(b[j])
    tgt = np.array([np.mean(acc[i], 0) for i in range(n)])
    d = tgt - a
    size = math.sqrt(her_m.sum())
    edge = (tgt[:, 0] < 3) | (tgt[:, 1] < 3) | (tgt[:, 0] > W - 4) | (tgt[:, 1] > H - 4) | \
           (a[:, 0] < 3) | (a[:, 1] < 3) | (a[:, 0] > W - 4) | (a[:, 1] > H - 4)
    keep = (np.linalg.norm(d, axis=1) < 0.06 * size) & ~edge
    src = np.r_[a[keep], head_px]; dd = np.r_[d[keep], np.zeros_like(head_px)]
    rbf = RBFInterpolator(src, dd, kernel='thin_plate_spline', smoothing=float(len(src)) * 2.0)
    gy, gx = np.mgrid[0:H:4, 0:W:4]
    g = np.stack([gx.ravel(), gy.ravel()], 1).astype(np.float64)
    disp = np.concatenate([rbf(g[k:k + 200000]) for k in range(0, len(g), 200000)]).reshape(gy.shape + (2,))
    res_before = np.linalg.norm(d[keep], axis=1)
    res_after = np.linalg.norm(rbf(a[keep]) - d[keep], axis=1)
    info = dict(pairs=int(keep.sum()), dropped=int((~keep).sum()), size_px=round(size, 1),
                residual_px_before_p50_p90=np.quantile(res_before, [0.5, 0.9]).round(1).tolist() if keep.any() else None,
                residual_px_after_p50_p90=np.quantile(res_after, [0.5, 0.9]).round(1).tolist() if keep.any() else None)
    return disp.astype(np.float32), info


# ---------------------------------------------------------------- mesh helpers
def vertex_normals(X, Fl):
    fn = torch.cross(X[Fl[:, 1]] - X[Fl[:, 0]], X[Fl[:, 2]] - X[Fl[:, 0]], dim=1)
    vn = torch.zeros_like(X).index_add_(0, Fl[:, 0], fn).index_add_(0, Fl[:, 1], fn).index_add_(0, Fl[:, 2], fn)
    return F.normalize(vn, dim=1)


def edges_of(Fn):
    e = np.r_[Fn[:, [0, 1]], Fn[:, [1, 2]], Fn[:, [2, 0]]]
    e = np.sort(e, 1)
    return np.unique(e, axis=0)


def diffuse(nv, E, val, iters):
    """Jacobi averaging on the vertex graph (val: (nv, k))."""
    A = sp.coo_matrix((np.ones(2 * len(E)), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(nv, nv)).tocsr()
    deg = np.asarray(A.sum(1)).ravel()
    P = sp.diags(1 / (deg + 1)) @ (A + sp.eye(nv))
    v = val.astype(np.float64)
    for _ in range(iters):
        v = P @ v
    return v


def screened(nv, E, Xr, known, kval, L):
    w = 1 / np.maximum(((Xr[E[:, 0]] - Xr[E[:, 1]]) ** 2).sum(1), 1e-10)
    A = sp.coo_matrix((np.r_[w, w], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(nv, nv)).tocsr()
    Lm = sp.diags(np.asarray(A.sum(1)).ravel()) - A + sp.eye(nv) / (L * L)
    unk = np.setdiff1d(np.arange(nv), known)
    out = np.zeros((nv, kval.shape[1])); out[known] = kval
    rhs = -(Lm[unk][:, known] @ kval)
    sol = spla.factorized(Lm[unk][:, unk].tocsc())
    for c in range(kval.shape[1]):
        out[unk, c] = sol(np.ascontiguousarray(rhs[:, c]))
    return out


class Texels:
    """Rasterised UV tile: texel -> (face, barycentrics)."""

    def __init__(self, cx, F_all, UV, tiles, tile, res):
        sel = np.where(tiles == tile)[0]
        uv = UV[sel].reshape(-1, 2).astype(np.float32).copy()
        uv[:, 0] -= tile
        clip = np.stack([uv[:, 0] * 2 - 1, (1 - uv[:, 1]) * 2 - 1, np.zeros(len(uv)), np.ones(len(uv))], 1).astype(np.float32)
        ft = torch.arange(len(uv), dtype=torch.int32, device=DEV).reshape(-1, 3)
        rast, _ = cx.dr.rasterize(cx.ctx, torch.tensor(clip, device=DEV)[None], ft, (res, res))
        eye = torch.eye(3, device=DEV).repeat(len(sel), 1)[None].contiguous()
        bary, _ = cx.dr.interpolate(eye, rast, ft)
        tri = rast[0, ..., 3].long() - 1
        valid = tri >= 0
        self.yx = valid.nonzero()                                          # (M, 2)
        self.face = torch.tensor(sel, device=DEV)[tri[valid]]
        self.bary = bary[0][valid]
        self.res, self.tile = res, tile
        self.valid = valid.cpu().numpy()

    def interp(self, Fl, A):
        f = Fl[self.face]
        return (A[f[:, 0]] * self.bary[:, :1] + A[f[:, 1]] * self.bary[:, 1:2] + A[f[:, 2]] * self.bary[:, 2:3])

    def image(self, vals, fill=0.0):
        vals = np.asarray(vals)
        img = np.full((self.res, self.res) + vals.shape[1:], fill, np.float32)
        yx = self.yx.cpu().numpy(); img[yx[:, 0], yx[:, 1]] = vals
        return img


def pushpull(img, valid):
    """Fill invalid texels from valid ones (pyramid push-pull)."""
    levels = []
    c, w = img * valid[..., None], valid.astype(np.float32)
    while min(c.shape[:2]) > 4:
        levels.append((c, w))
        c = cv2.resize(c, (c.shape[1] // 2, c.shape[0] // 2), interpolation=cv2.INTER_AREA)
        w = cv2.resize(w, (w.shape[1] // 2, w.shape[0] // 2), interpolation=cv2.INTER_AREA)
    cur = c / np.maximum(w, 1e-6)[..., None]
    for c, w in levels[::-1]:
        up = cv2.resize(cur, (c.shape[1], c.shape[0]), interpolation=cv2.INTER_LINEAR)
        cur = np.where(w[..., None] > 1e-6, c / np.maximum(w, 1e-6)[..., None], up)
    return np.where(valid[..., None], img, cur)


# ---------------------------------------------------------------- per-photo projection
def project_photo(cx, rig, pose, rec, texs, Fl, head_v, collar_v):
    img, mask = photo(rec)
    img, cmask = collar_inpaint(rec['id'], img)
    cam = Cam.from_dict(pose['camera'])
    H, W = mask.shape
    alb, conf, excl, cst = normalise(img, mask, flat=FLAT)
    if cmask is not None:
        excl = excl & ~cmask                                                 # inpainted: fur now, not collar
    cst['classes_L_before_tone'] = class_stats(alb, mask, excl)
    alb = tone(alb, cst['classes_L_before_tone'])
    cst['classes_L_after_tone'] = class_stats(alb, mask, excl)
    fit = placed(rig, cam, mask, pose)
    rv = torch.tensor(pose['rotvec'], dtype=torch.float32, device=DEV)
    with torch.no_grad():
        X, E, _ = fit.place(rv)
        Nv = vertex_normals(X, Fl)
        Rt, tt = fit.camR, fit.camt
        Y = X @ Rt.T + tt
        z = Y[:, 2:3]
        u = cam.f * Y[:, 0:1] / z + cam.cx; v = cam.f * Y[:, 1:2] / z + cam.cy
        clip = torch.cat([(u / W * 2 - 1) * z, (v / H * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
        Fz = fit.bfaces if fit.rigid is not None else rig.F             # body mode: her head is not where the model's is
        rast, _ = cx.dr.rasterize(cx.ctx, clip, Fz, (H, W))
        zb, _ = cx.dr.interpolate(z[None].contiguous(), rast, Fz)
        zbuf = torch.where(rast[0, ..., 3] > 0, zb[0, ..., 0], torch.full_like(zb[0, ..., 0], 1e3))
    model_m = (rast[0, ..., 3] > 0).cpu().numpy()
    her_m = mask > 127
    if fit.rigid is not None:
        # body placed on its own: her head (where the head-pinned placement puts the model's head) is cut out of
        # both outlines, so the warp does not pull the body's outline onto her head
        rig0 = fit.rigid; fit.rigid = None
        with torch.no_grad():
            X0, _, _ = fit.place(rv)
            Y0 = X0 @ Rt.T + tt; z0 = Y0[:, 2:3]
            u0 = cam.f * Y0[:, 0:1] / z0 + cam.cx; v0 = cam.f * Y0[:, 1:2] / z0 + cam.cy
            c0 = torch.cat([(u0 / W * 2 - 1) * z0, (v0 / H * 2 - 1) * z0, (z0 - 0.01) / 100 * z0, z0], 1)[None].contiguous()
            r0, _ = cx.dr.rasterize(cx.ctx, c0, fit.hfaces, (H, W))
        fit.rigid = rig0
        hz = (r0[0, ..., 3] > 0).cpu().numpy().astype(np.uint8)
        rr = int(HEADZONE_DIL * max(H, W)); hz = cv2.dilate(hz, np.ones((2 * rr + 1, 2 * rr + 1), np.uint8)) > 0
        model_m = model_m & ~hz; her_m = her_m & ~hz
    hp = torch.stack([u[head_v, 0], v[head_v, 0]], 1).cpu().numpy()
    hp = hp[(hp[:, 0] > 0) & (hp[:, 1] > 0) & (hp[:, 0] < W) & (hp[:, 1] < H)]
    hp = hp[np.linspace(0, len(hp) - 1, min(40, len(hp))).astype(int)]
    if fit.rigid is not None:
        hp = np.zeros((0, 2))
    disp, winfo = outline_warp(model_m, her_m, hp)
    dist_in = cv2.distanceTransform(model_m.astype(np.uint8), cv2.DIST_L2, 5)
    sc = max(H, W) / 1333
    her_e = cv2.erode(her_m.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(np.float32)
    T = lambda a: torch.tensor(a, dtype=torch.float32, device=DEV)
    # local area scale of the warp (model px -> photo px): compression / stretch means the pose is wrong there and
    # photo detail would be smeared along the surface
    gx_ = np.gradient(disp[..., 0] / 4.0); gy_ = np.gradient(disp[..., 1] / 4.0)
    jdet = (1 + gx_[1]) * (1 + gy_[0]) - gx_[0] * gy_[1]
    jw = np.clip(np.minimum(jdet, 1 / np.maximum(jdet, 1e-3)), 0, 1) ** 2
    jw_t = T(jw.astype(np.float32))[None, None]
    disp_t = T(disp).permute(2, 0, 1)[None]
    alb_t = T(alb).permute(2, 0, 1)[None]
    aux_t = T(np.stack([her_e, conf, 1 - excl.astype(np.float32)], 0))[None]
    dist_t = T(dist_in)[None, None]
    zbuf_t = zbuf[None, None]
    gh, gw = disp.shape[:2]

    def at(Pw, Nw, zone):
        Yp = Pw @ Rt.T + tt
        zz = Yp[:, 2]
        uu = cam.f * Yp[:, 0] / zz + cam.cx; vv = cam.f * Yp[:, 1] / zz + cam.cy
        gn = lambda img_t, x, y, w_, h_: F.grid_sample(img_t, torch.stack([x / w_ * 2 - 1, y / h_ * 2 - 1], -1)[None, None],
                                                       mode='bilinear', padding_mode='border', align_corners=False)[0, :, 0].T
        zs = F.grid_sample(zbuf_t, torch.stack([(uu + 0.5) / W * 2 - 1, (vv + 0.5) / H * 2 - 1], -1)[None, None], mode='nearest',
                           padding_mode='border', align_corners=False)[0, 0, 0]
        vis = (zz <= zs + 0.003 + 0.01 * zz) & (uu > 0) & (vv > 0) & (uu < W - 1) & (vv < H - 1)
        view = F.normalize(-Yp, dim=1)
        nc = (Nw @ Rt.T)
        cos = (nc * view).sum(1)
        dd = gn(disp_t, uu / 4, vv / 4, gw, gh)
        pu, pv = uu + dd[:, 0], vv + dd[:, 1]
        col = gn(alb_t, pu + 0.5, pv + 0.5, W, H)
        aux = gn(aux_t, pu + 0.5, pv + 0.5, W, H)
        din = gn(dist_t, uu + 0.5, vv + 0.5, W, H)[:, 0]
        ppmm = cam.f / zz / 1000
        wgt = (cos.clamp(min=0) ** 3) * (cos > COS_MIN) * ppmm * (din / (14 * sc)).clamp(0, 1) * vis
        wgt = wgt * (aux[:, 0] > 0.5) * aux[:, 1]
        exok = torch.where(zone, (aux[:, 2] > 0.5).float(), torch.ones_like(zone, dtype=torch.float32))
        dn = dd.norm(dim=1) / (0.035 * math.sqrt(her_m.sum()))
        wgt = wgt * torch.exp(-dn ** 2) * gn(jw_t, uu / 4, vv / 4, gw, gh)[:, 0]
        wgt = torch.stack([wgt * exok, wgt], 1)                              # (with collar exclusion, geometric only)
        if DEBUG is not None:
            DEBUG.update(vis=vis, cos=cos, din=din, inmask=aux[:, 0], conf=aux[:, 1], dn=dn, uu=uu, vv=vv)
        return col, wgt

    with torch.no_grad():
        cv_, wv = at(X, Nv, collar_v > 0.5)                                # per vertex
        wv = wv[:, 1]
        out = []
        for tx in texs:
            P = tx.interp(Fl, X); Nn = F.normalize(tx.interp(Fl, Nv), dim=1); Z = tx.interp(Fl, collar_v[:, None])[:, 0] > 0.5
            ct, wt = [], []
            for k in range(0, len(P), 2_000_000):
                c_, w_ = at(P[k:k + 2_000_000], Nn[k:k + 2_000_000], Z[k:k + 2_000_000]); ct.append(c_); wt.append(w_)
            wt = torch.cat(wt).float().cpu().numpy()
            out.append((torch.cat(ct).half().cpu().numpy(), wt[:, 0], wt[:, 1]))
    info = dict(colour=cst, warp=winfo, iou=pose['iou'], vertices_seen=int((wv > 0).sum().item()))
    return wv.cpu().numpy(), out, info


# ---------------------------------------------------------------- fallback
def fallback_body(tx, Fl, rig, rest_N):
    """Daylight albedo re-coloured to the palette; white on the legs and the underside."""
    img = cv2.imread(str(DAYLIGHT))[..., ::-1].astype(np.float32) / 255
    img = cv2.resize(img, (tx.res, tx.res), interpolation=cv2.INTER_AREA)
    yx = tx.yx.cpu().numpy()
    c = img[yx[:, 0], yx[:, 1]]
    sm = cv2.GaussianBlur(img, (0, 0), 6)[yx[:, 0], yx[:, 1]]
    lab = rgb2lab(sm[None])[0]; labd = rgb2lab(c[None])[0]
    cls = ['white', 'grey', 'cream']
    # classify the daylight texture on patch scale: chroma decides cream, lightness white vs grey
    ch = np.hypot(lab[:, 1], lab[:, 2])
    k = np.where(ch > 13, 2, np.where(lab[:, 0] > 66, 0, 1))
    cen = np.array([np.median(lab[k == i], 0) if (k == i).any() else np.array(PAL[nm]['lab_median']) for i, nm in enumerate(cls)])
    d2 = (((lab[:, None, :] - cen[None]) * np.array([1.0, 2.0, 2.0])) ** 2).sum(-1)
    wk = np.exp(-(d2 - d2.min(1, keepdims=True)) / (2 * 6.0 ** 2)); wk /= wk.sum(1, keepdims=True)
    out = np.zeros_like(labd)
    for i, nm in enumerate(cls):
        # each class's palette colour, plus the daylight texture's own deviation (mottling) at reduced strength
        dev = labd - cen[i]
        out += wk[:, i:i + 1] * (np.array(PAL[nm]['lab_median']) + dev * np.array([0.5, 0.3, 0.3]))
    rgb = np.clip(lab2rgb(out[None])[0], 0, 1)
    W = rig.W.cpu().numpy()
    legw = sum(W[:, rig.idx[b]] for b in LEGS)
    legv = torch.tensor(legw, dtype=torch.float32, device=DEV)[:, None]
    under = torch.tensor(np.clip((-rest_N[:, 2] - 0.35) / 0.3, 0, 1), dtype=torch.float32, device=DEV)[:, None]
    wv = torch.clamp(legv * 1.5, 0, 1) + under
    wt = tx.interp(Fl, wv.clamp(0, 1)).clamp(0, 1).cpu().numpy()
    white = s2l(np.clip(lab2rgb(np.array(PAL['white']['lab_median'])[None, None])[0, 0], 0, 1))
    lin = s2l(rgb) * (1 - wt) + white * wt
    return lin.astype(np.float32)


# ---------------------------------------------------------------- one photo per region
# primary sources per region of her body (rest-pose normals: +x her left, -y forward, +z up); every other photo only
# fills what these leave empty
# 0972 is side-on from her RIGHT (head to image right, the same as 3207; also the ruler's reading), so it is second
# to 3207 there; her left flank is only seen whole in 1239 (lying on her right side), which leads there when it is in the
# photo list (body46c on; body46b held it out and the three oblique left views shared the flank)
PRIMARY = {
    'right': [('ph_IMG_3207_jpg', 1.0), ('ph_IMG_0972_jpg', 0.5)],
    'left': [('ph_IMG_1239_JPG', 1.0), ('ph_PXL_20220318_171139698.MP_jpg', 0.6), ('ph_PXL_20210125_221805106_20_282_29_jpg', 0.6),
             ('ph_IMG_9845_JPG', 0.6)],
    'top': [('ph_IMG_1532_jpg', 1.0), ('ph_PXL_20220328_003341637.MP_jpg', 1.0)],
    'front': [('ph_IMG_1719_(1)_JPG', 1.0), ('ph_IMG_2957_jpg', 1.0)],
    'tail': [('ph_IMG_3207_jpg', 1.0), ('ph_IMG_1239_JPG', 1.0), ('ph_IMG_0972_jpg', 0.5)],
}


def merge_islands(tx, lab, P, min_texels):
    """Texel labels: every connected patch of one label smaller than min_texels (on the UV image) takes the most
    common label on its border (shards and rings where a photo's view breaks up); patches with no labelled
    neighbour (a whole small UV chart) are left alone."""
    img = np.full((tx.res, tx.res), -2, np.int32)
    yx = tx.yx.cpu().numpy(); img[yx[:, 0], yx[:, 1]] = lab
    k = np.ones((3, 3), np.uint8); merged = 0
    for _ in range(3):
        changed = 0
        for l in np.unique(lab):
            n, cc, st, _ = cv2.connectedComponentsWithStats((img == l).astype(np.uint8), connectivity=8)
            for c in np.where(st[1:, cv2.CC_STAT_AREA] < min_texels)[0] + 1:
                x0, y0, w, h = st[c, :4]
                sl = (slice(max(y0 - 2, 0), y0 + h + 2), slice(max(x0 - 2, 0), x0 + w + 2))
                m = cc[sl] == c
                ring = cv2.dilate(m.astype(np.uint8), k) .astype(bool) & ~m
                nb = img[sl][ring]; nb = nb[(nb != -2) & (nb != l)]
                if len(nb):
                    img[sl][m] = np.bincount(nb + 1).argmax() - 1; changed += 1
        merged += changed
        if not changed:
            break
    print('label islands merged', merged, flush=True)
    return img[yx[:, 0], yx[:, 1]]


def region_masks(rig, rest_N):
    W = rig.W.cpu().numpy()
    tailw = np.clip(sum(W[:, i] for b, i in rig.idx.items() if b.startswith('tail')) * 1.5, 0, 1)
    nx, ny, nz = rest_N[:, 0], rest_N[:, 1], rest_N[:, 2]
    c = lambda x: np.clip(x, 0, 1)
    top = c((nz - 0.1) / 0.3) * (1 - tailw)                  # wide enough for 1532's white band and cream patch
    return dict(right=c((-nx - 0.25) / 0.3) * (1 - top), left=c((nx - 0.25) / 0.3) * (1 - top), top=top,
                front=c((-ny - 0.3) / 0.3) * (1 - top), tail=tailw)


def vertex_labels(ids, WV, regions, nv, E, smooth=400, mode=100, fb_score=0.015):
    """Label per vertex (index into ids, len(ids) = fallback): primaries win their regions, the rest fill."""
    P = len(ids)
    q = np.stack([np.clip(WV[:, p] / max(np.quantile(WV[WV[:, p] > 0, p], 0.9), 1e-12), 0, 1) if (WV[:, p] > 0).any()
                  else np.zeros(nv) for p in range(P)], 1)
    prior = np.full((nv, P), 0.08)
    for r, srcs in PRIMARY.items():
        for pid, wr in srcs:
            if pid in ids:
                p = ids.index(pid); prior[:, p] = np.maximum(prior[:, p], wr * regions[r])
    sc = np.concatenate([prior * np.sqrt(q), np.full((nv, 1), fb_score)], 1)
    sc = diffuse(nv, E, sc, smooth)
    lab = sc.argmax(1)
    oh = np.eye(P + 1)[lab]
    lab = diffuse(nv, E, oh, mode).argmax(1)                              # mode filter: no islands under a few cm
    return lab, sc


def label_fuse(a, ids, tx, Fl, Sv, Gv, TC, TW, TG, ti, fb):
    """Texel label = the region's photo where it sees the texel (else the next best); colour = that photo's
    colour plus a low-frequency correction toward the blend of the neighbouring regions' photos (two-band blend:
    only the 1-2 cm around label borders changes)."""
    P = len(ids); res = a.res
    yx = tx.yx.cpu().numpy(); M = len(yx)
    S = tx.interp(Fl, torch.tensor(Sv, dtype=torch.float32, device=DEV)).cpu().numpy()
    G = tx.interp(Fl, torch.tensor(Gv, dtype=torch.float32, device=DEV)).cpu().numpy()
    G = G / np.maximum(G.max(1, keepdims=True), 1e-9)
    sig = 5 * res / 4096
    VF = []
    best = np.full(M, 0.002, np.float32) + S[:, P]; lab = np.full(M, P)
    for p in range(P):
        valid = TW[p][ti] > 0; vgeo = TG[p][ti] > 0
        if not valid.any():
            VF.append(None); continue
        vimg = tx.image(valid.astype(np.float32))
        vsv = cv2.GaussianBlur(vimg, (0, 0), sig)[yx[:, 0], yx[:, 1]]
        vsoft = cv2.GaussianBlur(tx.image(vgeo.astype(np.float32)), (0, 0), sig)[yx[:, 0], yx[:, 1]]
        exf = 0.25 + 0.75 * np.clip(vsv / np.maximum(vsoft, 1e-3), 0, 1)
        qv = np.clip(TW[p][ti] / max(np.quantile(TW[p][ti][valid], 0.9), 1e-9), 0, 1) ** 0.5
        qimg = cv2.GaussianBlur(tx.image(qv), (0, 0), sig)[yx[:, 0], yx[:, 1]] / np.maximum(vsv, 1e-3)
        vf = (np.clip(vsoft * 1.6 - 0.1, 0, 1) * np.clip(qimg, 0, 1) * exf).astype(np.float32)
        vf[vf < 0.2] = 0
        # small holes in a photo's view (grazing fur, a hair of occlusion) keep that photo (push-pull colour)
        # instead of letting another photo poke through as a shard
        vfs = cv2.GaussianBlur(tx.image((vf > 0).astype(np.float32)), (0, 0), 0.4 / 100 * a.tpm[ti])[yx[:, 0], yx[:, 1]]
        vf = np.maximum(vf, 0.5 * (vfs > 0.6) * (vsoft > 0.02))
        VF.append(vf.astype(np.float16))
        sc = (S[:, p] + 0.02 * G[:, p]) * vf
        up = sc > best; best[up] = sc[up]; lab[up] = p
    if a.min_island_cm2 > 0:
        lab = merge_islands(tx, np.where(lab < P, lab, -1), P, int(a.min_island_cm2 * 1e-4 * a.tpm[ti] ** 2))
        lab = np.where(lab < 0, P, lab)
    sigl = a.low_cm / 100 * a.tpm[ti]
    high = np.zeros((M, 3), np.float32); lowl = np.zeros((M, 3), np.float32)
    lowm = np.zeros((M, 3), np.float64); lw = np.zeros(M, np.float64)
    for p in range(P + 1):
        if p < P:
            if VF[p] is None:
                continue
            col = pushpull(tx.image(TC[p][ti].astype(np.float32)), tx.image((TW[p][ti] > 0).astype(np.float32)) > 0)
            wp = S[:, p] * (VF[p].astype(np.float32) > 0)
        else:
            col = pushpull(tx.image(fb), tx.valid); wp = S[:, P]
        low = cv2.GaussianBlur(col, (0, 0), sigl)[yx[:, 0], yx[:, 1]]
        c = col[yx[:, 0], yx[:, 1]]; m = lab == p
        high[m] = c[m]; lowl[m] = low[m]
        lowm += wp[:, None] * low; lw += wp
        del col
    corr = np.where(lw[:, None] > 1e-6, lowm / np.maximum(lw, 1e-6)[:, None] - lowl, 0)
    lin = np.clip(high + corr, 0, 1).astype(np.float32)
    return lin, np.where(lab < P, lab, -1)


def tone_prepass(ids, recs):
    stats = {}
    for pid in ids:
        img, mask = photo(recs[pid])
        img, cm = collar_inpaint(pid, img)
        alb, conf, excl, cst = normalise(img, mask)
        if cm is not None:
            excl = excl & ~cm
        stats[pid] = class_stats(alb, mask, excl)
    med = {k: float(np.median([v[k][0] for v in stats.values() if v[k][0] is not None])) for k in ('dark', 'cream')}
    return stats, med


# ---------------------------------------------------------------- main
def main():
    global TONE
    ap = argparse.ArgumentParser()
    ap.add_argument('--photos', required=True)
    ap.add_argument('--poses', default=str(B46 / 'poses'))
    ap.add_argument('--rig', default=str(B46 / 'rig_v46.npz'))
    ap.add_argument('--out', default=str(B46))
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--diffuse', type=int, default=120)
    ap.add_argument('--power', type=float, default=10.0)
    ap.add_argument('--cover', type=float, default=0.03, help='summed smoothed weight at which photos fully replace the fallback')
    ap.add_argument('--seam-len', type=float, default=0.02)
    ap.add_argument('--fusion', choices=['blend', 'label'], default='blend')
    ap.add_argument('--tone', choices=['none', 'median'], default='none', help='median: map every photo\'s dark and cream L* to the median over the photos')
    ap.add_argument('--low-cm', type=float, default=1.0, help='label mode: sigma of the low band blended across label borders')
    ap.add_argument('--suffix', default='46')
    ap.add_argument('--min-island-cm2', type=float, default=0.0, help='label mode: texel-label patches smaller than this merge into their neighbour')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rig = Rig(a.rig); cx = Ctx(); recs = records()
    d = rig.d
    Fn = d['skin_F']; UV = d['skin_UV']; nv = len(d['skin_V'])
    tiles = np.floor(UV[:, :, 0].mean(1)).astype(int)
    Fl = rig.F.long()
    tiles_v = np.full(nv, -1); tiles_v[Fn[tiles == 0].ravel()] = 0; tiles_v[Fn[tiles == 2].ravel()] = 2; tiles_v[Fn[tiles == 1].ravel()] = 1
    texs = [Texels(cx, Fn, UV, tiles, 0, a.res), Texels(cx, Fn, UV, tiles, 2, a.res)]
    print('texels body', len(texs[0].face), 'neck', len(texs[1].face), flush=True)
    E = edges_of(Fn)
    Xr = d['skin_V']
    rest_N = vertex_normals(rig.V, Fl).cpu().numpy()
    hv = np.unique(Fn[tiles == 1]); head_v = torch.tensor(hv[d['skin_W'][hv, rig.idx['head']] > 0.98][::50], device=DEV)
    nb = d['bone_rest'][rig.idx['neck']]; hb_ = d['bone_rest'][rig.idx['head']]
    p0, p1 = nb[:3, 3], hb_[:3, 3]
    tseg = np.clip(((Xr - p0) @ (p1 - p0)) / ((p1 - p0) @ (p1 - p0)), -0.6, 1.0)
    dseg = np.linalg.norm(Xr - (p0 + tseg[:, None] * (p1 - p0)), axis=1)
    collar_v = torch.tensor((dseg < 0.06) & (tiles_v != 1), dtype=torch.float32, device=DEV)   # 9 cm / near-head zones ate her dark nape saddle
    print('collar-zone vertices', int(collar_v.sum().item()), flush=True)
    ids = a.photos.split(',')
    if a.tone == 'median':
        tstats, TONE = tone_prepass(ids, recs)
        print('L* after white normalisation (dark, cream, white):', flush=True)
        for pid, v in tstats.items():
            print(f'  {pid:45s} dark {v["dark"][0]} cream {v["cream"][0]} white {v["white"][0]}', flush=True)
        print('painting with the medians', TONE, flush=True)
        PAL['grey']['lab_median'][0] = TONE['dark']; PAL['cream']['lab_median'][0] = TONE['cream']
    # texels per metre on each tile (rest surface)
    fa = 0.5 * np.linalg.norm(np.cross(Xr[Fn[:, 1]] - Xr[Fn[:, 0]], Xr[Fn[:, 2]] - Xr[Fn[:, 0]]), axis=1)
    a.tpm = {ti: math.sqrt(len(tx.face) / fa[tiles == tx.tile].sum()) for ti, tx in enumerate(texs)}
    print('texels per metre', {k: round(v) for k, v in a.tpm.items()}, flush=True)
    WV, TC, TW, TG, INFO = [], [], [], [], {}
    for pid in ids:
        pose = json.loads((Path(a.poses) / f'{pid}.json').read_text())
        wv, o, info = project_photo(cx, rig, pose, recs[pid], texs, Fl, head_v, collar_v)
        WV.append(wv); TC.append([x[0] for x in o]); TW.append([x[1] for x in o]); TG.append([x[2] for x in o]); INFO[pid] = info
        print(pid, json.dumps(info), flush=True)
    WV = np.stack(WV, 1)                                                   # (nv, P)
    trust = np.array([TRUST.get(p, 1.0) for p in ids])
    WV = WV * trust[None]
    sm = diffuse(nv, E, WV / max(np.quantile(WV[WV > 0], 0.99), 1e-9), a.diffuse)
    sm_t = torch.tensor(sm, dtype=torch.float32, device=DEV)
    results = {}
    if a.fusion == 'label':
        regions = region_masks(rig, rest_N)
        vlab, vsc = vertex_labels(ids, WV, regions, nv, E)
        Sv = diffuse(nv, E, np.eye(len(ids) + 1)[vlab], 50)
        np.save(out / 'vertex_labels.npy', vlab)
        print('vertex labels', {(ids + ['fallback'])[k]: int((vlab == k).sum()) for k in np.unique(vlab)}, flush=True)
    for ti, tx in enumerate(texs):
        if ti == 0:
            fb = fallback_body(tx, Fl, rig, rest_N)
        else:
            img = cv2.imread(str(NECK46))[..., ::-1].astype(np.float32) / 255
            img = cv2.resize(img, (a.res, a.res), interpolation=cv2.INTER_AREA)
            yx = tx.yx.cpu().numpy(); fb = s2l(img[yx[:, 0], yx[:, 1]]).astype(np.float32)
        if a.fusion == 'label':
            lin, cov = label_fuse(a, ids, tx, Fl, Sv, vsc, TC, TW, TG, ti, fb)
            Y = lin @ LUMA; ycap = float(lab_lin([PAL['white']['lab_q75'][0] + 4, 0, 0]) @ LUMA)
            lin = lin * np.minimum(1, ycap / np.maximum(Y, 1e-6))[:, None]
            results[ti] = dict(lin=lin.astype(np.float32), cov=cov, share=float((cov >= 0).mean()))
            continue
        ws = tx.interp(Fl, sm_t).cpu().numpy()                             # smoothed weights per texel (M, P)
        M = len(tx.face)
        num = np.zeros((M, 3), np.float64); den = np.zeros(M, np.float64); cover = np.zeros(M, np.float64)
        best = np.full(M, -1); bw = np.zeros(M)
        yx = tx.yx.cpu().numpy()
        for p in range(len(ids)):
            valid = TW[p][ti] > 0; vgeo = TG[p][ti] > 0
            if not valid.any():
                continue
            vimg = tx.image(valid.astype(np.float32))
            sig = 5 * a.res / 4096
            vsv = cv2.GaussianBlur(vimg, (0, 0), sig)[yx[:, 0], yx[:, 1]]
            vsoft = cv2.GaussianBlur(tx.image(vgeo.astype(np.float32)), (0, 0), sig)[yx[:, 0], yx[:, 1]]
            # collar holes: colour from the same photo's neighbouring fur (push-pull), weight only partly lowered
            exf = 0.25 + 0.75 * np.clip(vsv / np.maximum(vsoft, 1e-3), 0, 1)
            cimg = pushpull(tx.image(TC[p][ti].astype(np.float32)), vimg > 0)
            col = cimg[yx[:, 0], yx[:, 1]]
            q = np.clip(TW[p][ti] / max(np.quantile(TW[p][ti][valid], 0.9), 1e-9), 0, 1) ** 0.5
            qimg = cv2.GaussianBlur(tx.image(q), (0, 0), sig)[yx[:, 0], yx[:, 1]] / np.maximum(vsv, 1e-3)
            w1 = np.clip(ws[:, p], 0, None) * np.clip(vsoft * 1.6 - 0.1, 0, 1) * np.clip(qimg, 0, 1) * exf
            w = (w1 / a.cover) ** a.power
            num += w[:, None] * col.astype(np.float64); den += w; cover += w1
            del cimg
            up = w1 > bw; best[up] = p; bw[up] = w1[up]
        alpha = np.clip(cover / a.cover, 0, 1)[:, None]
        lin = alpha * num / np.maximum(den, 1e-30)[:, None] + (1 - alpha) * fb
        # highlights: cap the lightness at palette white q75 + 4
        Y = lin @ LUMA; ycap = float(lab_lin([PAL['white']['lab_q75'][0] + 4, 0, 0]) @ LUMA)
        lin = lin * np.minimum(1, ycap / np.maximum(Y, 1e-6))[:, None]
        cov = np.where(alpha[:, 0] > 0.5, best, -1)
        results[ti] = dict(lin=lin.astype(np.float32), cov=cov, share=float((alpha[:, 0] > 0.5).mean()))
    # head-to-neck seam: carry the step into the neck (screened Laplace on neck vertices)
    head_img = cv2.imread(str(HEAD46))[..., ::-1].astype(np.float32) / 255
    neck_lin_img = texs[1].image(results[1]['lin'])
    neck_pad = pushpull(neck_lin_img, texs[1].valid)
    hl = s2l(head_img)
    nf = np.where(tiles == 2)[0]; hf = np.where(tiles == 1)[0]
    seam = np.intersect1d(np.unique(Fn[nf]), np.unique(Fn[hf]))

    def corner_col(img, faces, tile):
        vals = {}
        for f in faces:
            for k in range(3):
                vi = Fn[f, k]
                if vi in seam_set:
                    uv = UV[f, k]; x = (uv[0] - tile) * img.shape[1] - 0.5; y = (1 - uv[1]) * img.shape[0] - 0.5
                    vals.setdefault(vi, []).append(cv2.getRectSubPix(img, (1, 1), (float(x), float(y)))[0, 0])
        return vals
    seam_set = set(seam.tolist())
    hb = cv2.GaussianBlur(hl, (0, 0), 3); nb = cv2.GaussianBlur(neck_pad, (0, 0), 3)
    fh = hf[np.isin(Fn[hf], seam).any(1)]; fnk = nf[np.isin(Fn[nf], seam).any(1)]
    ch, cn = corner_col(hb, fh, 1), corner_col(nb, fnk, 2)
    ks = [v for v in seam if v in ch and v in cn]
    delta = np.array([np.mean(ch[v], 0) - np.mean(cn[v], 0) for v in ks])
    nverts = np.unique(Fn[nf]); loc = {v: i for i, v in enumerate(nverts)}
    En = edges_of(np.vectorize(loc.get)(Fn[nf]))
    known = np.array([loc[v] for v in ks])
    dv = screened(len(nverts), En, Xr[nverts], known, delta, a.seam_len)
    dfull = np.zeros((nv, 3), np.float32); dfull[nverts] = dv
    dt = texs[1].interp(Fl, torch.tensor(dfull, device=DEV)).cpu().numpy()
    results[1]['lin'] = np.clip(results[1]['lin'] + dt, 0, 1)
    print('head seam step before (lin, p50/p90):', np.quantile(np.abs(delta).max(1), [0.5, 0.9]).round(4).tolist(), flush=True)
    # write
    pal_cols = np.array([[230, 25, 75], [60, 180, 75], [255, 225, 25], [0, 130, 200], [245, 130, 48], [145, 30, 180],
                         [70, 240, 240], [240, 50, 230], [210, 245, 60], [250, 190, 212], [0, 128, 128], [220, 190, 255],
                         [170, 110, 40], [128, 0, 0], [170, 255, 195], [128, 128, 0], [255, 215, 180], [0, 0, 128]], np.uint8)
    summary = dict(photos=ids, info=INFO, power=a.power, diffuse_iters=a.diffuse)
    for ti, nm in ((0, 'body'), (1, 'neck')):
        tx = texs[ti]; r = results[ti]
        srgb = l2s(r['lin'])
        img = pushpull(tx.image(srgb), tx.valid)
        cv2.imwrite(str(out / f'albedo_{nm}{a.suffix}_4k.png'), (np.clip(img, 0, 1)[..., ::-1] * 255 + 0.5).astype(np.uint8))
        cov = np.full((tx.res, tx.res, 3), 0, np.uint8)
        cc = np.where(r['cov'][:, None] >= 0, pal_cols[np.clip(r['cov'], 0, None) % len(pal_cols)], np.array([90, 90, 90], np.uint8))
        yx = tx.yx.cpu().numpy(); cov[yx[:, 0], yx[:, 1]] = cc
        cv2.imwrite(str(out / f'coverage_{nm}{a.suffix}.png'), cov[..., ::-1])
        won = {ids[p]: int((r['cov'] == p).sum()) for p in range(len(ids))}
        summary[nm] = dict(texels=int(len(r['cov'])), photo_share=round(r['share'], 4), fallback_texels=int((r['cov'] < 0).sum()), won=won)
    summary['legend'] = {ids[p]: pal_cols[p % len(pal_cols)].tolist() for p in range(len(ids))}
    summary['legend']['fallback'] = [90, 90, 90]
    summary['tone'] = TONE
    (out / f'body{a.suffix}.json').write_text(json.dumps(summary, indent=1))
    print(json.dumps({k: summary[k] for k in ('body', 'neck')}, indent=1))


if __name__ == '__main__':
    main()
