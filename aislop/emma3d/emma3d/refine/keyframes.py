"""Round 3: view-dependent keyframe projection (a small light field of real sightings on the base splat's geometry).

  env/run base python -m emma3d.refine.keyframes --reg data/out/refine/best_walk [--base other.ply] --out data/out/refine/kf_walk

--reg   a run.py registration directory (poses, scale and the asset that defines the pose frame)
--base  any .ply in the same pose frame as that asset (default: the asset itself), e.g. a fluffier version of it

Keyframes are the frames the generator was conditioned on, then greedily added sightings that fill angular gaps. Per
keyframe k (rigid floor pose + silhouette warp from select.prepare_views): every Gaussian gets a colour c_k sampled at its
centre and a confidence v_k = (how much of it is visible through the splat's own transmittance at that camera) x
(inside her mask, away from its edge) x facing. Colours are white-balanced on her white fur.

Outputs, all in the base .ply's frame and layout:
  keyframes_sh.ply   view-dependent: f(d) = sum_k w_k(d) c_k / sum_k w_k(d), w_k = v_k exp(kappa (cos(d, d_k) - 1)),
                     base colour where no keyframe saw it, least-squares projected onto SH degree 3 (f_rest_*)
  keyframes_d0.ply   degree 0: each Gaussian takes the keyframes facing its outward normal (feathered), for viewers
                     and meshes without SH
plus gate.json/jpg (each keyframe rendered from its own camera vs the frame), held-out curve, sheets, turntables.
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import time
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import progressive as pg
from . import register as rg
from . import select as sl
from .frames import index_rows
from .fuse import Dino, generator_input_ids, split_holdout
from .splat import Splat, T_UP, load_ply, render, save_ply, trellis_cam
from .viz import grid, label, line_plot, u8

RES = sl.RES
DEV = 'cuda'


def load_model(reg, base_ply=None):
    """The base splat in the registration's pose frame (recentred with the REGISTRATION asset's offset, then scaled)."""
    a0 = rg.prepare_asset(load_ply(reg['asset']))
    raw = load_ply(base_ply or reg['asset'])
    s = reg['scale_tiles_per_unit']
    base = Splat(raw.means - a0.offset, raw.quats, raw.log_scales, raw.opacity, raw.sh0, None)
    return raw, a0.offset, rg.scaled(base, s)


def visibility(model, V, K, res=RES):
    """Fraction of each Gaussian's own 2D mass that reaches the camera through the splat's transmittance (0..1)."""
    from gsplat import rasterization
    ones = torch.ones(model.n, 1, device=DEV, requires_grad=True)
    out, alpha, meta = rasterization(model.means, model.quats, torch.exp(model.log_scales), torch.sigmoid(model.opacity),
                                     ones, V[None], K[None], res, res, eps2d=0.1, rasterize_mode='antialiased',
                                     near_plane=0.01, packed=False)
    out.sum().backward()
    contrib = ones.grad[:, 0]
    a, b, c = meta['conics'][0].unbind(-1)
    area = 2 * math.pi / torch.sqrt((a * c - b * b).clamp_min(1e-12))
    mass = meta['opacities'][0] * area
    vis = torch.where(mass > 1e-6, contrib / mass.clamp_min(1e-6), torch.zeros_like(contrib)).clamp(0, 1)
    return vis.detach()


def white_gains(views, neutral=True):
    """Per keyframe per-channel gain from her white fur (bright, low-chroma pixels inside the mask)."""
    whites = []
    for v in views:
        img, m = v.raw.float(), (v.mask > 0.5) & (v.valid > 0.99) & (v.edge > 4)
        px = img[m]
        if len(px) < 100:
            whites.append(None); continue
        lum = px.mean(1)
        chroma = (px.max(1).values - px.min(1).values) / px.max(1).values.clamp_min(1e-3)
        sel = (lum > torch.quantile(lum, 0.8)) & (chroma < torch.quantile(chroma, 0.5))
        whites.append(px[sel].mean(0) if sel.sum() > 50 else None)
    ok = [w for w in whites if w is not None]
    W = torch.stack(ok)
    target = W.mean().expand(3) if neutral else W.mean(0)  # neutral grey at the mean white level, or the common cast
    return [target / w if w is not None else torch.ones(3) for w in whites], target


def sphere_dirs(n):
    i = torch.arange(n, dtype=torch.float64) + 0.5
    phi = torch.acos(1 - 2 * i / n); th = math.pi * (1 + 5 ** 0.5) * i
    return torch.stack([torch.cos(th) * torch.sin(phi), torch.sin(th) * torch.sin(phi), torch.cos(phi)], 1).float()


def sh_basis(dirs):
    """(S,16) real SH basis exactly as gsplat (and the INRIA / PlayCanvas convention) evaluates it."""
    from gsplat import spherical_harmonics
    S = dirs.shape[0]
    cols = []
    for b in range(16):
        co = torch.zeros(S, 16, 3, device=dirs.device); co[:, b, 0] = 1
        cols.append(spherical_harmonics(3, dirs, co)[:, 0])
    return torch.stack(cols, 1)


def sh_projector(dirs, lam=1e-3):
    B = sh_basis(dirs)
    l = torch.tensor([0] + [1] * 3 + [2] * 5 + [3] * 7, dtype=torch.float32, device=dirs.device)
    Rg = torch.diag(lam * (l * (l + 1)) ** 2)
    return torch.linalg.solve(B.T @ B + Rg, B.T)  # (16,S)


class Keyframe:
    def __init__(self, view, model, normals, gain):
        self.view, self.id = view, view.id
        V, K = view.V.to(DEV), view.K.to(DEV)
        self.C = -V[:3, :3].T @ V[:3, 3]                         # camera centre, model frame
        u, z = sl.project(model.means, V, K)
        img = (view.raw.to(DEV).float() * gain.to(DEV)).clamp(0, 1)
        self.img = img
        self.c = sl.sample(img, u, RES).clamp(0, 1)
        m = sl.sample(view.mask.to(DEV)[..., None], u, RES, 'nearest')[:, 0] > 0.5
        val = sl.sample(view.valid.to(DEV)[..., None], u, RES, 'nearest')[:, 0] > 0.99
        e = sl.sample(view.edge.to(DEV)[..., None], u, RES, 'nearest')[:, 0]
        inside = (u[:, 0] >= 0) & (u[:, 0] < RES) & (u[:, 1] >= 0) & (u[:, 1] < RES)
        d = F.normalize(model.means - self.C, dim=1)             # viewing direction camera -> Gaussian
        self.d = d
        facing = (normals * d).sum(1).abs()
        vis = visibility(model, V, K)
        self.v = vis * (inside & m & val).float() * (e / 6).clamp(0, 1) * ((facing - 0.15) / 0.35).clamp(0, 1)


def orient_normals(normals, kfs, model):
    """Outward normals: point toward the camera that sees the Gaussian best; centroid rule where no keyframe sees it."""
    n = normals.clone()
    V = torch.stack([k.v for k in kfs], 1)
    best = V.argmax(1)
    seen = V.max(1).values > 0.05
    D = torch.stack([k.d for k in kfs], 1)[torch.arange(len(n), device=n.device), best]
    s_seen = -torch.sign((n * D).sum(1))
    s_cent = torch.sign((n * (model.means - model.means.mean(0))).sum(1))
    sgn = torch.where(seen, s_seen, s_cent)
    return n * torch.where(sgn == 0, torch.ones_like(sgn), sgn)[:, None]


def bake_sh(model, kfs, base_rgb, kappa=6.0, w0=0.02, n_dirs=192, lam=1e-3, chunk=16384, frame='model'):
    """Per-Gaussian f(d) on n_dirs directions, projected onto SH degree 3. frame='file': coefficients for the y-up .ply."""
    dirs = sphere_dirs(n_dirs).to(DEV)
    T = T_UP.to(DEV)
    P = sh_projector(dirs if frame == 'model' else dirs @ T.T)        # basis evaluated at the file-frame directions
    Vk = torch.stack([k.v for k in kfs], 1)                            # (N,K)
    Ck = torch.stack([k.c for k in kfs], 1)                            # (N,K,3)
    Dk = torch.stack([k.d for k in kfs], 1)                            # (N,K,3)
    out = torch.empty(model.n, 16, 3, device=DEV)
    for a in range(0, model.n, chunk):
        sl_ = slice(a, a + chunk)
        cos = torch.einsum('sx,nkx->nsk', dirs, Dk[sl_])               # (n,S,K)
        w = Vk[sl_][:, None] * torch.exp(kappa * (cos - 1))
        f = (torch.einsum('nsk,nkc->nsc', w, Ck[sl_]) + w0 * base_rgb[sl_][:, None]) / (w.sum(-1, keepdim=True) + w0)
        out[sl_] = torch.einsum('bs,nsc->nbc', P, f - 0.5)
    return out


def _basis_at(dirs):
    """(..., 3) unit directions -> (..., 16) SH basis (gsplat convention)."""
    from gsplat import spherical_harmonics
    flat = dirs.reshape(-1, 3)
    cols = []
    for b in range(16):
        co = torch.zeros(flat.shape[0], 16, 3, device=flat.device); co[:, b, 0] = 1
        cols.append(spherical_harmonics(3, flat, co)[:, 0])
    return torch.stack(cols, 1).reshape(*dirs.shape[:-1], 16)


def bake_sh_interp(model, kfs, base_rgb, lam=1e-4, w_virt=0.03, n_dirs=192, chunk=8192, frame='model', clamp=True):
    """SH degree 3 per Gaussian as weighted INTERPOLATION through its keyframe samples (direction_k, colour_k, weight
    v_k), plus low-weight virtual samples of the base colour only in directions no keyframe covers, and a small ridge
    on the higher orders. Unlike bake_sh (smooth target, low-passed over ~60 deg), the colour seen from keyframe k's
    direction is (nearly) keyframe k's own colour."""
    T = T_UP.to(DEV)
    to_f = (lambda d: d) if frame == 'model' else (lambda d: d @ T.T)
    vd = sphere_dirs(n_dirs).to(DEV)
    Bv = _basis_at(to_f(vd))                                             # (S,16)
    l = torch.tensor([0] + [1] * 3 + [2] * 5 + [3] * 7, dtype=torch.float32, device=DEV)
    L = torch.diag(lam * (1e-2 + (l * (l + 1)) ** 2))
    Vk = torch.stack([k.v for k in kfs], 1); Ck = torch.stack([k.c for k in kfs], 1); Dk = torch.stack([k.d for k in kfs], 1)
    out = torch.empty(model.n, 16, 3, device=DEV)
    for a in range(0, model.n, chunk):
        s_ = slice(a, a + chunk)
        v, c, d = Vk[s_], Ck[s_], Dk[s_]
        Bk = _basis_at(to_f(d))                                          # (n,K,16)
        seen = (v > 0.05).float()
        cover = (seen[:, None] * torch.exp(8 * (torch.einsum('sx,nkx->nsk', vd, d) - 1))).max(-1).values  # (n,S)
        wv = w_virt * (1 - cover)
        A = torch.einsum('nk,nkb,nkc->nbc', v, Bk, Bk) + torch.einsum('ns,sb,sc->nbc', wv, Bv, Bv) + L
        rhs = torch.einsum('nk,nkb,nkx->nbx', v, Bk, c - 0.5) + torch.einsum('ns,sb,nx->nbx', wv, Bv, base_rgb[s_] - 0.5)
        x = torch.linalg.solve(A, rhs)
        if clamp:  # shrink the view-dependent part where it overshoots [0, 1] anywhere on the sphere: bland, not speckle
            Bs = _basis_at(to_f(vd))                                     # (S,16)
            for _ in range(3):
                val = torch.einsum('sb,nbx->nsx', Bs, x) + 0.5
                dc = Bs[None, :, 0, None] * x[:, None, 0, :] + 0.5           # (n,S,3) DC part
                rest = val - dc
                over = torch.maximum(val - 1.0, -val).clamp_min(0)       # how far outside [0, 1]
                need = torch.where(rest.abs() > 1e-6, 1 - over / rest.abs().clamp_min(1e-6), torch.ones_like(rest))
                f = need.clamp(0, 1).amin((1, 2))                         # one factor per Gaussian
                x[:, 1:] = x[:, 1:] * f[:, None, None]
        out[s_] = x
    return out


def densify_raw(raw, offset, s, model, kfs, min_px=1.0):
    """Split Gaussians that some keyframe sees well (v > 0.2) and that are wider than min_px (std, px) in their best
    keyframe: two children at +-0.6 sigma along the major axis, all scales / 1.6. Returns a new raw splat (file frame
    before y-up, i.e. the frame load_ply gives) and the number split. Unseen and small Gaussians are untouched."""
    V = torch.stack([k.v for k in kfs], 1)
    best = V.argmax(1); vb = V.max(1).values
    sig = torch.exp(model.log_scales)
    px = torch.zeros(model.n, device=DEV)
    for j, k in enumerate(kfs):
        sel = best == j
        _, z = sl.project(model.means[sel], k.view.V.to(DEV), k.view.K.to(DEV))
        px[sel] = sig[sel].max(1).values * k.view.K[0, 0].to(DEV) / z.clamp_min(1e-3)
    big = (vb > 0.2) & (px > min_px)
    idx = torch.nonzero(big)[:, 0]
    rs = torch.exp(raw.log_scales)
    Rm = sl.quat_to_mat(raw.quats[idx])
    kk = rs[idx].argmax(1)
    step = 0.6 * rs[idx].max(1).values[:, None] * Rm[torch.arange(len(idx)), :, kk]
    keep = ~big
    rep = lambda t: torch.cat([t[idx], t[idx]])
    cat = lambda t, ch: torch.cat([t[keep], ch], 0)
    new = Splat(cat(raw.means, torch.cat([raw.means[idx] + step, raw.means[idx] - step])), cat(raw.quats, rep(raw.quats)),
                cat(raw.log_scales, rep(raw.log_scales) - math.log(1.6)), cat(raw.opacity, rep(raw.opacity)),
                cat(raw.sh0, rep(raw.sh0)), None)
    return new, int(len(idx))


def colour_stats(img, region):
    """Mean saturation, mean hue-weighted 'orange' fraction (hue 10-45 deg, sat > 0.2) inside region. img (H,W,3) 0..1."""
    x = img[region].clamp(0, 1).cpu().numpy()
    if len(x) == 0:
        return dict(sat=float('nan'), orange=float('nan'))
    hsv = cv2.cvtColor((x[None] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)[0].astype(float)
    h, s = hsv[:, 0] * 2, hsv[:, 1] / 255
    return dict(sat=float(s.mean()), orange=float(((h >= 10) & (h <= 45) & (s > 0.2)).mean()))


def bake_d0(kfs, normals, base_rgb, beta=8.0, w0=0.02):
    Vk = torch.stack([k.v for k in kfs], 1)
    Ck = torch.stack([k.c for k in kfs], 1)
    Dk = torch.stack([k.d for k in kfs], 1)
    facing = (normals[:, None] * -Dk).sum(-1)                         # cos(normal, direction to camera k)
    w = Vk * torch.exp(beta * (facing - 1))
    return ((w[..., None] * Ck).sum(1) + w0 * base_rgb) / (w.sum(1, keepdim=True) + w0)


def render_sh(model, coeffs, V, K, res=RES):
    from gsplat import rasterization
    out, alpha, _ = rasterization(model.means, model.quats, torch.exp(model.log_scales), torch.sigmoid(model.opacity),
                                  coeffs, V, K, res, res, sh_degree=3, eps2d=0.1, rasterize_mode='antialiased',
                                  near_plane=0.01, packed=True)
    return out, alpha[..., 0]


def score(model, colours, views, dino, gains=None):
    """Metrics of a colouring (N,3) rgb or (N,16,3) SH on views (each scored against its warped frame, per-frame gain
    fit as before). Returns per-frame dicts and 256 px crops for LPIPS."""
    recs, crops = [], []
    for i, v in enumerate(views):
        V, K = v.V[None].to(DEV), v.K[None].to(DEV)
        with torch.no_grad():
            out, al = render_sh(model, colours, V, K) if colours.dim() == 3 else sl._render(model, colours, V, K, RES)
        al = al[0]
        real = v.raw.to(DEV).float()
        if gains is not None:
            real = (real * gains[i].to(DEV)).clamp(0, 1)
        P = (v.mask.to(DEV) > 0.5) & (v.valid.to(DEV) > 0.99) & (al > 0.5) & (v.edge.to(DEV) > 3)
        pred = out[0] / al.clamp_min(0.5)[..., None]
        g = sl.gain_fit(pred[None], real[None], P[None].float())[0]
        r = (pred * g).clamp(0, 1)
        inner = P & (v.edge.to(DEV) > 6)
        rec = dict(id=v.id, sharpness=pg.grad_energy(r, inner) / max(pg.grad_energy(real, inner), 1e-8),
                   psnr=10 * math.log10(1 / max(float(((r - real) ** 2).mean(-1)[P].mean()), 1e-10)))
        Pm = P.float()[..., None]
        cover = F.avg_pool2d(pg.square_crop(Pm, P, 448, 0.0)[..., 0][None, None], 14)[0, 0].flatten() > 0.5
        fa, fb = dino.tokens(pg.square_crop(r, P, 448)), dino.tokens(pg.square_crop(real, P, 448))
        rec['dino'] = float((1 - (fa * fb).sum(-1))[cover].mean())
        recs.append(rec)
        crops.append(dict(model=u8(pg.square_crop(r, P, 256).cpu().numpy()), real=u8(pg.square_crop(real, P, 256).cpu().numpy()),
                          mask=(pg.square_crop(Pm, P, 256, 0.0)[..., 0] > 0.5).cpu().numpy(),
                          full=u8(torch.where((al > 0.5)[..., None], r, real * 0.3).cpu().numpy())))
    return recs, crops


def cam_dir(view, centre):
    V = view.V.to(DEV)
    C = -V[:3, :3].T @ V[:3, 3]
    return F.normalize(C - centre, dim=0)


def greedy_order(cands, chosen_dirs, centre, quality):
    """Next sighting = the one whose camera direction (seen from her centre) is farthest from every keyframe so far."""
    order, dirs = [], list(chosen_dirs)
    pool = list(range(len(cands)))
    while pool:
        D = torch.stack(dirs) if dirs else None
        best, bi = -1, None
        for i in pool:
            d = cam_dir(cands[i], centre)
            gap = float(torch.acos((D @ d).clamp(-1, 1)).min()) if D is not None else math.pi
            s = gap * (0.5 + 0.5 * quality[i])
            if s > best:
                best, bi = s, i
        order.append(bi); dirs.append(cam_dir(cands[bi], centre)); pool.remove(bi)
    return order


def turntables(out, raw, offset, base_rgb_raw, sh_model, d0, name='turntable', res=448):
    """Rows: base | SH | degree-0 at 0, 30 and 60 degrees elevation; mp4 at 30 degrees."""
    import imageio
    sp = Splat(raw.means, raw.quats, raw.log_scales, raw.opacity, raw.sh0, None)
    def frame(yaw, pitch):
        V, K = trellis_cam(yaw, pitch=pitch, res=res)
        V, K = V.float(), K.float()
        from gsplat import rasterization
        tiles = []
        for cols, deg, lab in ((base_rgb_raw, None, 'base'), (sh_model, 3, 'keyframes SH3 (view-dependent)'), (d0, None, 'keyframes degree 0')):
            o, _, _ = rasterization(sp.means, sp.quats, torch.exp(sp.log_scales), torch.sigmoid(sp.opacity), cols,
                                    V[None], K[None], res, res, sh_degree=deg, eps2d=0.1, rasterize_mode='antialiased')
            tiles.append(label(o[0].clamp(0, 1).cpu().numpy(), f'{lab}  el {math.degrees(pitch):.0f}'))
        return np.concatenate(tiles, 1)
    with torch.no_grad():
        for el in (0, 30, 60):
            rows = [frame(y, math.radians(el)) for y in np.linspace(0, 2 * np.pi, 6, endpoint=False)]
            cv2.imwrite(str(out / f'{name}_el{el}.jpg'), cv2.cvtColor(np.concatenate(rows, 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
        imageio.mimsave(out / f'{name}_el30.mp4', [frame(y, math.radians(30)) for y in np.linspace(0, 2 * np.pi, 240, endpoint=False)], fps=24, quality=8)


def report(out, log=print):
    out = Path(out)
    meta = json.loads((out / 'keyframes.json').read_text())
    lp = json.loads((out / 'lpips.json').read_text()) if (out / 'lpips.json').exists() else {}
    for c in meta['curve']:
        v = lp.get(str(c['keyframes']))
        c['lpips'] = float(np.mean(v)) if v else None
    d0 = meta['d0']['per_frame']
    meta['d0'].update(dino=float(np.mean([r['dino'] for r in d0])), sharpness=float(np.mean([r['sharpness'] for r in d0])),
                      lpips=float(np.mean(lp['d0'])) if 'd0' in lp else None)
    base = meta['curve'][0]
    best = next(c for c in meta['curve'] if c['keyframes'] == meta['best_n'])
    nb = lambda c, key, lower=True: sum((b[key] < g[key]) == lower for g, b in zip(base['per_frame'], c['per_frame']))
    meta['verdict'] = dict(base=dict(lpips=base['lpips'], dino=base['dino'], sharp=base['sharpness']),
                           sh=dict(n=meta['best_n'], lpips=best['lpips'], dino=best['dino'], sharp=best['sharpness'],
                                   frames_dino_better=nb(best, 'dino'), frames_sharper=nb(best, 'sharpness', False)),
                           d0=dict(lpips=meta['d0']['lpips'], dino=meta['d0']['dino'], sharp=meta['d0']['sharpness']),
                           n_heldout=len(base['per_frame']))
    (out / 'keyframes.json').write_text(json.dumps(meta, indent=1))
    xl = [c['keyframes'] for c in meta['curve']]
    plots = []
    if base['lpips'] is not None:
        plots.append(line_plot({'LPIPS': ([c['lpips'] for c in meta['curve']], (31, 119, 180))}, xl, 'held-out LPIPS (lower is better)'))
    plots += [line_plot({'DINOv2': ([c['dino'] for c in meta['curve']], (214, 39, 40))}, xl, 'held-out DINOv2 patch distance (lower is better)'),
              line_plot({'render / real': ([c['sharpness'] for c in meta['curve']], (44, 160, 44))}, xl, 'held-out sharpness (1 = photo)')]
    cv2.imwrite(str(out / 'progress_keyframes.png'), cv2.cvtColor(np.concatenate(plots, 1), cv2.COLOR_RGB2BGR))
    full = np.load(out / 'heldout_full.npz')
    tiles = []
    for i, (g, b, z) in enumerate(zip(base['per_frame'], best['per_frame'], d0)):
        t = lambda r, n: f"{n}\nDINO {r['dino']:.3f} sharp {r['sharpness']:.2f}"
        tiles += [label(full['real'][i], 'real, held out\n' + g['id'][3:15]), label(full['k0'][i], t(g, 'base')),
                  label(full[f"k{meta['best_n']}"][i], t(b, f"keyframes SH ({meta['best_n']})")), label(full['kd0'][i], t(z, 'keyframes degree 0'))]
    sheet = grid([cv2.resize(u8(x), (288, 288), interpolation=cv2.INTER_AREA) for x in tiles], 8)
    cv2.imwrite(str(out / 'heldout_keyframes_sheet.jpg'), cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
    gate = meta['gate']
    log('verdict', json.dumps(meta['verdict']))
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--reg', required=True)
    ap.add_argument('--base', default=None)
    ap.add_argument('--out', required=True)
    ap.add_argument('--kappa', type=float, default=6.0)
    ap.add_argument('--warm', action='store_true', help='keep the common lamp cast instead of neutral white')
    ap.add_argument('--steps', type=int, nargs='+', default=[4, 8, 16])
    ap.add_argument('--w-virt', type=float, default=0.02, help='weight of each virtual base-colour sample (uncovered directions)')
    ap.add_argument('--smooth-sh', action='store_true', help='round-3 smooth target projection instead of interpolation')
    ap.add_argument('--densify-px', type=float, default=0.0, help='split seen Gaussians wider than this (std, px) first')
    ap.add_argument('--report', action='store_true', help='after lpips_eval: curve, verdict, held-out sheet')
    a = ap.parse_args()
    if a.report:
        report(a.out); return
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    logf = open(out / 'log.txt', 'a')
    def log(*x):
        s = ' '.join(str(y) for y in x); print(s, flush=True); logf.write(s + '\n'); logf.flush()
    t0 = time.time()
    reg = json.loads((Path(a.reg) / 'registrations.json').read_text())
    raw, offset, model = load_model(reg, a.base)
    log(f'== {time.strftime("%F %T")} keyframes: base {a.base or reg["asset"]} ({model.n} Gaussians), reg {a.reg}')
    byid = {r['id']: r for r in index_rows()}
    gin = generator_input_ids(reg['asset'])
    acc = [f for f in reg['frames'] if not f['reject']]
    hold = split_holdout(acc, exclude_clips={byid[i]['clip_id'] for i in gin if i in byid})
    test = [f for f in acc if f['clip_id'] in hold]
    raw_by = {f['id']: f for f in reg['frames']}
    inputs = [raw_by[i] for i in sorted(gin) if i in raw_by]           # conditioning frames, accepted or not
    cands = [f for f in acc if f['clip_id'] not in hold and f['id'] not in gin]
    normals, knn = sl.knn_normals(model.means)
    base_rgb = model.rgb.detach()
    bake = (lambda *x, **y: bake_sh(*x, kappa=a.kappa, **y)) if a.smooth_sh else (lambda *x, **y: bake_sh_interp(*x, w_virt=a.w_virt, **y))
    kv = sl.prepare_views(model, inputs, byid)
    if a.densify_px > 0:
        g0, _ = white_gains(kv, neutral=not a.warm)
        kfs0 = [Keyframe(v, model, normals, g) for v, g in zip(kv, g0)]
        raw, nsplit = densify_raw(raw, offset, reg['scale_tiles_per_unit'], model, kfs0, a.densify_px)
        model = rg.scaled(Splat(raw.means - offset, raw.quats, raw.log_scales, raw.opacity, raw.sh0, None), reg['scale_tiles_per_unit'])
        normals, knn = sl.knn_normals(model.means)
        base_rgb = model.rgb.detach()
        del kfs0
        torch.cuda.empty_cache()
        log(f'densified: split {nsplit} Gaussians -> {model.n}')
        save_ply(raw, out / 'base_densified.ply')
        kv = sl.prepare_views(model, inputs, byid)
    hv = sl.prepare_views(model, test, byid)
    cv_ = sl.prepare_views(model, cands, byid)
    cv_ = [v for v in cv_ if v.warp['warp_mean'] <= 0.035 and v.warp['warp_max'] <= 0.12]
    gains, target = white_gains(kv + cv_, neutral=not a.warm)
    gk, gc = gains[:len(kv)], gains[len(kv):]
    log(f'{len(kv)} conditioning keyframes, {len(cv_)} candidates, {len(hv)} held-out; white target {target.numpy().round(3)} '
        f'({time.time() - t0:.0f} s)')
    dino = Dino()
    # the base, harmonised to the same white: one global gain from base renders vs the balanced keyframes
    with torch.no_grad():
        gb = []
        for v, g in zip(kv, gk):
            o, al = sl._render(model, base_rgb, v.V[None].to(DEV), v.K[None].to(DEV), RES)
            P = (v.mask.to(DEV) > 0.5) & (al[0] > 0.5) & (v.valid.to(DEV) > 0.99)
            gb.append(sl.gain_fit((o[0] / al[0].clamp_min(0.5)[..., None])[None], (v.raw.to(DEV).float() * g.to(DEV))[None], P[None].float())[0])
        g_base = torch.stack(gb).median(0).values
    base_bal = (base_rgb * g_base).clamp(0, 1)
    log(f'base gain to the keyframe white balance: {g_base.cpu().numpy().round(3)}')
    # gate: each conditioning keyframe alone, seen from its own camera
    kfs = [Keyframe(v, model, normals, g) for v, g in zip(kv, gk)]
    gate = []
    for k, g in zip(kfs, gk):
        single = bake(model, [k], base_bal)
        rs, _ = score(model, single, [k.view], dino, [g])
        rb, _ = score(model, base_rgb, [k.view], dino, [g])
        gate.append(dict(id=k.id, own_dino=rs[0]['dino'], base_dino=rb[0]['dino'], own_sharp=rs[0]['sharpness'],
                         base_sharp=rb[0]['sharpness'], own_psnr=rs[0]['psnr'], base_psnr=rb[0]['psnr'],
                         visible_frac=float((k.v > 0.2).float().mean()), iou_rigid=raw_by[k.id]['hard_iou'],
                         warp_mean=k.view.warp['warp_mean']))
        log(f"  gate {k.id[3:20]}: own-view DINO {rs[0]['dino']:.3f} (base {rb[0]['dino']:.3f}), sharpness {rs[0]['sharpness']:.2f} "
            f"(base {rb[0]['sharpness']:.2f}), PSNR {rs[0]['psnr']:.1f} (base {rb[0]['psnr']:.1f})")
    (out / 'gate.json').write_text(json.dumps(gate, indent=1))
    # progressive: conditioning keyframes, then greedy gap-fillers
    centre = model.means.mean(0)
    qual = [min(1.0, (v.rec['hard_iou'] - 0.8) / 0.12) for v in cv_]
    order = greedy_order(cv_, [cam_dir(v, centre) for v in kv], centre, qual)
    cand_kf = {}
    curve, all_crops = [], {}
    steps = [0, len(kfs)] + [len(kfs) + s for s in a.steps if s <= len(cv_)]
    for n in steps:
        if n == 0:
            col = base_rgb
        else:
            extra = order[:n - len(kfs)]
            for i in extra:
                if i not in cand_kf:
                    cand_kf[i] = Keyframe(cv_[i], model, normals, gc[i])
            ks = kfs + [cand_kf[i] for i in extra]
            col = bake(model, ks, base_bal)
        recs, crops = score(model, col, hv, dino)
        all_crops[n] = crops
        m = lambda key: float(np.mean([r[key] for r in recs]))
        curve.append(dict(keyframes=n, dino=m('dino'), sharpness=m('sharpness'), psnr=m('psnr'), per_frame=recs))
        log(f'  {n:3d} keyframes: held-out DINO {m("dino"):.4f}  sharpness {m("sharpness"):.3f}  (PSNR {m("psnr"):.2f})  ({time.time() - t0:.0f} s)')
    # final bakes with the conditioning keyframes (+ the best step by DINO, decided in the report)
    best_n = min(curve[1:], key=lambda c: c['dino'])['keyframes']
    ks = kfs + [cand_kf[i] for i in order[:best_n - len(kfs)]]
    nrm = orient_normals(normals, ks, model)
    sh_model = bake(model, ks, base_bal)
    sh_file = bake(model, ks, base_bal, frame='file')
    # combined model seen from each conditioning keyframe's own camera (vs the single-keyframe gate), plus colour stats
    comb = bake(model, kfs, base_bal)
    for k, g, gt in zip(kfs, gk, gate):
        rc, cc = score(model, comb, [k.view], dino, [g])
        gt.update(comb_dino=rc[0]['dino'], comb_sharp=rc[0]['sharpness'], comb_psnr=rc[0]['psnr'])
        reg_ = (k.view.mask > 0.5) & (k.view.valid > 0.99) & (k.view.edge > 4)
        with torch.no_grad():
            o, al = render_sh(model, comb, k.view.V[None].to(DEV), k.view.K[None].to(DEV))
        rr = reg_.to(DEV) & (al[0] > 0.5)
        gt.update(raw_colour=colour_stats(k.view.raw.to(DEV).float(), rr), balanced_colour=colour_stats(k.img, rr),
                  render_colour=colour_stats(o[0] / al[0].clamp_min(0.5)[..., None], rr))
        log(f"  combined own-view {k.id[3:20]}: DINO {rc[0]['dino']:.3f} (single {gt['own_dino']:.3f}, base {gt['base_dino']:.3f}) "
            f"sharp {rc[0]['sharpness']:.2f} PSNR {rc[0]['psnr']:.1f} | orange raw {gt['raw_colour']['orange']:.3f} "
            f"balanced {gt['balanced_colour']['orange']:.3f} render {gt['render_colour']['orange']:.3f}")
    (out / 'gate.json').write_text(json.dumps(gate, indent=1))
    d0 = bake_d0(ks, nrm, base_bal)
    rd0, cd0 = score(model, d0, hv, dino)
    log(f'  degree-0 companion ({best_n} keyframes): held-out DINO {np.mean([r["dino"] for r in rd0]):.4f} sharpness {np.mean([r["sharpness"] for r in rd0]):.3f}')
    all_crops['d0'] = cd0
    save_ply(Splat(raw.means, raw.quats, raw.log_scales, raw.opacity, sh_file[:, 0], sh_file[:, 1:].contiguous()), out / 'keyframes_sh.ply')
    save_ply(Splat(raw.means, raw.quats, raw.log_scales, raw.opacity, (d0 - 0.5) / 0.28209479177387814, None), out / 'keyframes_d0.ply')
    shutil.copy2(a.base or reg['asset'], out / 'base.ply')
    np.savez_compressed(out / 'heldout_crops.npz', real=np.stack([c['real'] for c in all_crops[0]]), mask=np.stack([c['mask'] for c in all_crops[0]]),
                        **{f'm_{k}': np.stack([c['model'] for c in cs]) for k, cs in all_crops.items()})
    np.savez_compressed(out / 'heldout_full.npz', real=np.stack([u8(v.raw.float().numpy()) for v in hv]),
                        **{f'k{k}': np.stack([c['full'] for c in cs]) for k, cs in all_crops.items()})
    meta = dict(base=str(a.base or reg['asset']), reg=a.reg, kappa=a.kappa, neutral=not a.warm, white_target=target.tolist(),
                base_gain=g_base.tolist(), keyframes=[k.id for k in ks], conditioning=[k.id for k in kfs], best_n=best_n,
                heldout=[v.id for v in hv], curve=curve, d0=dict(per_frame=rd0), gate=gate, seconds=round(time.time() - t0))
    (out / 'keyframes.json').write_text(json.dumps(meta, indent=1))
    turntables(out, raw, offset, base_rgb, sh_model, d0)
    log(f'done ({time.time() - t0:.0f} s)')


if __name__ == '__main__':
    main()
