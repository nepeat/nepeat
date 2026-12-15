"""Paint the v4.5 neck tile (UV tile 1003: nape, back and sides of the neck, throat, chest prow) from the gallery photos
through the bounded head cameras, matched to the head tile and to the body albedo at its two seams.

  env/run base python -m emma3d.paint.mv_neck [--npz neck45/rig_v45_stand.npz] [--out neck45/albedo_neck_v45_4k.png]

The cameras (fit_full2/cameras_fit.json) are solved on the head, so they hold for the neck only near the head: a photo's
weight fades from full within 35 mm of the head to nothing at 75 mm (her neck bends from photo to photo). Each photo
gets the head paint's own white balance and harmonisation gains (head_v4b/albedo_head_v4b_4k.json), so the same fur
comes out the same colour on both tiles. Per texel the photo that sees it best wins (scores smoothed over the atlas),
regions are joined with the screened Poisson solve of emma3d.paint.poisson.
Where no photo holds: a smooth fill solved on the mesh (Laplace) from the photo-painted texels, the head tile's colours
along the head seam, the body albedo along the shoulder seam, and her white on the throat, chest and neck sides
(normals facing down, forward or sideways); the nape / crown-to-shoulder (normals up or back) take only photo or seam
colour. Fine fur detail there is the luminance detail of the nearest photo-painted texels.
Seams: the colour step at every head-seam and body-seam vertex is spread into the neck tile by a screened Laplace solve
(decay about 20 mm), so the neck meets both neighbours exactly; near the body seam the neck is also blurred to the body
albedo's sharpness. Writes the PNG, <out>_source.png (colour per photo; grey = fill), <out>.json.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spl
import torch
import torch.nn.functional as F
from scipy.spatial import cKDTree

from . import poisson as po
from . import project as pj
from .mv_measure import DEV, H2, ROOT, Ctx, cam_from
from .mv_views import full_mask

N45 = H2 / 'neck45'
HEADJ = H2 / 'head_v4b' / 'albedo_head_v4b_4k.json'
HEADTEX = H2 / 'head_v4b' / 'albedo_head_v4b_4k.png'
BODYTEX = ROOT / 'data/out/asset/albedo_paint_4k_daylight.png'


def rgbf(path):
    return cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255


def sample(img, uv_img):
    """Bilinear sample of img (H,W,3) at uv in image convention (u right, v down, [0,1])."""
    H, W = img.shape[:2]; n = len(uv_img); k = 4096; m = -(-n // k)
    mx = np.zeros(m * k, np.float32); my = np.zeros(m * k, np.float32)
    mx[:n] = uv_img[:, 0] * W - 0.5; my[:n] = uv_img[:, 1] * H - 0.5
    o = cv2.remap(img, mx.reshape(m, k), my.reshape(m, k), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return o.reshape(m * k, -1)[:n]


def laplace(nv, edges, X, known_idx, known_val, screen_len=None):
    """Solve sum_j w_ij (x_i - x_j) (+ x_i / L^2) = 0 on the vertex graph with x fixed on known_idx (Dirichlet)."""
    i, j = edges[:, 0], edges[:, 1]; X = np.asarray(X, np.float64); known_val = np.asarray(known_val, np.float64)
    w = 1.0 / np.maximum(np.linalg.norm(X[i] - X[j], axis=1), 1e-4) ** 2
    Wm = sp.coo_matrix((np.r_[w, w], (np.r_[i, j], np.r_[j, i])), shape=(nv, nv)).tocsr()
    deg = np.asarray(Wm.sum(1)).ravel()
    Lm = sp.diags(deg) - Wm
    if screen_len is not None:                                      # screening: x decays as exp(-dist / screen_len)
        Lm = Lm + sp.diags(np.full(nv, 1.0 / screen_len ** 2))
    known = np.zeros(nv, bool); known[known_idx] = True
    free = np.nonzero(~known)[0]
    x = np.zeros((nv, known_val.shape[1])); x[known_idx] = known_val
    A = Lm[free][:, free].tocsc(); B = -Lm[free][:, known_idx] @ known_val
    sol = spl.splu(A)
    for c in range(known_val.shape[1]):
        x[free, c] = sol.solve(np.asarray(B[:, c]).ravel())
    return x


def head_chart(cx_, Fa, UVa, tile, R):
    import nvdiffrast.torch as dr
    cu = UVa[tile == 1].reshape(-1, 2).copy(); cu[:, 0] -= 1; cu[:, 1] = 1 - cu[:, 1]
    uvt = torch.tensor(cu, device=DEV)
    clip = torch.cat([uvt * 2 - 1, torch.zeros_like(uvt[:, :1]), torch.ones_like(uvt[:, :1])], 1)[None].contiguous()
    rast, _ = dr.rasterize(cx_.ctx, clip, torch.arange(len(cu), device=DEV, dtype=torch.int32).reshape(-1, 3), (R, R))
    return (rast[0, ..., 3] > 0).cpu().numpy()


def body_mirror(cx_, X, Fa, UVa, tile, bseam, Bd, Pn, s_np, comp, R, D):
    """Near the shoulder seam, crossfade the neck into the body albedo continued across the seam by reflection: a neck
    texel at distance d from the seam takes the body colour at the mirrored point (distance d on the body side), with
    weight 1 - d/D. Colour and sharpness then change gradually instead of at the seam line."""
    bf = tile == 0
    cvv = Fa[bf].reshape(-1); cu = UVa[bf].reshape(-1, 2).copy(); cu[:, 1] = 1 - cu[:, 1]
    f = np.arange(len(cvv), dtype=np.int32).reshape(-1, 3)
    RB = Bd.shape[0]
    Pb, _, chb = pj.uv_atlas(cx_.ctx, torch.tensor(X[cvv], device=DEV), torch.tensor(f, device=DEV), torch.tensor(cu, device=DEV), RB)
    Pb = Pb.cpu().numpy()[chb.cpu().numpy()]
    Bs = Bd[chb.cpu().numpy()]
    # the seam as a dense point set along its edges (the mirror point must not jump from vertex to vertex)
    bs = np.zeros(len(X), bool); bs[bseam] = True
    E = np.concatenate([Fa[tile == 2][:, [0, 1]], Fa[tile == 2][:, [1, 2]], Fa[tile == 2][:, [2, 0]]])
    E = np.unique(np.sort(E[bs[E[:, 0]] & bs[E[:, 1]]], 1), axis=0)
    tt = np.linspace(0, 1, 12)[None, :, None]
    S = (X[E[:, 0]][:, None] * (1 - tt) + X[E[:, 1]][:, None] * tt).reshape(-1, 3)
    near = cKDTree(S).query(Pb)[0] < 2 * D + 0.005
    Pb, Bs = Pb[near], Bs[near]
    ds, si = cKDTree(S).query(Pn)
    sel = ds < D
    q = 2 * S[si[sel]] - Pn[sel]
    dd, ii = cKDTree(Pb).query(q, k=12)
    w = np.exp(-0.5 * (dd / 0.0008) ** 2) + 1e-9
    bc = (Bs[ii] * w[..., None]).sum(1) / w.sum(1)[:, None]
    flat = comp.reshape(-1, 3); idx = np.nonzero(s_np)[0][sel]
    wt = (1 - ds[sel] / D)[:, None] ** 1.5
    flat[idx] = flat[idx] * (1 - wt) + bc * wt
    print('body crossfade texels', int(sel.sum()), flush=True)
    return flat.reshape(comp.shape)


def head_band(cx_, X, Fa, UVa, tile, R, Hd, out):
    """The v4.5 head tile has faces head_v4b never painted (the graft band onto the neck, some stray chest faces): their
    UVs fall in the v4b padding. Paint them from the nearest painted head texels in 3D (Gaussian 4 mm), write a copy."""
    import nvdiffrast.torch as dr
    from .mv_paint import read_glb
    hf = tile == 1
    cvv = Fa[hf].reshape(-1); cu = UVa[hf].reshape(-1, 2).copy(); cu[:, 0] -= 1; cu[:, 1] = 1 - cu[:, 1]
    f = np.arange(len(cvv), dtype=np.int32).reshape(-1, 3)
    P, N, chart = pj.uv_atlas(cx_.ctx, torch.tensor(X[cvv], device=DEV), torch.tensor(f, device=DEV), torch.tensor(cu, device=DEV), R)
    P = P.cpu().numpy(); chart = chart.cpu().numpy()
    _, fc, uv4 = read_glb(str(H2 / 'head_v4b' / 'head_v4b_uv.glb'))
    uv4 = uv4.astype(np.float32).copy(); uv4[:, 0] -= np.floor(np.median(uv4[:, 0]))
    uvt = torch.tensor(uv4, device=DEV)
    clip = torch.cat([uvt * 2 - 1, torch.zeros_like(uvt[:, :1]), torch.ones_like(uvt[:, :1])], 1)[None].contiguous()
    rast, _ = dr.rasterize(cx_.ctx, clip, torch.tensor(fc, device=DEV, dtype=torch.int32), (R, R))
    A = (rast[0, ..., 3] > 0).cpu().numpy()
    Ae = cv2.erode(A.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    Hs = cv2.resize(Hd, (R, R), interpolation=cv2.INTER_AREA) if Hd.shape[0] != R else Hd.copy()
    src = chart & Ae; dst = chart & ~Ae
    tree = cKDTree(P[src]); dd, ii = tree.query(P[dst], k=24)
    w = np.exp(-0.5 * (dd / 0.004) ** 2) + 1e-12
    Hs[dst] = (Hs[src][ii] * w[..., None]).sum(1) / w.sum(1)[:, None]
    keep = chart | A
    pad = pj.push_pull(torch.tensor(Hs, device=DEV), torch.tensor(keep, dtype=torch.float32, device=DEV)).cpu().numpy()
    Hs = np.where(keep[..., None], Hs, pad)
    cv2.imwrite(str(out), cv2.cvtColor((np.clip(Hs, 0, 1) * 255).round().astype(np.uint8), cv2.COLOR_RGB2BGR))
    print('head band texels painted', int(dst.sum()), 'of', int(chart.sum()), flush=True)
    return Hs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--npz', default=str(N45 / 'rig_v45_stand.npz'))
    ap.add_argument('--sim', default=str(N45 / 'sim_rest.npy'))
    ap.add_argument('--cams', default=str(H2 / 'fit_full2' / 'cameras_fit.json'))
    ap.add_argument('--out', default=str(N45 / 'albedo_neck_v45_4k.png'))
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--near', type=float, default=0.02, help='photos at full weight within this distance of the head (m)')
    ap.add_argument('--far', type=float, default=0.05, help='photos unused beyond this distance of the head (m)')
    ap.add_argument('--max-grazing', type=float, default=55.0)
    ap.add_argument('--label-blur', type=float, default=14.0)
    ap.add_argument('--exclude', nargs='*', default=['front34_left_above'])
    ap.add_argument('--seam-decay', type=float, default=0.02)
    ap.add_argument('--lf-views', nargs='*', default=['rear34_left', 'rear34_right', 'rear_close', 'rear__', '34_right__'])
    ap.add_argument('--photo-lf', type=float, default=0.045, help='photo colours (low frequency) trusted within this distance of the head (m)')
    ap.add_argument('--detail', type=float, default=1.0)
    ap.add_argument('--body-fade', type=float, default=0.012, help='crossfade into the mirrored body albedo over this distance (m)')
    ap.add_argument('--head-out', default=str(N45 / 'albedo_head_v45_4k.png'))
    a = ap.parse_args()
    out = Path(a.out); out.parent.mkdir(parents=True, exist_ok=True)
    d = np.load(a.npz)
    sim = np.load(a.sim); s_, Rs, ts = sim[0], sim[1:10].reshape(3, 3), sim[10:]
    Vr = d['skin_V_rest'].astype(np.float64); X = (s_ * Vr @ Rs.T + ts).astype(np.float32)    # fit frame (cameras)
    Fa = d['skin_F']; UVa = d['skin_UV']; tile = np.floor(UVa[:, :, 0].mean(1)).astype(int)
    nfm = tile == 2
    # split neck mesh (one vertex per (vertex, uv))
    cv_ = Fa[nfm].reshape(-1); cuv = UVa[nfm].reshape(-1, 2)
    key = np.round(cuv * 1e6).astype(np.int64)
    kk = np.stack([cv_, key[:, 0], key[:, 1]], 1)
    uk, first, inv = np.unique(kk, axis=0, return_index=True, return_inverse=True)
    sv = cv_[first]; suv = cuv[first].copy(); suv[:, 0] -= 2; suv[:, 1] = 1 - suv[:, 1]   # image convention
    nf = inv.reshape(-1, 3).astype(np.int32)
    R = a.res
    cx_ = Ctx()
    vt = torch.tensor(X, device=DEV); ft = torch.tensor(Fa, device=DEV)
    # occluders: head and neck only. The body is in the rest pose here and in a different pose in every photo (in her rear
    # photos the head is up, at rest the shoulders would hide the nape), so it is not trusted to hide anything
    ft = torch.tensor(Fa[tile >= 1], device=DEV)
    P, N, chart = pj.uv_atlas(cx_.ctx, torch.tensor(X[sv], device=DEV), torch.tensor(nf, device=DEV), torch.tensor(suv, device=DEV), R)
    sel = chart.flatten(); s_np = sel.cpu().numpy(); chart_np = chart.cpu().numpy()
    Pf, Nf = P.reshape(-1, 3)[sel], N.reshape(-1, 3)[sel]
    tri = vt[torch.tensor(Fa, device=DEV).long()]
    vol = float((tri[:, 0] * torch.cross(tri[:, 1], tri[:, 2], dim=1)).sum() / 6)
    if vol < 0:
        Nf = -Nf
    # rest-frame (canonical) normals for the region prior
    Nr = torch.tensor(Rs.T, dtype=torch.float32, device=DEV)
    Ncan = (Nf @ Nr.T).cpu().numpy()                                  # fit -> rest rotation is Rs^T
    head_v = np.unique(Fa[tile == 1]); body_v = np.unique(Fa[tile == 0]); neck_v = np.unique(Fa[nfm])
    dh = torch.tensor(cKDTree(X[head_v]).query(Pf.cpu().numpy())[0], device=DEV, dtype=torch.float32)
    wdist = ((a.far - dh) / (a.far - a.near)).clamp(0, 1)
    hj = json.loads(HEADJ.read_text())
    views = json.loads((H2 / 'views.json').read_text())['views']
    cams = json.loads(Path(a.cams).read_text())
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    cc = H2 / 'camcheck.json'
    dropped = set(json.loads(cc.read_text()).get('drop', [])) if cc.exists() else set()
    cmin = math.cos(math.radians(a.max_grazing))
    names, SL, CL = [], [], []
    for vn, cam in cams.items():
        if vn not in views or vn in dropped or any(vn.startswith(e) for e in a.exclude) or vn not in hj['gains']:
            continue
        view = views[vn]
        img = rgbf(view['source_image'])
        W, H = cam.get('image_wh', view['image_wh'])
        if img.shape[:2] != (H, W):
            img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
        m = full_mask(idx[view['index']], img.shape)
        g = np.array(hj['gains'][vn]) * np.array(hj['harmonise_gains_vs_anchor'].get(vn, [1, 1, 1]))
        img = np.clip(np.clip(img * np.array(hj['gains'][vn]), 0, 1) * np.array(hj['harmonise_gains_vs_anchor'].get(vn, [1, 1, 1])), 0, 1).astype(np.float32)
        core = cv2.erode((m > 127).astype(np.uint8), np.ones((9, 9), np.uint8))
        hsv = cv2.cvtColor((img * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)
        hh, ss = hsv[..., 0].astype(np.int32) * 2, hsv[..., 1]
        col_m = ((ss > 90) & ((hh > 50) & (hh < 340))) | ((ss > 110) & ((hh >= 340) | (hh < 8)))
        col_m = col_m | ((hsv[..., 2] < 50) & (ss < 110))                 # the black collar band and its shadow
        col_m = cv2.morphologyEx(col_m.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        k_ = max(5, int(0.015 * max(img.shape[:2])) | 1)
        core = core * (1 - cv2.dilate(col_m, np.ones((k_, k_), np.uint8)))
        Rm, t, fpx, (cx, cy) = cam_from(cam['params_rotvec_t_logf'], W, H)
        Rt = torch.tensor(Rm, dtype=torch.float32, device=DEV); tt = torch.tensor(t, dtype=torch.float32, device=DEV)
        Y = vt @ Rt.T + tt; z = Y[:, 2:3]
        u = fpx * Y[:, :2] / z + torch.tensor([cx, cy], device=DEV)
        clip = torch.cat([(u[:, :1] / W * 2 - 1) * z, (u[:, 1:2] / H * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
        rast, _ = cx_.dr.rasterize(cx_.ctx, clip, ft, (H, W))
        depth, _ = cx_.dr.interpolate(z[None].contiguous(), rast, ft)
        depth = torch.where(rast[0, ..., 3] > 0, depth[0, ..., 0], torch.full_like(depth[0, ..., 0], 1e9))
        Yp = Pf @ Rt.T + tt; zp = Yp[:, 2]
        up = fpx * Yp[:, :2] / zp[:, None] + torch.tensor([cx, cy], device=DEV)
        gx = torch.stack([up[:, 0] / W * 2 - 1, up[:, 1] / H * 2 - 1], 1)[None, None]
        inside = (up[:, 0] >= 0) & (up[:, 0] < W) & (up[:, 1] >= 0) & (up[:, 1] < H)
        dz = F.grid_sample(depth[None, None], gx, mode='nearest', align_corners=False)[0, 0, 0]
        vis = inside & (zp <= dz + 0.0008 + 2.0 * zp / fpx)
        co = F.grid_sample(torch.tensor(core, dtype=torch.float32, device=DEV)[None, None], gx, mode='nearest', align_corners=False)[0, 0, 0] > 0.5
        C = torch.tensor(-Rm.T @ t, dtype=torch.float32, device=DEV)
        cos = (Nf * F.normalize(C[None] - Pf, dim=1)).sum(1)
        ppmm = fpx / zp / 1000.0
        ramp = ((cos - cmin) / (1 - cmin) * 4).clamp(0, 1)
        s = (vis & co).float() * ramp * cos.clamp(min=0) ** 4 * ppmm.clamp(max=20) / 20 * wdist
        col = F.grid_sample(torch.tensor(img, device=DEV).permute(2, 0, 1)[None], gx, mode='bilinear', align_corners=False)[0, :, 0].T
        mx, mn = col.max(1).values, col.min(1).values; sat = (mx - mn) / mx.clamp(min=1e-3)
        r_, g_, b_ = col.unbind(1)
        hue_bad = (g_ > r_ * 0.98) | (b_ > r_ * 0.95) | ((r_ - g_) > 2.2 * (g_ - b_).clamp(min=0.01))
        s = s * ~((sat > 0.28) & hue_bad)
        SL.append(s.cpu().numpy().astype(np.float32)); CL.append(col.clamp(0, 1).cpu().numpy().astype(np.float32))
        names.append(vn)
        print(vn, 'texels seen', int((s > 0.01).sum()), flush=True)
    K = len(names)

    def to_img(x):
        im = np.zeros((R * R,) + x.shape[1:], np.float32); im[s_np] = x; return im.reshape((R, R) + x.shape[1:])
    blur = []
    for k in range(K):
        sk = SL[k]
        b_ = to_img(sk); w_ = to_img((sk > 0).astype(np.float32))
        b_ = cv2.GaussianBlur(b_, (0, 0), a.label_blur) / np.maximum(cv2.GaussianBlur(w_, (0, 0), a.label_blur), 1e-3)
        blur.append(b_.reshape(-1)[s_np] * (sk > 0))
    blur = np.stack(blur, 0)
    lab = np.argmax(blur, 0); bestw = blur[lab, np.arange(blur.shape[1])]
    smax = np.stack(SL, 0).max(0)
    cov = (bestw > 0.004) & (smax > 0.004)
    lab[~cov] = -1
    photo = np.zeros((len(lab), 3), np.float32)
    for k in range(K):
        mk = lab == k; photo[mk] = CL[k][mk]
    tex = to_img(photo); covI = to_img(cov.astype(np.float32)) > 0.5
    labI = np.where(chart_np, np.where(to_img(lab.astype(np.float32) + 1) > 0, to_img(lab.astype(np.float32)), 254), 255).astype(np.int64)
    # photo regions joined (screened Poisson inside the covered part; uncovered texels are a region of their own)
    filled = pj.push_pull(torch.tensor(tex, device=DEV), torch.tensor(covI, dtype=torch.float32, device=DEV)).cpu().numpy()
    tex = np.where(covI[..., None], tex, filled)
    po.FACE = -999
    seam = po.island_seam_pairs(P.cpu().numpy(), chart_np)
    tex, res_, nb = po.solve(tex, labI, chart_np, seam[:2], length=400.0, face_pull=0.0, iters=2500)
    # ---- smooth fill on the mesh for what no photo holds
    pal = json.loads((H2 / 'palette.json').read_text())
    white = cv2.cvtColor(np.array([[pal['classes']['white']['lab_median']]], np.float32), cv2.COLOR_Lab2RGB)[0, 0]
    nv_all = len(X)
    gid = -np.ones(nv_all, np.int64); gid[neck_v] = np.arange(len(neck_v))
    E = np.concatenate([Fa[nfm][:, [0, 1]], Fa[nfm][:, [1, 2]], Fa[nfm][:, [2, 0]]]); E = np.unique(np.sort(E, 1), axis=0)
    El = gid[E]
    # per neck vertex: its neck-uv (first corner), head / body colour when on a seam
    vuv = np.zeros((nv_all, 2), np.float32); vuv[sv] = suv
    Hd = rgbf(HEADTEX); Bd = rgbf(BODYTEX)
    def tile_col(tid, img_):
        fm = tile == tid; cvv = Fa[fm].reshape(-1); cu = UVa[fm].reshape(-1, 2).copy(); cu[:, 0] -= tid; cu[:, 1] = 1 - cu[:, 1]
        o = np.zeros((nv_all, 3), np.float32); n_ = np.zeros(nv_all)
        np.add.at(o, cvv, sample(img_, cu)); np.add.at(n_, cvv, 1)
        return o / np.maximum(n_, 1)[:, None]
    Hd = head_band(cx_, X, Fa, UVa, tile, R, Hd, Path(a.head_out))
    hcol, bcol = tile_col(1, Hd), tile_col(0, Bd)
    hseam = np.intersect1d(neck_v, head_v); bseam = np.intersect1d(neck_v, body_v)
    # ---- colour field (low frequency) on the mesh: head seam, body seam, the photos where they hold (near the head, on
    # the back and sides of the neck: under the chin the photos are in shadow), her white on the throat, chest and neck
    # sides, her grey on the dorsal midline away from the head. Fine detail comes from the photos (high-pass) below.
    covm = covI.astype(np.float32)
    # photo colour field: only the rear and side 3/4 views (in them her head is carried up and the neck shows as in 'stand';
    # the front and top views see the neck folded under the chin or from above, and project white onto the nape)
    lk = [k for k, n_ in enumerate(names) if any(n_.startswith(p) for p in a.lf_views)]
    sw_ = np.zeros(len(s_np if False else SL[0]), np.float32); cw_ = np.zeros((len(SL[0]), 3), np.float32)
    for k in lk:
        ok_ = (CL[k][:, 1] <= np.maximum(CL[k][:, 0], CL[k][:, 2]) + 0.01).astype(np.float32)   # no green cast (laptop screen, lawn)
        sw_ += SL[k] * ok_; cw_ += (SL[k] * ok_)[:, None] * CL[k]
    lfc = to_img(cw_ / np.maximum(sw_, 1e-6)[:, None]); lfm = to_img((sw_ > 0.004).astype(np.float32))
    lf = cv2.GaussianBlur(lfc * lfm[..., None], (0, 0), 8) / np.maximum(cv2.GaussianBlur(lfm, (0, 0), 8), 1e-3)[..., None]
    ncol = sample(lf, vuv[neck_v])
    vcov = sample(cv2.erode(lfm, np.ones((9, 9), np.uint8))[..., None].repeat(3, -1), vuv[neck_v])[:, 0] > 0.5
    print('rear-view colour field on', int(vcov.sum()), 'of', len(neck_v), 'neck vertices', flush=True)
    Vp = d['skin_V_pose'].astype(np.float64)                         # the stand pose: head up, as in her photos
    vn_ = np.zeros((nv_all, 3)); fnr = np.cross(Vp[Fa[:, 1]] - Vp[Fa[:, 0]], Vp[Fa[:, 2]] - Vp[Fa[:, 0]])
    for k in range(3):
        np.add.at(vn_, Fa[:, k], fnr)
    vn_ /= np.linalg.norm(vn_, axis=1, keepdims=True) + 1e-12
    if vol < 0:
        vn_ = -vn_
    nn = vn_[neck_v]
    up_back = nn[:, 2] * 0.8 + nn[:, 1] * 0.6
    nape = np.clip((up_back + 0.15) / 0.45, 0, 1)                    # 0 below -0.15 (throat, chest, lower sides), 1 above 0.3
    dh_v = cKDTree(X[head_v]).query(X[neck_v])[0]
    grey = cv2.cvtColor(np.array([[pal['classes']['grey']['lab_q25']]], np.float32), cv2.COLOR_Lab2RGB)[0, 0]   # her nape grey is the darker grey
    # constraint sets are opened on the mesh (a lone vertex pinned to grey or white makes a spot in the solve)
    Wn = sp.coo_matrix((np.ones(2 * len(El)), (np.r_[El[:, 0], El[:, 1]], np.r_[El[:, 1], El[:, 0]])), shape=(len(neck_v),) * 2).tocsr()
    Wn = sp.diags(1 / np.maximum(np.asarray(Wn.sum(1)).ravel(), 1)) @ Wn
    def opened(m, it=3):
        x = m.astype(np.float64)
        for _ in range(it):
            x = Wn @ x
        return m & (x > 0.8)
    zp = Vp[neck_v, 2]
    use_ph = opened(vcov & (dh_v < a.photo_lf))
    wv = np.nonzero(opened(~use_ph & (nape < 0.02) & (dh_v > 0.012)))[0]
    gv = np.nonzero(opened(~use_ph & (nape > 0.98) & (dh_v > 0.025) & (zp > np.median(zp))))[0]
    bv = np.isin(bseam, Fa[nfm].reshape(-1)); print('body seam colour median (ventral / dorsal)',
          np.median(bcol[bseam][nape[gid[bseam]] < 0.02], 0).round(3), np.median(bcol[bseam][nape[gid[bseam]] > 0.98], 0).round(3),
          'white prior', white.round(3), 'grey prior', grey.round(3), flush=True)
    pc = np.nonzero(use_ph)[0]
    kidx = np.concatenate([gid[hseam], gid[bseam], pc, wv, gv])
    kval = np.concatenate([hcol[hseam], bcol[bseam], ncol[pc], np.repeat(white[None], len(wv), 0), np.repeat(grey[None], len(gv), 0)])
    _, ui = np.unique(kidx, return_index=True); kidx, kval = kidx[ui], kval[ui]       # seams first win
    fillv = laplace(len(neck_v), El, X[neck_v], kidx, kval)

    def raster_attr(attr_v):                                          # per neck vertex -> atlas
        av = np.asarray(attr_v[gid[sv]], np.float32)
        import nvdiffrast.torch as dr
        uvt = torch.tensor(suv, device=DEV)
        clip = torch.cat([uvt * 2 - 1, torch.zeros_like(uvt[:, :1]), torch.ones_like(uvt[:, :1])], 1)[None].contiguous()
        rast, _ = dr.rasterize(cx_.ctx, clip, torch.tensor(nf, device=DEV), (R, R))
        o, _ = dr.interpolate(torch.tensor(av, device=DEV)[None].contiguous(), rast, torch.tensor(nf, device=DEV))
        return o[0].cpu().numpy()
    fillI = raster_attr(fillv)
    # fine detail: luminance high-pass of the photo texels; where no photo holds, a swatch of it tiled (mirrored)
    L_ = tex.mean(-1)
    lb = cv2.GaussianBlur(np.where(covI, L_, 0), (0, 0), 3) / np.maximum(cv2.GaussianBlur(covm, (0, 0), 3), 1e-3)
    hf = np.where(covI, L_ / np.maximum(lb, 0.05) - 1, 0).astype(np.float32)
    # swatch: the largest white, fully painted patch of the head tile (her own white fur, at the head's sharpness)
    HL = Hd.mean(-1); hl_b = cv2.GaussianBlur(HL, (0, 0), 3)
    hch = head_chart(cx_, Fa, UVa, tile, R)
    okw = (hch & (cv2.GaussianBlur(HL, (0, 0), 12) > 0.72)).astype(np.uint8)
    dist = cv2.distanceTransform(cv2.erode(okw, np.ones((5, 5), np.uint8)), cv2.DIST_L2, 5)
    yy, xx = np.unravel_index(np.argmax(dist), dist.shape); hw = int(max(16, min(dist[yy, xx] / 1.5, 256)))
    sw = (HL / np.maximum(hl_b, 0.05) - 1)[yy - hw:yy + hw, xx - hw:xx + hw].astype(np.float32)
    print('detail swatch from head tile at', (int(xx), int(yy)), 'half', hw, flush=True)
    sw = np.concatenate([np.concatenate([sw, sw[:, ::-1]], 1), np.concatenate([sw[::-1], sw[::-1, ::-1]], 1)], 0)
    tiled = np.tile(sw, (R // sw.shape[0] + 1, R // sw.shape[1] + 1))[:R, :R]
    wsoft = cv2.GaussianBlur(cv2.erode(covm, np.ones((7, 7), np.uint8)), (0, 0), 10)
    # photo detail only near the head (beyond, the photos' whiskers, collar and tag edges would be baked in as scratches)
    wnear = to_img(np.clip((0.04 - dh.cpu().numpy()) / 0.02, 0, 1).astype(np.float32))
    wsoft = wsoft * wnear
    hf_all = np.clip(hf * wsoft + tiled * (1 - wsoft), -0.3, 0.3)
    comp = np.clip(fillI * (1 + a.detail * hf_all[..., None]), 0, 1)
    comp[..., 2] = np.minimum(comp[..., 2], comp[..., 0] + 0.01)          # no blue / green casts (her greys are warm)
    comp[..., 1] = np.minimum(comp[..., 1], comp[..., 0] + 0.01)
    comp = np.where(chart_np[..., None], comp, 0)
    # ---- seam matching: the step at head-seam and body-seam vertices spread by a screened Laplace solve
    comp_p = pj.push_pull(torch.tensor(comp, device=DEV), torch.tensor(chart_np, dtype=torch.float32, device=DEV)).cpu().numpy()
    comp_p = np.where(chart_np[..., None], comp, comp_p)
    compv = sample(comp_p, vuv[neck_v])
    sidx = np.r_[gid[hseam], gid[bseam]]
    sval = np.r_[hcol[hseam], bcol[bseam]] - compv[sidx]
    _, ui = np.unique(sidx, return_index=True); sidx, sval = sidx[ui], sval[ui]
    corr = laplace(len(neck_v), El, X[neck_v], sidx, sval, screen_len=a.seam_decay)
    comp = np.clip(comp + raster_attr(corr), 0, 1)
    # body seam sharpness: blur toward the body side (the body albedo is softer)
    dB = cKDTree(X[bseam]).query(Pf.cpu().numpy())[0]
    wb = to_img(np.clip(1 - dB / 0.02, 0, 1).astype(np.float32))[..., None]
    cp = pj.push_pull(torch.tensor(comp, device=DEV), torch.tensor(chart_np, dtype=torch.float32, device=DEV)).cpu().numpy()
    cp = np.where(chart_np[..., None], comp, cp)
    comp = comp * (1 - wb) + cv2.GaussianBlur(cp, (0, 0), 2) * wb
    comp = body_mirror(cx_, X, Fa, UVa, tile, bseam, Bd, Pf.cpu().numpy(), s_np, comp, R, a.body_fade)
    pad = pj.push_pull(torch.tensor(comp, device=DEV), torch.tensor(chart_np, dtype=torch.float32, device=DEV)).cpu().numpy()
    full = np.where(chart_np[..., None], comp, pad)
    cv2.imwrite(str(out), cv2.cvtColor((np.clip(full, 0, 1) * 255).round().astype(np.uint8), cv2.COLOR_RGB2BGR))
    rng = np.random.default_rng(3); palc = rng.integers(60, 255, (K, 3))
    sm = np.zeros((R, R, 3), np.uint8); sm[chart_np] = (128, 128, 128)
    labf = to_img(lab.astype(np.float32))
    for k in range(K):
        sm[chart_np & covI & (labf == k)] = palc[k]
    cv2.imwrite(str(out.with_name(out.stem + '_source.png')), cv2.cvtColor(sm, cv2.COLOR_RGB2BGR))
    rep = dict(npz=a.npz, cams=a.cams, views=names, near_m=a.near, far_m=a.far, max_grazing_deg=a.max_grazing,
               photo_covered_frac=float(covI[chart_np].mean()), poisson=dict(residual=res_, border_edges=nb),
               won={n_: int((labf[chart_np & covI] == k).sum()) for k, n_ in enumerate(names)},
               seams=dict(head_vertices=int(len(hseam)), body_vertices=int(len(bseam)),
                          head_step_mean=float(np.abs(sval[:len(hseam)]).mean()) if len(hseam) else None),
               white=white.tolist(), source_legend={n_: palc[k].tolist() for k, n_ in enumerate(names)} | {'fill': [128, 128, 128]})
    Path(str(out.with_suffix('')) + '.json').write_text(json.dumps(rep, indent=1))
    print(json.dumps({k: rep[k] for k in ('photo_covered_frac', 'won', 'seams')}), flush=True)


if __name__ == '__main__':
    main()
