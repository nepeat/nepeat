"""Daylight coat palette: her three coat classes (white, blue-grey, cream) measured on daylight photos, and a daylight
version of the body albedo made by mapping the texture's own classes onto them.

  env/run base python -m emma3d.fur.palette photos      # per-photo class medians (CIELAB) + the robust palette
  env/run base python -m emma3d.fur.palette texture     # classify the body albedo, write the daylight albedo
Photos: the head paint's sources (portrait p24 = IMG_0011, and the 7N5A DSLR series), her cutout alpha only, eroded.
Classes on photos: rules relative to the photo's own white point (rule_classes): cream = chromatic orange-yellow,
white = near the white point, grey = dark and not chromatic; unassigned pixels (shaded white, shaded cream, eyes,
nose) are not counted. Robust statistics: per image the median of the class pixels outside the darkest / brightest 2 %
of L; the palette is the median over images; an image whose white point is dark (L < 60) or cast (|a*| > 8, |b*| > 20)
is left out. Each photo's class medians are first shifted in a*, b* so its white point lands on the median white point
of the photos used (per-photo white balance removed; L untouched).
Texture (lamp-lit paint): a 3-component Gaussian mixture in CIELAB on the patch-scale colour (texture smoothed over 16
texels, inside the body tile's UV islands), started from lamp-lit means (white, brownish grey, tan) with a short EM;
each texel keeps its soft membership w_k, and its colour becomes  sum_k w_k T_k(x),  T_k = the per-class affine map in
LAB that takes the texture class's median / spread to the photo class's median / spread (L spread ratio capped to
0.6..1.6, chroma spread never amplified; deviations beyond 3 MAD clipped). Patch borders stay where the memberships change; inside
a patch the light/dark texture survives (scaled, not flattened).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from skimage.color import lab2rgb, rgb2lab

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data/out/fur/groom2/color'
BODY = ROOT / 'data/out/asset/albedo_paint_4k.png'
DAYLIGHT = ROOT / 'data/out/asset/albedo_paint_4k_daylight.png'
CLASSES = ('white', 'grey', 'cream')
PHOTOS = ['ph_20210320-7N5A6793_jpg', 'ph_20210320-7N5A6787_jpg', 'ph_20210319-7N5A6776_jpg', 'ph_20210327-7N5A6858_jpg',
          'ph_20210319-7N5A6758_jpg', 'ph_20210319-7N5A6768_jpg', 'ph_20210320-7N5A6794_jpg']


def photo_pixels(pid):
    """(rgb uint8 HxWx3, mask bool) for a gallery id or 'p24'."""
    if pid == 'p24':
        I = cv2.imread(str(ROOT / 'data/out/head/BEST/portraits/p24.png'), cv2.IMREAD_UNCHANGED)
        a = I[..., 3]
    else:
        I = cv2.imread(str(ROOT / f'data/sets/photos/cutouts/{pid}.png'), cv2.IMREAD_UNCHANGED)
        a = I[..., 3]
    rgb = cv2.cvtColor(I[..., :3], cv2.COLOR_BGR2RGB)
    m = cv2.erode((a > 230).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    return rgb, m


def lab_of(rgb8):
    return rgb2lab(rgb8.astype(np.float32) / 255.0)


def gmm(X, init, iters=60, reg=1.0):
    """Plain EM, full covariances. X (N,3) Lab, init (K,3) means -> means, covs, weights, resp function."""
    K = len(init)
    mu = np.array(init, float)
    cov = np.stack([np.diag([60.0, 20.0, 20.0])] * K)
    pi = np.full(K, 1.0 / K)

    def logp(X):
        out = np.empty((len(X), K))
        for k in range(K):
            d = X - mu[k]
            ic = np.linalg.inv(cov[k])
            out[:, k] = np.log(pi[k]) - 0.5 * np.einsum('ni,ij,nj->n', d, ic, d) - 0.5 * np.log(np.linalg.det(cov[k]))
        return out

    for _ in range(iters):
        lp = logp(X)
        lp -= lp.max(1, keepdims=True)
        r = np.exp(lp); r /= r.sum(1, keepdims=True)
        nk = r.sum(0) + 1e-9
        pi = nk / nk.sum()
        mu = (r.T @ X) / nk[:, None]
        for k in range(K):
            d = X - mu[k]
            cov[k] = (r[:, k, None] * d).T @ d / nk[k] + reg * np.eye(3)

    def resp(Y):
        lp = logp(Y); lp -= lp.max(1, keepdims=True)
        r = np.exp(lp); return r / r.sum(1, keepdims=True)
    return mu, cov, pi, resp


def classify(lab, sample=200000, seed=0):
    """Fit the 3-class mixture on (a sample of) Lab pixels; returns means and the responsibility function.
    Class order by construction: white = highest L of the two low-chroma components, cream = highest b*."""
    rng = np.random.default_rng(seed)
    X = lab[rng.choice(len(lab), min(sample, len(lab)), replace=False)]
    C = np.hypot(X[:, 1], X[:, 2])
    lo, hi = np.percentile(X[:, 0], [20, 90])
    init = [[hi, np.median(X[:, 1]), np.median(X[:, 2])],
            [lo, np.median(X[:, 1]), np.median(X[:, 2]) - 3],
            [np.median(X[:, 0]), *np.median(X[C > np.percentile(C, 85)][:, 1:], 0)]]
    mu, cov, pi, resp = gmm(X, init)
    # relabel: cream = max b*; of the other two, white = max L
    ic = int(np.argmax(mu[:, 2]))
    rest = [k for k in range(3) if k != ic]
    iw = max(rest, key=lambda k: mu[k, 0]); ig = min(rest, key=lambda k: mu[k, 0])
    order = [iw, ig, ic]
    return mu[order], cov[order], (lambda Y: resp(Y)[:, order])


def rule_classes(lab):
    """Photo classes by rule, relative to the photo's own white point (robust to exposure and a mild cast).
    White point: median a*, b* of the brightest low-chroma pixels.  Returns hard memberships (N,3) and the white point."""
    L, a, b = lab[:, 0], lab[:, 1], lab[:, 2]
    C = np.hypot(a, b)
    top = (L > np.percentile(L, 85)) & (C < np.percentile(C, 50))
    aw, bw = np.median(a[top]), np.median(b[top])
    Lw = np.percentile(L[C < np.percentile(C, 50)], 90)
    a_, b_ = a - aw, b - bw
    C_ = np.hypot(a_, b_)
    r = np.zeros((len(lab), 3), np.float32)
    r[:, 2] = (C_ > 9) & (b_ > 4) & (a_ > -2) & (L > 35)                      # cream: chromatic, orange-yellow
    r[:, 0] = (C_ < 6) & (L > Lw - 12)                                         # white: near the white point
    r[:, 1] = (C_ < 9) & (L < Lw - 25) & (L > 15) & (r[:, 2] == 0)             # grey: dark, not chromatic
    return r, dict(L=float(Lw), a=float(aw), b=float(bw))


def robust_stats(lab, r, conf=0.8):
    L = lab[:, 0]
    lo, hi = np.percentile(L, [2, 98])
    keep = (L > lo) & (L < hi)
    st = {}
    for k, name in enumerate(CLASSES):
        sel = keep & (r[:, k] > conf)
        v = lab[sel]
        st[name] = dict(n=int(sel.sum()), frac=float(sel.mean()), median=np.median(v, 0).round(2).tolist() if len(v) else None,
                        iqr=(np.percentile(v, 75, 0) - np.percentile(v, 25, 0)).round(2).tolist() if len(v) else None,
                        mad=(1.4826 * np.median(np.abs(v - np.median(v, 0)), 0)).round(2).tolist() if len(v) else None)
    return st


def photos(out=OUT):
    out.mkdir(parents=True, exist_ok=True)
    per, tiles = {}, []
    for pid in ['p24'] + PHOTOS:
        rgb, m = photo_pixels(pid)
        lab = lab_of(rgb)
        X = lab[m]
        r, wp = rule_classes(X)
        st = robust_stats(X, r)
        st['white_point'] = wp
        st['cast'] = bool(wp['L'] < 60 or abs(wp['a']) > 8 or abs(wp['b']) > 20)
        per[pid] = st
        # class map tile for the review sheet: photo | classes (white / grey / cream false colours)
        R = np.zeros(m.shape + (3,), np.uint8); R[:] = 60
        cols = np.array([[245, 245, 245], [70, 90, 140], [230, 150, 60]], np.uint8)
        lab_full = r.argmax(1); conf = r.max(1) > 0.8
        Rm = R[m]; Rm[conf] = cols[lab_full[conf]]; Rm[~conf] = 130; R[m] = Rm
        h = 360; s = h / rgb.shape[0]
        a_ = cv2.resize(rgb, (int(rgb.shape[1] * s), h)); b_ = cv2.resize(R, (int(rgb.shape[1] * s), h), interpolation=cv2.INTER_NEAREST)
        t = np.hstack([a_, b_]); cv2.putText(t, pid.replace('ph_', '')[:22], (8, 24), 0, 0.7, (255, 255, 0), 2)
        tiles.append(t)
        print(pid, 'cast' if st['cast'] else '', {c: (st[c]['median'], round(st[c]['frac'], 3)) for c in CLASSES})
    use = [p for p in per if not per[p]['cast']]
    # chromatic adaptation to one white: each photo's class colours shifted in a*, b* by (reference white - its white),
    # the reference white = median of the photos' white points (removes the per-photo white balance, keeps her colours)
    ref = np.median([[per[p]['white_point']['a'], per[p]['white_point']['b']] for p in use], 0)
    for p in use:
        sh = ref - np.array([per[p]['white_point']['a'], per[p]['white_point']['b']])
        for c in CLASSES:
            if per[p][c]['median'] is not None:
                per[p][c]['adapted'] = (np.array(per[p][c]['median']) + np.r_[0, sh]).round(2).tolist()
    pal = {'reference_white_ab': ref.round(2).tolist()}
    for c in CLASSES:
        V = np.array([per[p][c]['adapted'] for p in use if per[p][c]['median'] is not None and per[p][c]['frac'] > 0.05])
        S = np.array([per[p][c]['mad'] for p in use if per[p][c]['mad'] is not None])
        pal[c] = dict(median=np.median(V, 0).round(2).tolist(), between_photos_mad=(1.4826 * np.median(np.abs(V - np.median(V, 0)), 0)).round(2).tolist(),
                      within_mad=np.median(S, 0).round(2).tolist(), n_photos=len(V))
    res = dict(photos_used=use, photos_left_out=[p for p in per if per[p]['cast']], palette=pal, per_photo=per)
    (out / 'palette.json').write_text(json.dumps(res, indent=1))
    W = max(t.shape[1] for t in tiles)
    tiles = [cv2.copyMakeBorder(t, 0, 0, 0, W - t.shape[1], cv2.BORDER_CONSTANT, value=(0, 0, 0)) for t in tiles]
    half = (len(tiles) + 1) // 2
    colA, colB = tiles[:half], tiles[half:]
    if len(colB) < len(colA):
        colB.append(np.zeros_like(colA[0]))
    cv2.imwrite(str(out / 'palette_classes.jpg'), cv2.cvtColor(np.hstack([np.vstack(colA), np.vstack(colB)]), cv2.COLOR_RGB2BGR))
    print(json.dumps(pal, indent=1))
    return res


def body_mask(A, uv_npz=OUT / 'rest_uv.npz', grow=6):
    """Texels covered by the rest mesh's faces in the body tile (u in [0, 1)), grown a few texels into the bake margin.
    rest_uv.npz: loop UVs / polygons of emma_rest dumped from the fur .blend."""
    H, W = A.shape[:2]
    z = np.load(uv_npz)
    uv, st, tot = z['uv'], z['st'], z['tot']
    m = np.zeros((H, W), np.uint8)
    for s, t in zip(st, tot):
        p = uv[s:s + t]
        if p[:, 0].max() >= 1.0:
            continue
        pts = np.stack([p[:, 0] * W, (1 - p[:, 1]) * H], 1)
        cv2.fillPoly(m, [np.round(pts * 4).astype(np.int32)], 1, shift=2)
    return cv2.dilate(m, np.ones((2 * grow + 1, 2 * grow + 1), np.uint8)) > 0


def smooth_lab(lab, m, sigma):
    w = cv2.GaussianBlur(m.astype(np.float32), (0, 0), sigma) + 1e-6
    return np.stack([cv2.GaussianBlur(lab[..., k] * m, (0, 0), sigma) / w for k in range(3)], -1)


TEX_INIT = [[58, 0.5, 3], [32, 3.5, 8], [52, 3, 15]]   # lamp-lit paint: white, (brownish) grey, tan cream


def texture(out=OUT, src=BODY, dst=DAYLIGHT, cap=(0.6, 1.6), sigma=16, clip=3.0, lcap=None, settle=0, tag=''):
    """lcap: upper bound of the L* gain (the photos' within-class spread includes lighting, so a gain above 1 amplified
    the paint's mottling and lifted the grey patches: v4b uses 1.0); settle: fixed-point passes that move each class's
    achieved median (soft memberships mix the classes) onto the palette median."""
    pal = json.loads((out / 'palette.json').read_text())['palette']
    pal = {c: pal[c] for c in CLASSES}
    A = cv2.cvtColor(cv2.imread(str(src)), cv2.COLOR_BGR2RGB)
    m = body_mask(A)
    lab = lab_of(A).astype(np.float32)
    X = lab[m]
    # classes from the patch-scale colour (the texture smoothed over ~sigma texels), so a dark strand inside a cream
    # patch stays cream; a short EM from the lamp-lit starting means
    Xs = smooth_lab(lab, m, sigma)[m]
    rng = np.random.default_rng(0)
    mu, cov, pi, resp = gmm(Xs[rng.choice(len(Xs), min(300000, len(Xs)), replace=False)], TEX_INIT, iters=3)
    r = resp(Xs)
    st = robust_stats(X, r)
    print('texture classes', {c: st[c]['median'] for c in CLASSES}, {c: round(st[c]['frac'], 3) for c in CLASSES})
    Y = np.zeros_like(X)
    maps = {}
    for k, c in enumerate(CLASSES):
        src_med, src_mad = np.array(st[c]['median']), np.maximum(np.array(st[c]['mad']), 0.5)
        dst_med = np.array(pal[c]['median'])
        dst_mad = np.array(pal[c]['within_mad'])
        g = np.clip(dst_mad / src_mad, *cap)
        g[1:] = np.clip(g[1:], cap[0], 1.0)      # chroma spread never amplified (would re-introduce the lamp tint)
        if lcap is not None:
            g[0] = min(g[0], lcap)
        maps[c] = dict(src=src_med.tolist(), dst=dst_med.tolist(), gain=g.round(3).tolist())
        dev = np.clip(X - src_med, -clip * src_mad, clip * src_mad)   # black paint holes / glints do not survive
        Y += r[:, k, None] * (dst_med + dev * g)
    for _ in range(settle):
        got = robust_stats(np.clip(Y, [0, -128, -128], [100, 127, 127]), r)
        for k, c in enumerate(CLASSES):
            Y += r[:, k, None] * (np.array(pal[c]['median']) - np.array(got[c]['median']))[None]
    Y[:, 0] = np.clip(Y[:, 0], 0, 100)
    lab2 = lab.copy(); lab2[m] = Y
    rgb = np.clip(lab2rgb(lab2), 0, 1)
    rgb8 = (rgb * 255 + 0.5).astype(np.uint8)
    rgb8[~m] = A[~m]
    cv2.imwrite(str(dst), cv2.cvtColor(rgb8, cv2.COLOR_RGB2BGR))
    # class membership map (for the render-side label pass): R = white, G = grey, B = cream
    W = np.zeros(A.shape, np.float32); W[m] = r
    cv2.imwrite(str(out / f'albedo_classes_4k{tag}.png'), cv2.cvtColor((W * 255 + 0.5).astype(np.uint8), cv2.COLOR_RGB2BGR))
    chk = robust_stats(Y, r)
    res = dict(src=str(src), dst=str(dst), texture_means=mu.round(2).tolist(), texture_classes=st, maps=maps, daylight_classes=chk)
    (out / f'texture_map{tag}.json').write_text(json.dumps(res, indent=1))
    print('daylight texture classes', {c: chk[c]['median'] for c in CLASSES})
    s = 1024
    sm = lambda x: cv2.resize(x, (s, s), interpolation=cv2.INTER_AREA)
    cv2.imwrite(str(out / f'albedo_before_after{tag}.jpg'), cv2.cvtColor(np.hstack([sm(A), sm(rgb8), sm((W * 255).astype(np.uint8))]), cv2.COLOR_RGB2BGR))


def calib(out=OUT, labels='r1/lab', calib_dir='calib', tag=''):
    """Precomp curve from the hair-response renders (groom_render.py --what calib: every strand one grey level c):
    R(c) = median linear render of the coat (body-tile pixels of the label pass, eroded), averaged over the views.
    The hair colour that makes a patch of albedo a render like a, relative to her white (albedo a_w, rendered with c = 1):
    c(a) = R^-1(R(1) a / a_w).  Written as curve points (a, c) to precomp_curve.json."""
    import glob
    from .palette_check import srgb_to_lin
    pal = json.loads((out / 'palette.json').read_text())['palette']
    a_w = float(srgb_to_lin(lab2rgb(np.array(pal['white']['median'])[None, None])[0, 0]).max())
    res = {}
    for f in sorted(glob.glob(str(out / calib_dir / 'calib_*.png'))):
        _, c, view = Path(f).stem.split('_', 2)
        L = cv2.imread(str(out / f'{labels}_{view}.png'), cv2.IMREAD_UNCHANGED)
        B = cv2.cvtColor(cv2.imread(f), cv2.COLOR_BGR2RGB) / 255.0
        m = cv2.erode(((L[..., :3].max(2) > 200) & (L[..., 3] > 250)).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
        res.setdefault(float(c), []).append(float(np.median(srgb_to_lin(B[m]), 0).mean()))
    cs = np.array(sorted(res)); R = np.array([np.mean(res[c]) for c in cs])
    pts = [[round(float(a_w * r / R[-1]), 4), float(c)] for c, r in zip(cs, R)]
    d = dict(curve=pts, white_albedo=a_w, response={f'{c:.3f}': round(float(r), 4) for c, r in zip(cs, R)},
             _doc='hair colour c as a function of albedo a (linear), one curve on every channel: c = R^-1(R(1) a / a_w), '
                  'R = the measured response of the v4 groom under neutral soft light (palette.calib)')
    (out / f'precomp_curve{tag}.json').write_text(json.dumps(d, indent=1))
    print(json.dumps(d))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['photos', 'texture', 'calib'])
    ap.add_argument('--tag', default='', help="v4b: texture -> albedo_paint_4k_daylight_v4b.png, lcap 1.0, settle 2; calib -> precomp_curve_v4b.json")
    ap.add_argument('--calib_dir', default='calib')
    ap.add_argument('--labels', default='r1/lab')
    a = ap.parse_args()
    if a.cmd == 'texture' and a.tag:
        texture(dst=DAYLIGHT.with_name(DAYLIGHT.stem + '_' + a.tag + '.png'), lcap=1.0, settle=2, tag='_' + a.tag)
    elif a.cmd == 'calib':
        calib(labels=a.labels, calib_dir=a.calib_dir, tag=('_' + a.tag) if a.tag else '')
    else:
        {'photos': photos, 'texture': texture}[a.cmd]()


if __name__ == '__main__':
    main()
