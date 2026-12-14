"""Select, don't average: per-Gaussian colour from the single best sighting, aligned and harmonised first.

Lesson of round 1 (research/refine-results.md): least-squares fusion of ~100 sightings that are each a few cm off
(fluff, head, tail, legs) converges to a beige average. Texture mapping's answer is view selection plus seam levelling:

  1. align    each sighting's crop is warped (align.py, silhouette-driven, smooth) so her outline sits on the model's
  2. harmonise  per-sighting per-channel gain to the generator's lighting (fitted against the generated render), so
              sightings agree with each other and with the generated parts they border
  3. score    per Gaussian and sighting: visible (depth test) x inside her warped mask x frontal |n.v| x pixel footprint
              x distance from the mask edge x frame quality (registration IoU, sharpness)
  4. label    scores smoothed over the Gaussian kNN graph, then the best sighting per Gaussian (regions, few seams)
  5. fit      each Gaussian's colour is fitted to ITS sighting only (render-and-compare, gradients masked by label),
              initialised by sampling that sighting at the Gaussian's centre
  6. level    a smooth per-Gaussian colour offset that removes steps across label seams (mvs-texturing style)

Progressive: the state keeps per Gaussian the label (its sighting, -1 = generated) and the best smoothed score so far;
a new sighting takes over a Gaussian only where it scores better by a margin.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import align
from . import register as rg
from .frames import load_crop
from .splat import Splat

RES = 640


def _render(sp: Splat, colors, V, K, res, mode='RGB'):
    from gsplat import rasterization
    out, alpha, _ = rasterization(sp.means, sp.quats, torch.exp(sp.log_scales), torch.sigmoid(sp.opacity), colors,
                                  V, K, res, res, eps2d=0.1, rasterize_mode='antialiased', near_plane=0.01,
                                  packed=True, render_mode=mode)
    return out, alpha[..., 0]


def gain_fit(src, dst, w, lam=0.05):
    """Per-image per-channel gain g with dst ~ g * src over weights w. src,dst (B,H,W,3), w (B,H,W) -> (B,3)."""
    ww = w[..., None]
    n = ww.sum((1, 2)).clamp_min(1)
    return ((ww * src * dst).sum((1, 2)) / n + lam) / ((ww * src * src).sum((1, 2)) / n + lam)


@dataclass
class View:
    id: str
    rec: dict
    V: torch.Tensor      # (4,4) model -> crop
    K: torch.Tensor      # (3,3) at RES, gsplat pixel convention
    img: torch.Tensor    # (H,W,3) warped real, divided by its gain (generator lighting); fp16, CPU
    raw: torch.Tensor    # (H,W,3) warped real as captured; fp16, CPU
    mask: torch.Tensor   # (H,W) warped real mask
    valid: torch.Tensor  # (H,W) warped valid
    edge: torch.Tensor   # (H,W) px distance to the warped mask boundary (inside), 0 outside
    gain: torch.Tensor   # (3,)
    q: float
    warp: dict = field(default_factory=dict)


def prepare_views(model: Splat, recs, byid, res=RES, dev='cuda', sharp_ref=None, flow=False):
    """Rigid pose (recs[i]['pose']) -> warp -> harmonise. Returns a list of View (images kept on the CPU)."""
    views = []
    chunk = rg.chunk_for(model.n, 4)
    sharp_ref = sharp_ref or float(np.median([r.get('sharpness') or 1.0 for r in recs]))
    for a in range(0, len(recs), chunk):
        rr = recs[a:a + chunk]
        crops = [load_crop(byid[f['id']]) for f in rr]
        V = torch.stack([torch.tensor(c['Vw'], dtype=torch.float32, device=dev) for c in crops]) @ rg.pose_mats(
            torch.tensor([f['pose'] for f in rr], dtype=torch.float32, device=dev))
        K = rg.k_at(torch.stack([torch.tensor(c['K'], dtype=torch.float32, device=dev) for c in crops]), res, 640)
        with torch.no_grad():
            rgb, al = _render(model, model.rgb, V, K, res)
        t = lambda key, s=1.0: torch.stack([torch.tensor(np.asarray(c[key], np.float32) * s, device=dev) for c in crops])
        img, mask, valid = t('img', 1 / 255), t('mask', 1 / 255), t('valid')
        if img.shape[1] != res:
            img = F.interpolate(img.permute(0, 3, 1, 2), (res, res), mode='area').permute(0, 2, 3, 1)
            mask = F.interpolate(mask[:, None], (res, res), mode='area')[:, 0]
            valid = F.interpolate(valid[:, None], (res, res), mode='area')[:, 0]
        D, st = align.silhouette_warp(mask, valid, al)
        with torch.no_grad():
            imw = align.apply(img.permute(0, 3, 1, 2), D).permute(0, 2, 3, 1)
            mw = align.apply(mask[:, None], D)[:, 0]
            vw = align.apply(valid[:, None], D)[:, 0]
            P = (mw > 0.5) & (vw > 0.99) & (al > 0.5)
            pred = rgb / al.clamp_min(0.5)[..., None]
            g = gain_fit(pred, imw, P.float()).clamp(0.3, 3.0)
        fstats = [(0.0, 0.0)] * len(rr)
        if flow:  # texture-driven refinement of the warp, toward the model render (gain-corrected)
            for k in range(len(rr)):
                imw[k], fm, fx = align.flow_refine((pred[k] * g[k]).clamp(0, 1), imw[k], P[k])
                fstats[k] = (fm, fx)
        for k, f in enumerate(rr):
            hard = (mw[k] > 0.5).cpu().numpy().astype(np.uint8)
            edge = cv2.distanceTransform(hard, cv2.DIST_L2, 5)
            iou_q = float(np.clip((f['hard_iou'] - 0.8) / 0.15, 0.2, 1.0))
            sh = f.get('sharpness') or sharp_ref
            sh_q = float(np.clip(sh / sharp_ref, 0.3, 1.0))
            views.append(View(f['id'], f, V[k], K[k], (imw[k] / g[k]).half().cpu(), imw[k].half().cpu(), mw[k].half().cpu(),
                              vw[k].half().cpu(), torch.tensor(edge), g[k].cpu(), iou_q * sh_q,
                              dict(warp_max=float(st['warp_max'][k]), warp_mean=float(st['warp_mean'][k]),
                                   flow_mean=fstats[k][0], flow_max=fstats[k][1],
                                   iou_before=float(st['iou_before'][k]), iou_after=float(st['iou_after'][k]))))
    return views


def knn_normals(means, k=12):
    """kNN graph over Gaussian centres and a PCA normal per Gaussian (sign irrelevant: scores use |n.v|)."""
    from scipy.spatial import cKDTree
    x = means.detach().cpu().numpy()
    _, idx = cKDTree(x).query(x, k + 1)
    idx = torch.tensor(idx, device=means.device)
    nb = means[idx]
    c = nb - nb.mean(1, keepdim=True)
    cov = (c.transpose(1, 2) @ c).double().cpu().numpy()
    _, vec = np.linalg.eigh(cov)  # (cuSOLVER's batched eigh refuses batches this large)
    return torch.tensor(vec[:, :, 0], dtype=torch.float32, device=means.device), idx[:, 1:]


def project(means, V, K):
    Xc = means @ V[:3, :3].T + V[:3, 3]
    z = Xc[:, 2]
    u = (Xc[:, :2] / z.clamp_min(1e-6)[:, None]) * torch.stack([K[0, 0], K[1, 1]]) + torch.stack([K[0, 2], K[1, 2]])
    return u, z


def sample(img, u, res, mode='bilinear'):
    """img (H,W,C) -> values at pixel positions u (N,2) (gsplat convention)."""
    g = (u / res * 2 - 1)[None, None]
    return F.grid_sample(img.permute(2, 0, 1)[None].float(), g, mode=mode, align_corners=False)[0, :, 0].T


def view_scores(model: Splat, normals, views, res=RES, dev='cuda', edge_px=10.0, min_frontal=0.35, with_inmask=False):
    """(N, M) quality of every sighting for every Gaussian (0 = not usable). with_inmask: also (N, M) bool, the
    Gaussian projects inside her (warped) mask on valid pixels, depth not tested (fur below the visible shell)."""
    Q = torch.zeros(model.n, len(views), device=dev, dtype=torch.float16)
    IN = torch.zeros(model.n, len(views), device=dev, dtype=torch.bool)
    for j, v in enumerate(views):
        V, K = v.V.to(dev), v.K.to(dev)
        with torch.no_grad():
            dep, al = _render(model, model.rgb, V[None], K[None], res, mode='ED')
        u, z = project(model.means, V, K)
        dz = sample(dep[0], u, res, 'nearest')[:, 0]
        a = sample(al[0][..., None], u, res, 'nearest')[:, 0]
        inside = (u[:, 0] >= 0) & (u[:, 0] < res) & (u[:, 1] >= 0) & (u[:, 1] < res)
        vis = inside & (a > 0.5) & (z <= dz * 1.015 + 0.004)
        m = sample(v.mask.to(dev)[..., None], u, res, 'nearest')[:, 0]
        val = sample(v.valid.to(dev)[..., None], u, res, 'nearest')[:, 0]
        e = sample(v.edge.to(dev)[..., None], u, res, 'nearest')[:, 0]
        cam = -V[:3, :3].T @ V[:3, 3]
        d = F.normalize(cam[None] - model.means, dim=1)
        frontal = (normals * d).sum(1).abs()
        fp = K[0, 0] / z.clamp_min(1e-3)
        # projected-area quality (texture-mapping style): cos(theta) * footprint^2, grazing views (< ~70 deg) excluded
        s = vis.float() * (m > 0.5).float() * (val > 0.99).float() * (frontal > min_frontal).float() * frontal * fp ** 2 \
            * (e / edge_px).clamp(0, 1) * v.q
        Q[:, j] = (s / 1e4).half()
        IN[:, j] = inside & (m > 0.5) & (val > 0.99) & (e > 2)
    return (Q, IN) if with_inmask else Q


def smooth_scores(Q, knn, iters=4, cols=16):
    """Average scores over kNN neighbours (regions instead of salt-and-pepper labels); unusable stays unusable."""
    out = torch.empty_like(Q)
    for a in range(0, Q.shape[1], cols):
        q = Q[:, a:a + cols].float()
        s = q
        for _ in range(iters):
            s = 0.5 * s + 0.5 * s[knn].mean(1)
        out[:, a:a + cols] = (s * (q > 0)).half()
    return out


def surface_patches(means, normals, n_patches=240, iters=12, normal_w=0.15, seed=0):
    """k-means over (position, normal) -> patch id per Gaussian. One sighting is chosen per patch, so seams only run
    along patch borders (texture-mapping charts, not per-Gaussian salt and pepper)."""
    g = torch.Generator(device='cpu').manual_seed(seed)
    ext = (means.max(0).values - means.min(0).values).max()
    x = torch.cat([means / ext, normal_w * normals * torch.sign(normals[:, 2:3] + 1e-6)], 1)
    C = x[torch.randperm(len(x), generator=g)[:n_patches].to(x.device)]
    for _ in range(iters):
        lab = torch.cat([torch.cdist(x[i:i + 65536], C).argmin(1) for i in range(0, len(x), 65536)])
        C = torch.zeros_like(C).index_add_(0, lab, x) / torch.bincount(lab, minlength=len(C)).clamp_min(1)[:, None].float()
    return lab


@dataclass
class SelState:
    c_base: torch.Tensor   # (N,3) fitted colour (generated where label == -1)
    offset: torch.Tensor   # (N,3) seam-levelling offset
    label: torch.Tensor    # (N,) index into views, -1 = generated
    best: torch.Tensor     # (N,) smoothed score of the current label
    gen_rgb: torch.Tensor
    views: list
    pbest: torch.Tensor = None   # (P,) summed score of each patch's current sighting

    @property
    def rgb(self):
        return (self.c_base + self.offset).clamp(0, 1)

    @property
    def n(self):
        return len(self.views)


def init_state(model: Splat, n_patches=240):
    N, dev = model.n, model.means.device
    g = model.rgb.detach().clone()
    return SelState(g.clone(), torch.zeros_like(g), torch.full((N,), -1, dtype=torch.long, device=dev),
                    torch.zeros(N, device=dev), g, [], torch.zeros(n_patches, device=dev))


def fit_colours(model, c, label, views, todo, res=RES, iters=60, lr=0.02, dev='cuda', prior=1.0):
    """Fit colours of Gaussians in 'todo' (bool N) to their own sighting only, pulled toward their sampled colour
    (prior, per Gaussian, in units of the mean per-pixel loss) so half-hidden Gaussians cannot run to extremes."""
    c_init = c.clone()
    c = c.clone().requires_grad_(True)
    owners = sorted({int(x) for x in label[todo].unique().tolist() if x >= 0})
    opt = torch.optim.Adam([c], lr=lr)
    for it in range(iters):
        opt.zero_grad()
        G = torch.zeros_like(c)
        for j in owners:
            v = views[j]
            rgb, al = _render(model, c, v.V[None].to(dev), v.K[None].to(dev), res)
            img = v.img.to(dev).float()
            P = (v.mask.to(dev) > 0.5) & (v.valid.to(dev) > 0.99) & (al[0] > 0.5) & (v.edge.to(dev) > 2)
            pred = rgb[0] / al[0].clamp_min(0.5)[..., None]
            loss = (torch.sqrt(((pred - img) ** 2).sum(-1) + 1e-4) * P).sum() / P.sum().clamp_min(1)
            g, = torch.autograd.grad(loss, c)
            G += g * ((label == j) & todo)[:, None]
        c.grad = G + prior * 2 * (c.detach() - c_init) * todo[:, None] / max(len(owners), 1) / 1e4
        opt.step()
        with torch.no_grad():
            c.clamp_(0, 1)
    return c.detach()


def seam_level_regions(c, region, knn, mu=0.05, iters=400, lr=0.02):
    """One constant colour offset per region (a region = Gaussians of one patch taken from one sighting; region -1 =
    generated, held fixed as the anchor), fitted so colours agree across region borders. Constant per region, so it
    cannot blur texture inside a region (a per-Gaussian smooth field did: sharpness fell by half)."""
    ids, inv = torch.unique(region, return_inverse=True)
    N, k = knn.shape
    i = torch.arange(N, device=c.device)[:, None].expand(-1, k)
    seam = region[i] != region[knn]
    a, b = inv[i][seam], inv[knn][seam]
    ca, cb = c[i][seam], c[knn][seam]
    o = torch.zeros(len(ids), 3, device=c.device, requires_grad=True)
    fixed = (ids < 0).float()[:, None]
    opt = torch.optim.Adam([o], lr=lr)
    for _ in range(iters):
        opt.zero_grad()
        oo = o * (1 - fixed)
        loss = (((ca + oo[a]) - (cb + oo[b])) ** 2).sum(-1).mean() + mu * (oo ** 2).sum(-1).mean()
        loss.backward()
        opt.step()
    return (o.detach() * (1 - fixed))[inv]


def seam_level(c, label, knn, lam_same=10.0, mu=0.02, iters=300, lr=0.01):
    """Per-Gaussian smooth offset that removes colour steps across label seams (incl. measured / generated).
    Kept for the record: it blurred texture wherever labels interleave; add_sightings uses seam_level_regions."""
    N, k = knn.shape
    i = torch.arange(N, device=c.device)[:, None].expand(-1, k)
    diff = label[i] != label[knn]
    g = torch.zeros_like(c, requires_grad=True)
    opt = torch.optim.Adam([g], lr=lr)
    for _ in range(iters):
        opt.zero_grad()
        a, b = (c + g)[i], (c + g)[knn]
        seam = (((a - b) ** 2).sum(-1) * diff).sum()
        same = (((g[i] - g[knn]) ** 2).sum(-1) * ~diff).sum()
        loss = (seam + lam_same * same) / max(int(diff.sum()), 1) + mu * (g ** 2).sum() / N
        loss.backward()
        opt.step()
    return g.detach()


def add_sightings(state: SelState, model: Splat, normals, knn, new_views, margin=0.15, fit_iters=0, log=None, patches=None, level=True, whole_patch=False):
    """State in, state out: new sightings take over the Gaussians they see clearly better than the current source."""
    if not new_views:
        return state
    base = len(state.views)
    Qg, IN = view_scores(model, normals, new_views, with_inmask=True)
    Qg = Qg.float()
    if patches is not None:  # one sighting per patch, judged by the patch's summed quality
        P = int(patches.max()) + 1
        Qp = torch.zeros(P, Qg.shape[1], device=Qg.device).index_add_(0, patches, Qg)
        pbest, parg = Qp.max(1)
        takep = pbest > state.pbest * (1 + margin)
        pb = state.pbest.clone(); pb[takep] = pbest[takep]
        arg = parg[patches]
        # whole_patch: every Gaussian of the patch that projects inside her mask there (incl. fur under the visible
        # shell); default: only those that pass the depth test. whole_patch scored worse on held-out DINO (0.545 vs 0.505).
        vis_j = IN.gather(1, arg[:, None])[:, 0] if whole_patch else (Qg.gather(1, arg[:, None])[:, 0] > 0)
        take = takep[patches] & vis_j
        sbest = Qg.gather(1, arg[:, None])[:, 0]
    else:
        Q = smooth_scores(Qg, knn).float()
        sbest, arg = Q.max(1)
        take = sbest > state.best * (1 + margin)
        pb = state.pbest
    label = state.label.clone(); label[take] = base + arg[take]
    best = state.best.clone(); best[take] = sbest[take]
    views = state.views + list(new_views)
    c = state.c_base.clone()
    dev = c.device
    for j in range(len(new_views)):  # initialise by sampling the new source at the Gaussian centre
        sel = take & (arg == j)
        if sel.any():
            v = new_views[j]
            u, _ = project(model.means[sel], v.V.to(dev), v.K.to(dev))
            c[sel] = sample(v.img.to(dev), u, RES).clamp(0, 1)
    if take.any() and fit_iters:
        c = fit_colours(model, c, label, views, take, iters=fit_iters)
    seam_lab = label if patches is None else torch.where(label >= 0, label * 100000 + patches, label)
    off = seam_level_regions(c, seam_lab, knn) if level else torch.zeros_like(c)
    if log:
        log(f'    +{len(new_views)} sightings: {int(take.sum())} Gaussians re-sourced, '
            f'{int((label >= 0).sum())} measured ({100 * float((label >= 0).float().mean()):.1f}%)')
    return SelState(c, off, label, best, state.gen_rgb, views, pb)


def quat_to_mat(q):
    w, x, y, z = F.normalize(q, dim=1).unbind(1)
    return torch.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
                        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], 1).reshape(-1, 3, 3)


def densify(model: Splat, state: SelState, min_px=1.5, dev='cuda'):
    """Split measured Gaussians that are larger than min_px (std, pixels) in their source sighting into two along
    their major axis (3DGS split: children at +-0.6 sigma, all scales / 1.6), colours re-sampled from the source.
    Geometry otherwise frozen: unseen Gaussians and small ones are untouched. Returns (model, state, n_split)."""
    lab = state.label
    sig = torch.exp(model.log_scales)
    big = torch.zeros(model.n, dtype=torch.bool, device=dev)
    for j in lab[lab >= 0].unique().tolist():
        v = state.views[j]
        sel = lab == j
        _, z = project(model.means[sel], v.V.to(dev), v.K.to(dev))
        px = sig[sel].max(1).values * v.K[0, 0].to(dev) / z.clamp_min(1e-3)
        big[sel] = px > min_px
    idx = torch.nonzero(big)[:, 0]
    if len(idx) == 0:
        return model, state, 0
    R = quat_to_mat(model.quats[idx])
    k = sig[idx].argmax(1)
    axis = R[torch.arange(len(idx)), :, k]  # column = major axis direction
    step = 0.6 * sig[idx].max(1).values[:, None] * axis
    keep = ~big
    cat = lambda t, child: torch.cat([t[keep], child], 0)
    means = cat(model.means, torch.cat([model.means[idx] + step, model.means[idx] - step]))
    rep = lambda t: torch.cat([t[idx], t[idx]])
    new = Splat(means, cat(model.quats, rep(model.quats)), cat(model.log_scales, rep(model.log_scales) - math.log(1.6)),
                cat(model.opacity, rep(model.opacity)), cat(model.sh0, rep(model.sh0)), None)
    nl = cat(lab, rep(lab))
    c = cat(state.c_base, rep(state.c_base))
    ci = torch.arange(keep.sum(), len(means), device=dev)
    for j in nl[ci].unique().tolist():
        v = state.views[j]
        sel = ci[nl[ci] == j]
        u, _ = project(means[sel], v.V.to(dev), v.K.to(dev))
        c[sel] = sample(v.img.to(dev), u, RES).clamp(0, 1)
    st = SelState(c, cat(state.offset, rep(state.offset)), nl, cat(state.best, rep(state.best)),
                  cat(state.gen_rgb, rep(state.gen_rgb)), state.views, state.pbest)
    return new, st, len(idx)
