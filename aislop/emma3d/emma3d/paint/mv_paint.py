"""Paint a head (or neck) texture tile from many gallery photos at once.

  env/run base python -m emma3d.paint.mv_paint --mesh GLB --cams CAMS.json --out PNG [--mode head|neck]
        [--base PNG] [--res 4096] [--ref-white p24]

Cameras are per-view solves in the mesh's own frame (mv_measure / mv_fit: rotvec, t, log f; principal point at the
image centre). Per texel and photo: visible (depth test against the mesh from that camera), inside the photo's cat matte
eroded by 4 px (no background, no outline pixels), at most 60 deg from square-on (cos >= 0.5). Each texel takes the
photo that sees it most squarely, weighted by how many photo pixels per mm it gets there; regions from different
photos are blended with a screened Poisson solve (seams across UV islands matched in 3D). Every photo is white-balanced
and exposed so that her white fur matches the white of the p24 portrait. Texels no photo covers are filled from their
neighbours (push-pull) and counted.
Neck mode: throat, chest and neck sides are her white (p24 white, carrying the fine luminance detail of --base); only
upward / backward-facing texels (the nape) take photo colour.
Writes the PNG, <out>_source.png (colour per photo, magenta = filled), <out>.json (coverage, gains, legend).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import poisson as po
from . import project as pj
from .mv_measure import DEV, H2, ROOT, T_UP, Ctx, cam_from
from .mv_views import full_mask

HB = ROOT / 'data/out/head/BEST/portraits'


def white_of(img, mask):
    """Mean colour of her white fur: bright, low-chroma pixels inside the mask."""
    px = img[mask > 0].reshape(-1, 3).astype(np.float32)
    lum = px.mean(1); ch = (px.max(1) - px.min(1)) / np.maximum(px.max(1), 1e-3)
    sel = (ch < np.quantile(ch, 0.35)) & (lum > np.quantile(lum, 0.8))
    return px[sel].mean(0)


def ref_white():
    img = cv2.cvtColor(cv2.imread(str(HB / 'p24_crop.jpg')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    al = cv2.resize(cv2.imread(str(HB / 'p24_alpha.png'), cv2.IMREAD_GRAYSCALE), (img.shape[1], img.shape[0]))
    return white_of(img, al > 200)


def read_glb(path):
    """POSITION, TEXCOORD_0 and indices of the first primitive of a .glb (also when it carries no material)."""
    import struct
    b = Path(path).read_bytes()
    n = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20 + n]); binoff = 20 + n + 8
    def acc(i):
        a_ = j['accessors'][i]; bv = j['bufferViews'][a_['bufferView']]
        dt = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a_['componentType']]
        k = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a_['type']]
        off = binoff + bv.get('byteOffset', 0) + a_.get('byteOffset', 0)
        return np.frombuffer(b, dt, a_['count'] * k, off).reshape(a_['count'], k) if k > 1 else \
            np.frombuffer(b, dt, a_['count'], off)
    p = j['meshes'][0]['primitives'][0]
    pos = acc(p['attributes']['POSITION']).astype(np.float32)
    uv = acc(p['attributes']['TEXCOORD_0']).astype(np.float32) if 'TEXCOORD_0' in p['attributes'] else np.zeros((len(pos), 2), np.float32)
    return pos, acc(p['indices']).reshape(-1, 3).astype(np.int32), uv


def load(path):
    import trimesh
    m = trimesh.load(str(path), force='mesh', process=False)
    if not hasattr(m.visual, 'uv') or m.visual.uv is None:
        pos, fc, uvr = read_glb(path)
        return pos @ T_UP.T, fc, np.stack([uvr[:, 0] - math.floor(float(np.median(uvr[:, 0]))), uvr[:, 1]], 1), \
            math.floor(float(np.median(uvr[:, 0])))       # glTF texcoords are already v-down
    v = np.asarray(m.vertices, np.float32) @ T_UP.T
    uv = np.asarray(m.visual.uv, np.float32).copy()
    tile = math.floor(float(np.median(uv[:, 0])))
    uv[:, 0] -= tile; uv[:, 1] = 1 - uv[:, 1]
    return v, np.asarray(m.faces, np.int32), uv, tile


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', required=True)
    ap.add_argument('--cams', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--mode', default='head', choices=['head', 'neck'])
    ap.add_argument('--base', default=None)
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--max-grazing', type=float, default=50.0)
    ap.add_argument('--anchor', default='front__', help='view-name prefix pinned in the Poisson blend')
    ap.add_argument('--landmarks', default=None, help='mesh landmarks (eyes, nose): the anchor wins near them')
    ap.add_argument('--anchor-boost', type=float, default=4.0)
    ap.add_argument('--label-blur', type=float, default=14.0, help='atlas px')
    ap.add_argument('--exclude', nargs='*', default=[], help='view-name prefixes not painted from (held out)')
    a = ap.parse_args()
    out = Path(a.out)
    v, f, uv, tile = load(a.mesh)
    cx_ = Ctx()
    vt, ft, uvt = torch.tensor(v, device=DEV), torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
    R = a.res
    P, N, chart = pj.uv_atlas(cx_.ctx, vt, ft, uvt, R)
    sel = chart.flatten()
    Pf, Nf = P.reshape(-1, 3)[sel], N.reshape(-1, 3)[sel]
    tri = vt[ft.long()]
    vol = float((tri[:, 0] * torch.cross(tri[:, 1], tri[:, 2], dim=1)).sum() / 6)
    ctr = vt.mean(0)
    fn_ = torch.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0], dim=1)
    out_frac = float((((tri.mean(1) - ctr) * fn_).sum(1) * (1 if vol >= 0 else -1) > 0).float().mean())
    orient_ok = a.mode != 'neck' and out_frac > 0.8                 # closed, consistently wound
    if a.mode == 'neck':                                            # open shells: orient by the centroid
        Nf = Nf * torch.sign(((Pf - ctr) * Nf).sum(1, keepdim=True) + 1e-9)
    elif orient_ok and vol < 0:
        Nf = -Nf
    print('winding outward fraction', round(out_frac, 3), 'trusted' if orient_ok else 'not trusted (|cos| + depth test)', flush=True)
    near_face = np.zeros(int(sel.sum()), np.float32)
    if a.landmarks:
        Ld = json.loads(Path(a.landmarks).read_text()); Ld = Ld.get('landmarks', Ld)
        pts = np.array([Ld[k] for k in ('eye_left', 'eye_right', 'nose_tip') if k in Ld], np.float32)
        dmin = torch.cdist(Pf, torch.tensor(pts, device=DEV)).min(1).values.cpu().numpy()
        near_face = np.clip((0.022 - dmin) / 0.008, 0, 1).astype(np.float32)
    views = json.loads((H2 / 'views.json').read_text())['views']
    cams = json.loads(Path(a.cams).read_text())
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    wref = ref_white()
    cmin = math.cos(math.radians(a.max_grazing))
    cc = H2 / 'camcheck.json'
    dropped = set(json.loads(cc.read_text()).get('drop', [])) if cc.exists() else set()
    names, gains, SL, CL = [], {}, [], []
    for vn, cam in cams.items():
        if vn not in views or any(vn.startswith(e) for e in a.exclude) or vn in dropped:
            continue
        view = views[vn]
        img = cv2.cvtColor(cv2.imread(view['source_image']), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        W, H = cam.get('image_wh', view['image_wh'])
        if img.shape[:2] != (H, W):
            img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
        m = full_mask(idx[view['index']], img.shape)
        g = wref / white_of(img, m > 127)
        gains[vn] = g.tolist()
        img = np.clip(img * g, 0, 1)
        core = cv2.erode((m > 127).astype(np.uint8), np.ones((9, 9), np.uint8))
        # the rainbow collar (and tags): strongly coloured, non-fur hues, grown by ~1.5 % of the image so its blurred
        # edges and the dark band under it go too
        hsv = cv2.cvtColor((img * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)
        hh, ss = hsv[..., 0].astype(np.int32) * 2, hsv[..., 1]
        col_m = ((ss > 90) & ((hh > 50) & (hh < 340))) | ((ss > 110) & ((hh >= 340) | (hh < 8)))
        col_m = cv2.morphologyEx(col_m.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        k_ = max(5, int(0.015 * max(img.shape[:2])) | 1)
        col_m = cv2.dilate(col_m, np.ones((k_, k_), np.uint8))
        core = core * (1 - col_m)
        p = cam['params_rotvec_t_logf']
        Rm, t, fpx, (cx, cy) = cam_from(p, W, H)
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
        vis = inside & (zp <= dz + 0.0004 + 2.0 * zp / fpx)             # 0.4 mm + 2 photo px: thin ears stay one-sided
        co = F.grid_sample(torch.tensor(core, dtype=torch.float32, device=DEV)[None, None], gx, mode='nearest', align_corners=False)[0, 0, 0] > 0.5
        C = torch.tensor(-Rm.T @ t, dtype=torch.float32, device=DEV)
        cos = (Nf * F.normalize(C[None] - Pf, dim=1)).sum(1)
        if not orient_ok:
            cos = cos.abs()                                         # winding not trustworthy: the depth test decides the side
        ppmm = fpx / zp / 1000.0                                    # photo px per mm on the head
        ramp = ((cos - cmin) / (1 - cmin) * 4).clamp(0, 1)          # fades in over the first quarter above the limit
        c72 = math.cos(math.radians(72.0))                         # beyond the limit: a last resort only (2 %), better
        ramp = torch.where(cos >= cmin, ramp, 0.02 * ((cos - c72) / (cmin - c72)).clamp(0, 1))   # than push-pull fill
        s = (vis & co).float() * ramp * cos ** 4 * ppmm.clamp(max=20) / 20   # cos^4: grazing texels stretch, so they lose
        col = F.grid_sample(torch.tensor(img, device=DEV).permute(2, 0, 1)[None], gx, mode='bilinear', align_corners=False)[0, :, 0].T
        # her fur is white, cream, orange, grey and brown-black: a clearly green / blue / purple / red-pink texel is the
        # rainbow collar, a tag or the background, never fur
        mx, mn = col.max(1).values, col.min(1).values; sat = (mx - mn) / mx.clamp(min=1e-3)
        r_, g_, b_ = col.unbind(1)
        hue_bad = (g_ > r_ * 0.98) | (b_ > r_ * 0.95) | ((r_ - g_) > 2.2 * (g_ - b_).clamp(min=0.01))
        s = s * ~((sat > 0.28) & hue_bad)
        SL.append(s.half().cpu().numpy()); CL.append((col.clamp(0, 1) * 255).round().byte().cpu().numpy())
        names.append(vn)
        print(vn, 'texels seen', int((s > 0).sum()), flush=True)
    K = len(names); S, C = SL, CL
    anchor = [i for i, n_ in enumerate(names) if n_.startswith(a.anchor)]
    ia = anchor[0] if anchor else 0
    # exposure / colour harmonisation: per-view log gains from every pair's overlap, the anchor (white-balanced to p24) fixed
    rows, rhs, wts = [], [], []
    for i in range(K):
        for j in range(i + 1, K):
            ov = (S[i] > 0.35 * S[i].max()) & (S[j] > 0.35 * S[j].max())   # both see it well
            ci, cj = C[i][ov].astype(np.float32), C[j][ov].astype(np.float32)
            ok = (ci.max(1) < 245) & (cj.max(1) < 245) & (ci.min(1) > 12) & (cj.min(1) > 12)
            if ok.sum() < 2000:
                continue
            d = np.median(np.log(ci[ok]) - np.log(cj[ok]), 0)          # g_i - g_j should be -d
            r_ = np.zeros(K); r_[i], r_[j] = 1, -1
            rows.append(r_); rhs.append(-d); wts.append(math.sqrt(ok.sum()))
    r_ = np.zeros(K); r_[ia] = 1; rows.append(r_ * 100); rhs.append(np.zeros(3)); wts.append(1.0)
    Am = np.array(rows) * np.array(wts)[:, None]; bm = np.array(rhs) * np.array(wts)[:, None]
    g_log = np.linalg.lstsq(Am, bm, rcond=None)[0]                      # (K,3)
    # the overlaps compare fur seen from different sides (and, for the rear photos, in golden-hour light): trust them for
    # colour balance, but keep each photo's exposure change within +-25 % and its channel spread within +-10 %
    mean_ = np.clip(g_log.mean(1, keepdims=True), -math.log(1.25), math.log(1.25))
    g_log = mean_ + np.clip(g_log - g_log.mean(1, keepdims=True), -math.log(1.1), math.log(1.1))
    harmon = {n_: np.exp(g_log[k]).round(3).tolist() for k, n_ in enumerate(names)}
    Cf = [np.clip(C[k].astype(np.float32) / 255 * np.exp(g_log[k]), 0, 1) for k in range(K)]
    s_np = sel.cpu().numpy()
    def to_img(x):
        im = np.zeros(R * R, np.float32); im[s_np] = x; return im.reshape(R, R)
    # labels: per-view scores smoothed over the atlas (coherent regions, fewer seams), only where the view sees the texel
    blur = []
    for k in range(K):
        sk = S[k].astype(np.float32)
        b_ = to_img(sk); w_ = to_img((sk > 0).astype(np.float32))
        b_ = cv2.GaussianBlur(b_, (0, 0), a.label_blur) / np.maximum(cv2.GaussianBlur(w_, (0, 0), a.label_blur), 1e-3)
        bk = b_.reshape(-1)[s_np] * (sk > 0)
        if a.landmarks and k in anchor:
            bk = bk * (1 + (a.anchor_boost - 1) * near_face)            # eyes, nose and muzzle from the anchor portrait
            bk = np.where((near_face > 0.99) & (sk > 0), 1e3, bk)        # within 14 mm of the eyes and nose it always wins:
                                                                        # no eye is painted from a photo that sees it obliquely
        blur.append(bk.astype(np.float16))
    blur = np.stack(blur, 0)
    lab_sel = np.argmax(blur, 0); best = blur[lab_sel, np.arange(blur.shape[1])] > 0
    lab_sel[~best] = -1
    best_c = np.zeros((int(s_np.sum()), 3), np.float32)
    for k in range(K):
        m_ = lab_sel == k; best_c[m_] = Cf[k][m_]
    best_i = lab_sel; covered_np = best
    report_extra = dict(harmonise_gains_vs_anchor=harmon)
    tex = np.zeros((R * R, 3), np.float32)
    cov_np = np.zeros(R * R, bool); cov_np[s_np] = covered_np; cov = cov_np.reshape(R, R)
    tex[s_np] = best_c
    tex = tex.reshape(R, R, 3)
    base = None
    if a.base:
        base = cv2.cvtColor(cv2.imread(a.base), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        base = cv2.resize(base, (R, R), interpolation=cv2.INTER_AREA)
    report = dict(mesh=str(a.mesh), cams=str(a.cams), mode=a.mode, uv_tile=tile, ref_white_p24=wref.tolist(), gains=gains,
                  views=names, max_grazing_deg=a.max_grazing, label_blur_px=a.label_blur, **report_extra)
    chart_np = chart.cpu().numpy()
    if a.mode == 'neck':
        # throat / chest / sides white; nape (normal up or back) from the photos where covered
        n = Nf.cpu().numpy(); nape = np.clip((n[:, 2] * 0.8 + n[:, 1] * 0.6 - 0.15) / 0.3, 0, 1)
        nape_m = np.zeros(R * R, np.float32); nape_m[s_np] = nape; nape_m = nape_m.reshape(R, R)
        nape_m = cv2.GaussianBlur(nape_m, (0, 0), 12)
        if base is not None:
            Lb = base.mean(-1); detail = Lb - cv2.GaussianBlur(Lb, (0, 0), 6)
        else:
            detail = np.zeros((R, R), np.float32)
        white = np.clip(wref[None, None] * (1 + 0.9 * detail[..., None]), 0, 1)
        photo_w = (nape_m * cov)[..., None]
        fallback = base if base is not None else white
        nape_fill = np.where(cov[..., None], tex, fallback)
        tex = white * (1 - nape_m[..., None]) + nape_fill * nape_m[..., None]
        tex = np.where(photo_w > 0, tex, tex)
        report['nape_frac'] = float(nape_m[chart_np].mean())
        report['photo_frac_of_nape'] = float((nape_m * cov)[chart_np].sum() / max(nape_m[chart_np].sum(), 1))
        label = np.where(cov, 1, 0).astype(np.int64)
    else:
        lab_np = np.full(R * R, -1, np.int64); lab_np[s_np] = best_i; label = lab_np.reshape(R, R)
    # fill uncovered from neighbours (head) and blend
    if a.mode == 'head':
        filled = pj.push_pull(torch.tensor(tex, device=DEV), torch.tensor(cov, dtype=torch.float32, device=DEV)).cpu().numpy()
        tex = np.where(cov[..., None], tex, filled)
        reg = np.where(chart_np, np.where(label >= 0, label, 254), 255)
        po.FACE = ia
        seam = po.island_seam_pairs(P.cpu().numpy(), chart_np)
        tex, res_, nb = po.solve(tex, reg, chart_np, seam[:2], length=400.0, face_pull=0.02, iters=3000)
        report['poisson'] = dict(residual=res_, border_edges=nb, anchor=names[anchor[0]] if anchor else None)
    report['coverage'] = dict(texels=int(chart_np.sum()), photo_covered_frac=float(cov[chart_np].mean()),
                              filled_from_neighbours_frac=float(1 - cov[chart_np].mean()),
                              per_view_won={n_: int((label == i).sum()) for i, n_ in enumerate(names)} if a.mode == 'head' else None)
    full = np.where(chart_np[..., None], tex, base if base is not None else tex)
    pad = pj.push_pull(torch.tensor(full, device=DEV), torch.tensor(chart_np, dtype=torch.float32, device=DEV)).cpu().numpy()
    full = np.where(chart_np[..., None], full, pad if base is None else base)
    out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out), cv2.cvtColor((np.clip(full, 0, 1) * 255).round().astype(np.uint8), cv2.COLOR_RGB2BGR))
    rng = np.random.default_rng(3); pal = rng.integers(60, 255, (len(names), 3))
    sm = np.zeros((R, R, 3), np.uint8)
    if a.mode == 'head':
        for i in range(len(names)):
            sm[label == i] = pal[i]
        sm[chart_np & (label < 0)] = (255, 0, 255)
        report['source_legend'] = {n_: pal[i].tolist() for i, n_ in enumerate(names)} | {'filled from neighbours': [255, 0, 255]}
    else:
        sm[chart_np] = (240, 240, 240); sm[chart_np & (cv2.GaussianBlur(np.zeros((R, R), np.float32), (0, 0), 1) >= 0)] = (240, 240, 240)
    cv2.imwrite(str(out.with_name(out.stem + '_source.png')), cv2.cvtColor(sm, cv2.COLOR_RGB2BGR))
    Path(str(out.with_suffix('')) + '.json').write_text(json.dumps(report, indent=1))
    print(json.dumps(report['coverage']), flush=True)


if __name__ == '__main__':
    main()
