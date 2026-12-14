"""Progressive colour fusion: "add these sightings to the current model".

State (all per Gaussian, geometry frozen): current colour, the generated colour, accumulated evidence weight W (in
pixel samples at FUSE_RES, scaled by registration quality) and a seen count. Adding sightings solves

    min_c  sum_f sum_p  w_fp/2 |A_f [c rendered at p, 1] - I_f(p)|^2   +   sum_i (lam0 + W_i)/2 |c_i - c_i^current|^2

with Cauchy IRLS pixel weights w_fp (non-rigid legs, head and tail turn into outliers), a closed-form per-frame 3x4
affine colour map A_f (daylight vs warm lamp; ridge toward identity), and then W_i += the Gaussian's blending
weight over those pixels. lam0 is what the generated colour is worth, in pixel samples; once W_i >> lam0 a Gaussian is
measured, while one never seen keeps its generated colour exactly. Because the posterior of the previous step is
carried as (colour, W), feeding sightings in batches is a recursive (Laplace) version of fitting them all at once.
"""
from __future__ import annotations

import json
import math
import random
import time
from dataclasses import dataclass, replace
from pathlib import Path

import cv2
import numpy as np
import torch

from . import register as rg
from .frames import load_crop
from .splat import Splat, render, rgb_to_sh0, save_ply, trellis_cam
from .viz import grid, label, line_plot, u8

FUSE_RES = 384
LAM0 = 1.0


@dataclass
class State:
    splat: Splat          # registered model frame (recentred, scaled); sh0 = current colour
    gen_rgb: torch.Tensor  # (N,3) generated colour
    W: torch.Tensor        # (N,) evidence, pixel samples
    seen: torch.Tensor     # (N,) sightings in which it covered >= 0.5 px
    n: int = 0
    lam0: float = LAM0

    @property
    def rgb(self):
        return self.splat.rgb


def init_state(splat: Splat, lam0=LAM0) -> State:
    N = splat.n
    return State(splat.detach(), splat.rgb.detach().clone(), torch.zeros(N, device=splat.means.device),
                 torch.zeros(N, dtype=torch.int32, device=splat.means.device), 0, lam0)


@dataclass
class Sighting:
    id: str
    V: torch.Tensor     # (4,4) model -> crop
    K: torch.Tensor     # (3,3) at FUSE_RES
    img: torch.Tensor   # (H,W,3)
    mask: torch.Tensor  # (H,W)
    wt: torch.Tensor    # (H,W) valid & away from the mask edge
    q: float = 1.0      # registration quality weight


def make_sighting(row, rec, res=FUSE_RES, dev='cuda'):
    c = load_crop(row)
    t = rg.make_target(c, res)
    V = torch.tensor(c['Vw'], dtype=torch.float32, device=dev) @ rg.pose_mats(torch.tensor([rec['pose']], dtype=torch.float32, device=dev))[0]
    K = rg.k_at(torch.tensor(c['K'], dtype=torch.float32, device=dev), res, 640)
    q = float(np.clip((rec['hard_iou'] - 0.8) / 0.15, 0.2, 1.0))
    return Sighting(row['id'], V, K, t.img, t.mask, t.weight, q)


def _render(splat, colors, S: list[Sighting], res=FUSE_RES):
    V = torch.stack([s.V for s in S]); K = torch.stack([s.K for s in S])
    return rg.render_views(splat, V, K, res, colors=colors)


def _pixels(S, alpha):
    """Which pixels speak for a Gaussian colour: her mask, valid, off the edge band, mostly covered by the model."""
    return torch.stack([s.mask for s in S]).gt(0.5).float() * torch.stack([s.wt for s in S]) * alpha.detach().gt(0.5).float()


def affine(src, dst, w, lam=0.05):
    """Per-frame colour correction for fusion and scoring: a per-channel GAIN only (white balance + exposure:
    daylight vs warm lamp), returned as a 4x3 matrix. No offset and no cross-channel terms on purpose: with an
    offset the gain could undo a washed-out (contrast-compressed) model colour, and fusion would happily blur."""
    B = src.shape[0]
    s, d, ww = src.reshape(B, -1, 3), dst.reshape(B, -1, 3), w.reshape(B, -1, 1)
    n = ww.sum(1).clamp_min(1)
    g = ((ww * s * d).sum(1) / n + lam) / ((ww * s * s).sum(1) / n + lam)
    A = torch.zeros(B, 4, 3, device=src.device)
    A[:, 0, 0], A[:, 1, 1], A[:, 2, 2] = g[:, 0], g[:, 1], g[:, 2]
    return A


def trilinear(grid, x, lo, hi):
    """grid (C,D,D,D) over the box [lo, hi]^3 -> values at points x (N,3) -> (N,C)."""
    u = ((x - lo) / (hi - lo)) * 2 - 1  # grid_sample wants (x, y, z) -> (W, H, D)
    v = torch.nn.functional.grid_sample(grid[None], u[None, :, None, None], mode='bilinear', align_corners=True)
    return v[0, :, :, 0, 0].T


def add_sightings(state: State, S: list[Sighting], iters=200, chunk=8, lr=None, field_res=40, smooth=1.0, log=None) -> State:
    """State in, state out. Geometry is frozen; only colours and evidence change.
    field_res=None: every Gaussian's colour is free (the naive fusion; blurs fine detail where frames disagree).
    field_res=D: the batch moves colours by a smooth increment field on a D^3 trilinear grid over her bounding box
    (about 1-1.5 cm cells), so what registration can resolve (patch colours and boundaries, tone) is measured
    and the generator's fur-scale texture is kept."""
    if not S:
        return state
    dev = state.splat.means.device
    c0 = state.rgb.detach().clamp(0, 1)
    prec = (state.lam0 + state.W)[:, None]
    x = state.splat.means.detach()
    lo, hi = x.min(0).values - 1e-3, x.max(0).values + 1e-3
    if field_res:
        G = torch.zeros(3, field_res, field_res, field_res, device=dev, requires_grad=True)
        colour = lambda: (c0 + trilinear(G, x, lo, hi)).clamp(0, 1)
        params, lr = [G], lr or 0.01
    else:
        cf = c0.clone().requires_grad_(True)
        colour = lambda: cf
        params, lr = [cf], lr or 0.02
    opt = torch.optim.Adam(params, lr=lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, iters, eta_min=lr * 0.05)
    chunk = rg.chunk_for(state.splat.n, chunk)
    irls = [0.1] * len(S)
    npx = 0.0
    for it in range(iters):
        opt.zero_grad()
        for a in range(0, len(S), chunk):
            Sb = S[a:a + chunk]
            c = colour()
            rgb, al = _render(state.splat, c, Sb)
            pred = rgb / al.clamp_min(0.5)[..., None]
            img = torch.stack([s.img for s in Sb])
            P = _pixels(Sb, al)
            with torch.no_grad():
                A = affine(pred, img, P)
            r = torch.cat([pred, torch.ones_like(pred[..., :1])], -1) @ A[:, None]
            res = ((r - img) ** 2).sum(-1)
            if it % 25 == 0:
                with torch.no_grad():
                    for k, s in enumerate(Sb):
                        e = res[k].sqrt()[P[k] > 0]
                        irls[a + k] = max(0.04, 2.0 * float(e.median())) if e.numel() else 0.1
            sig = torch.tensor(irls[a:a + len(Sb)], device=dev)[:, None, None]
            w = P / (1 + res.detach() / sig ** 2) * torch.tensor([s.q for s in Sb], device=dev)[:, None, None]
            (0.5 * (w * res).sum()).backward()
        c = colour()
        reg = 0.5 * (prec * (c - c0) ** 2).sum()
        if field_res:  # smoothness of the increment, in the same pixel-sample units
            reg = reg + smooth * sum(((G.diff(dim=d)) ** 2).sum() for d in (1, 2, 3)) * (len(S) * 50.0)
        reg.backward()
        opt.step(); sched.step()
        if not field_res:
            with torch.no_grad():
                cf.clamp_(0, 1)
    c = colour().detach()
    # evidence: blending weight of each Gaussian over the pixels that spoke
    W = state.W.clone(); seen = state.seen.clone()
    for s in S:
        ones = torch.ones(state.splat.n, 1, device=dev, requires_grad=True)
        rgb, al = _render(state.splat, ones, [s])
        P = _pixels([s], al) * s.q
        (rgb[..., 0] * P).sum().backward()
        g = ones.grad[:, 0]
        W += g
        seen += (g >= 0.05).int()
    sp = replace(state.splat, sh0=rgb_to_sh0(c))
    return State(sp, state.gen_rgb, W, seen, state.n + len(S), state.lam0)


# ----------------------------------------------------------------------------------------------------------------
# evaluation on held-out sightings

class Dino:
    def __init__(self, dev='cuda'):
        hub = Path(torch.hub.get_dir()) / 'facebookresearch_dinov2_main'
        self.m = torch.hub.load(str(hub), 'dinov2_vitl14_reg', source='local', pretrained=True).to(dev).eval()
        self.mean = torch.tensor([0.485, 0.456, 0.406], device=dev)[:, None, None]
        self.std = torch.tensor([0.229, 0.224, 0.225], device=dev)[:, None, None]

    @torch.no_grad()
    def tokens(self, img):  # (H,W,3) 0..1, H=W=448
        x = ((img.permute(2, 0, 1) - self.mean) / self.std)[None]
        f = self.m.forward_features(x)['x_norm_patchtokens'][0]
        return torch.nn.functional.normalize(f, dim=-1)


def _gauss(sig, dev):
    r = int(3 * sig)
    t = torch.arange(-r, r + 1, device=dev, dtype=torch.float32)
    g = torch.exp(-t ** 2 / (2 * sig ** 2)); g = g / g.sum()
    return (g[:, None] * g[None, :])[None, None]


def evaluate(state: State, S: list[Sighting], dino: Dino | None = None):
    """Per held-out sighting: masked PSNR after a per-frame affine colour fit (same procedure for every model) and
    DINOv2 patch-feature cosine distance inside the shared silhouette (both images on grey)."""
    out = []
    with torch.no_grad():
        for s in S:
            rgb, al = _render(state.splat, state.rgb, [s])
            pred = rgb / al.clamp_min(0.5)[..., None]
            P = _pixels([s], al)
            A = affine(pred, s.img[None], P)
            r = (torch.cat([pred, torch.ones_like(pred[..., :1])], -1) @ A[:, None])[0].clamp(0, 1)
            m = P[0] > 0
            mse = float(((r - s.img) ** 2).mean(-1)[m].mean())
            rec = dict(id=s.id, psnr=10 * math.log10(1 / max(mse, 1e-10)), n_px=int(m.sum()))
            # colour layout: the same after a 4 px (sigma) blur of both images, normalised inside the region
            mf = m.float()[None, None]
            def blur(im):
                k = _gauss(4.0, im.device)
                num = torch.nn.functional.conv2d((im.permute(2, 0, 1)[:, None] * mf), k, padding=k.shape[-1] // 2)
                den = torch.nn.functional.conv2d(mf, k, padding=k.shape[-1] // 2).clamp_min(1e-3)
                return (num / den)[:, 0].permute(1, 2, 0)
            mse_lp = float(((blur(r) - blur(s.img)) ** 2).mean(-1)[m].mean())
            rec['psnr_lowpass'] = 10 * math.log10(1 / max(mse_lp, 1e-10))
            if dino is not None:
                ys, xs = torch.nonzero(m, as_tuple=True)
                y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
                side = max(y1 - y0, x1 - x0)
                cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
                def prep(im):
                    im = torch.where(m[..., None], im, torch.full_like(im, 0.5))
                    pad = torch.nn.functional.pad(im.permute(2, 0, 1), (side, side, side, side), value=0.5)
                    crop = pad[:, cy - side // 2 + side: cy + side // 2 + side, cx - side // 2 + side: cx + side // 2 + side]
                    return torch.nn.functional.interpolate(crop[None], (448, 448), mode='bilinear', antialias=True)[0].permute(1, 2, 0)
                mk = prep(m.float()[..., None].expand(-1, -1, 3))[..., 0]
                cover = torch.nn.functional.avg_pool2d(mk[None, None], 14)[0, 0].flatten() > 0.5
                fa, fb = dino.tokens(prep(r)), dino.tokens(prep(s.img))
                rec['dino'] = float((1 - (fa * fb).sum(-1))[cover].mean())
            rec['_render'] = r.cpu().numpy(); rec['_alpha'] = al[0].cpu().numpy()
            out.append(rec)
    return out


def summary(ev):
    m = lambda k: float(np.mean([e[k] for e in ev])) if k in ev[0] else None
    return dict(psnr=m('psnr'), psnr_lowpass=m('psnr_lowpass'), dino=m('dino'))


# ----------------------------------------------------------------------------------------------------------------
# stage 2 (geometry, conservative): evidence-voted carving

def carve_votes(splat: Splat, S: list[Sighting]):
    """Per Gaussian: blending weight that lands outside her mask vs inside it, summed over sightings (valid pixels away
    from the mask edge only)."""
    dev = splat.means.device
    w_in = torch.zeros(splat.n, device=dev); w_out = torch.zeros(splat.n, device=dev)
    for s in S:
        for which in ('in', 'out'):
            ones = torch.ones(splat.n, 1, device=dev, requires_grad=True)
            rgb, al = _render(splat, ones, [s])
            m = s.mask[None].gt(0.5).float()
            P = (m if which == 'in' else 1 - m) * s.wt[None]
            (rgb[..., 0] * P).sum().backward()
            g = ones.grad[:, 0]
            if which == 'in':
                w_in += g
            else:
                w_out += g
    return w_in, w_out


def carve(splat: Splat, S: list[Sighting], ratio=0.85, min_mass=2.0):
    """Remove (opacity -> ~0) only Gaussians that, over all sightings, put more than 'ratio' of their blending weight
    outside her silhouette and carry at least 'min_mass' pixel samples of evidence. Never adds anything; Gaussians
    never seen are untouched. Returns the carved splat and the boolean carve mask."""
    w_in, w_out = carve_votes(splat, S)
    tot = w_in + w_out
    cut = (tot >= min_mass) & (w_out / tot.clamp_min(1e-6) > ratio)
    op = splat.opacity.clone()
    op[cut] = -12.0
    return replace(splat, opacity=op), cut


# ----------------------------------------------------------------------------------------------------------------
# measured fraction of her surface

def sphere_dirs(n):
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n); th = np.pi * (1 + 5 ** 0.5) * i
    return np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], 1)


def measured_fraction(state: State, n_views=64, res=256):
    """Fraction of her rendered surface (alpha mass over n_views views spread over the sphere) that comes from
    Gaussians whose evidence outweighs the generated prior (W > lam0), and from Gaussians seen at all;
    plus the same for the upper and lower hemisphere of viewpoints."""
    sp = state.splat
    ctr = sp.means.mean(0)
    rad = float((sp.means - ctr).norm(dim=-1).quantile(0.99))
    meas = (state.W > state.lam0).float(); seen = (state.seen > 0).float()
    cols = torch.stack([meas, seen, torch.ones_like(meas)], 1)
    acc = {'all': np.zeros(3), 'upper': np.zeros(3), 'lower': np.zeros(3)}
    f = res / 2 / math.tan(math.radians(20))
    K = torch.tensor([[f, 0, res / 2], [0, f, res / 2], [0, 0, 1.]], device=sp.means.device)
    with torch.no_grad():
        for d in sphere_dirs(n_views):
            eye = ctr.cpu().numpy() + d * rad * 3
            up = np.array([0, 0, 1.]) if abs(d[2]) < 0.95 else np.array([0, 1., 0])
            from .splat import look_at
            V = look_at(eye, ctr.cpu(), torch.tensor(up, dtype=torch.float32)).to(sp.means.device)
            rgb, _, _ = render(sp, V, K, res, res, colors=cols)
            v = rgb.sum((0, 1)).cpu().numpy()
            acc['all'] += v
            acc['upper' if d[2] > 0 else 'lower'] += v
    return {k: dict(measured=float(v[0] / v[2]), seen=float(v[1] / v[2])) for k, v in acc.items()}


# ----------------------------------------------------------------------------------------------------------------
# the stage run by run.py

def generator_input_ids(asset_ply):
    """Food-camera frame ids the generator was given (its run.json inputs; hero views map back via hero_meta.json)."""
    run = Path(asset_ply).parent / 'run.json'
    if not run.exists():
        return set()
    ids = set()
    hero = Path(__file__).resolve().parents[2] / 'data/sets/hero/hero_meta.json'
    meta = json.loads(hero.read_text()) if hero.exists() else {}
    for p in json.loads(run.read_text()).get('inputs', []):
        p = Path(p)
        if p.stem.startswith('fc_'):
            ids.add(p.stem)
        elif p.parent.parent.name == 'hero':
            v = meta.get(p.parent.name, {}).get('views', {}).get(p.stem, {})
            if v.get('source_id'):
                ids.add(v['source_id'])
    return ids


def split_holdout(recs, frac=0.15, seed=0, exclude_clips=()):
    """Whole clips, never one the generator took an input frame from (that frame's clip would flatter the baseline)."""
    clips = sorted({r['clip_id'] for r in recs} - set(exclude_clips))
    random.Random(seed).shuffle(clips)
    hold, n = set(), 0
    for c in clips:
        if n >= frac * len(recs):
            break
        hold.add(c); n += sum(r['clip_id'] == c for r in recs)
    return hold


def checkpoints(n):
    ks, k = [0, 5, 10, 20], 40
    while k < n:
        ks.append(k); k *= 2
    return [x for x in ks if x < n] + [n]


class Progressive:
    """The public entry point: model.add(frames) registers the new sightings against the CURRENT model (photometric
    pose refinement from their silhouette registration), then fuses them. state in, state out."""

    def __init__(self, asset, s, rows_by_id, lam0=LAM0, field_res=None, smooth=0.01, iters=150):
        self.asset, self.s, self.rows = asset, s, rows_by_id
        self.model = rg.scaled(asset.splat, s)
        self.state = init_state(self.model, lam0)
        self.kw = dict(field_res=field_res, smooth=smooth, iters=iters, chunk=16)

    def align(self, recs, state=None):
        st = state or self.state
        if not recs:
            return []
        crops = [load_crop(self.rows[f['id']]) for f in recs]
        P, ev = rg.refine_poses(self.asset, self.s, st.splat.sh0, crops, [f['pose'] for f in recs])
        return [dict(f, pose=[float(x) for x in p], hard_iou_aligned=float(h)) for f, p, h in zip(recs, P, ev['hard'])]

    def add(self, recs):
        recs = self.align(recs)
        S = [make_sighting(self.rows[f['id']], f) for f in recs]
        self.state = add_sightings(self.state, S, **self.kw)
        return recs

    def evaluate(self, recs, dino, state=None):
        st = state or self.state
        al = self.align(recs, st)
        return evaluate(st, [make_sighting(self.rows[f['id']], f) for f in al], dino), al


def stage(a, out, asset, rows, log):
    reg = json.loads((out / 'registrations.json').read_text())
    byid = {r['id']: r for r in rows}
    acc = [f for f in reg['frames'] if not f['reject']]
    gen_ids = generator_input_ids(reg['asset'])
    gen_clips = {byid[i]['clip_id'] for i in gen_ids if i in byid} | {i.rsplit('_', 1)[0][3:] for i in gen_ids}
    hold = split_holdout(acc, exclude_clips=gen_clips)
    train = sorted([f for f in acc if f['clip_id'] not in hold], key=lambda f: f['ts_ms'])
    test = [f for f in acc if f['clip_id'] in hold]
    log(f'fuse: {len(train)} training sightings ({len({f["clip_id"] for f in train})} clips), '
        f'{len(test)} held out ({len(hold)} clips), lam0={a.lam0}, mode={a.mode}')
    s = reg['scale_tiles_per_unit']
    dino = Dino()
    variants = {'free': dict(field_res=None), 'detail': dict(field_res=64, smooth=0.01)}
    t0 = time.time()
    pm = Progressive(asset, s, byid, a.lam0, **variants[a.mode])
    gen_state = pm.state
    curve, evs = [], {}
    ks = checkpoints(len(train))
    prev, used = 0, []
    for k in ks:
        used += pm.add(train[prev:k])
        prev = k
        ev, _ = pm.evaluate(test, dino)
        evs[k] = ev
        sm = summary(ev)
        curve.append(dict(sightings=k, **sm, per_frame=[{kk: v for kk, v in e.items() if not kk.startswith('_')} for e in ev],
                          seen_frac=float((pm.state.seen > 0).float().mean()),
                          measured_gaussians=float((pm.state.W > pm.state.lam0).float().mean())))
        log(f'  after {k:3d} sightings: held-out PSNR {sm["psnr"]:.2f} dB, low-pass PSNR {sm["psnr_lowpass"]:.2f} dB, '
            f'DINO dist {sm["dino"]:.4f}  ({time.time() - t0:.0f} s)')
    final = {a.mode: summary(evs[ks[-1]])}
    # polish: every training sighting re-aligned to the final model, fitted again in one batch from the generated state
    pol = Progressive(asset, s, byid, a.lam0, **variants[a.mode])
    aligned = pm.align(used)
    pol.state = add_sightings(pol.state, [make_sighting(byid[f['id']], f) for f in aligned], **pm.kw)
    pol.state.n = len(aligned)
    ev_pol, _ = pol.evaluate(test, dino)
    final[a.mode + '+polish'] = summary(ev_pol)
    log(f'  polish (all {len(aligned)} re-aligned to the final model, one batch): {final[a.mode + "+polish"]}')
    other = 'detail' if a.mode == 'free' else 'free'
    alt = Progressive(asset, s, byid, a.lam0, **variants[other])
    alt.state = add_sightings(alt.state, [make_sighting(byid[f['id']], f) for f in aligned], **alt.kw)
    alt.state.n = len(aligned)
    ev_alt, _ = alt.evaluate(test, dino)
    final[other + '+polish'] = summary(ev_alt)
    log(f'  {other} variant on the same aligned poses: {final[other + "+polish"]}')
    best = pol if final[a.mode + '+polish']['psnr_lowpass'] >= final[a.mode]['psnr_lowpass'] else pm
    state = best.state
    ev_best = ev_pol if best is pol else evs[ks[-1]]
    # stage 2: carve what the sightings consistently put outside her silhouette; kept only if held-out frames agree
    St_al = [make_sighting(byid[f['id']], f) for f in aligned]
    carved, cut = carve(state.splat, St_al)
    def heldout_iou(sp):
        crops = [load_crop(byid[f['id']]) for f in test]
        P = np.array([f['pose'] for f in best.align(test)])
        R = rg.Registrar(rg.Asset(sp, 0.0, asset.offset), 1.0)
        return R.evaluate(P, np.array([c['Vw'] for c in crops]), np.array([c['K'] for c in crops]),
                          [rg.make_target(c, 320) for c in crops], 320, photo=False)['hard']
    iou0, iou1 = heldout_iou(state.splat), heldout_iou(carved)
    cst = replace(state, splat=carved)
    ev_c, _ = best.evaluate(test, dino, cst)
    sc = summary(ev_c)
    keep = float(np.mean(iou1)) > float(np.mean(iou0)) and sc['psnr_lowpass'] >= final[a.mode + ('+polish' if best is pol else '')]['psnr_lowpass'] - 0.05
    final['carve'] = dict(n_carved=int(cut.sum()), frac_carved=float(cut.float().mean()), heldout_iou_before=float(np.mean(iou0)),
                          heldout_iou_after=float(np.mean(iou1)), metrics_after=sc, kept=bool(keep))
    log(f'  stage 2 carve: {int(cut.sum())} Gaussians ({100 * float(cut.float().mean()):.1f}%), held-out IoU '
        f'{np.mean(iou0):.4f} -> {np.mean(iou1):.4f}, metrics {sc}; kept={keep}')
    if keep:
        state, ev_best = cst, ev_c
    frac = measured_fraction(state)
    log(f'  measured fraction of rendered surface: {json.dumps(frac)}')
    # outputs
    raw = asset.splat
    place = lambda sh0, op=raw.opacity: Splat(raw.means + asset.offset, raw.quats, raw.log_scales, op, sh0, None)
    gen_raw, refined_raw = place(raw.sh0), place(state.splat.sh0, state.splat.opacity)
    save_ply(refined_raw, out / 'refined.ply')
    save_ply(place(alt.state.splat.sh0), out / f'refined_{other}.ply')
    np.savez_compressed(out / 'evidence.npz', W=state.W.cpu().numpy(), seen=state.seen.cpu().numpy(),
                        gen_rgb=state.gen_rgb.cpu().numpy(), rgb=state.rgb.detach().cpu().numpy(), lam0=state.lam0,
                        n_sightings=state.n)
    (out / 'aligned_poses.json').write_text(json.dumps(aligned))
    prog = dict(asset=reg['asset'], generator_input_ids=sorted(gen_ids), mode=a.mode, lam0=a.lam0, fuse_res=FUSE_RES, n_train=len(train), n_heldout=len(test),
                heldout_clips=sorted(hold), train_ids=[f['id'] for f in train], curve=curve, final=final,
                refined_ply='polish' if best is pol else 'progressive', measured_fraction=frac,
                metric_note='held-out frames are re-registered (photometric pose refinement) against each model before scoring, '
                'the generated one included. masked PSNR after a per-frame affine colour fit on the same '
                'pixels (her mask & model silhouette & valid & off the edge band); low-pass PSNR: both images blurred '
                '(sigma 4 px at 384 px) inside that region = colour layout; DINOv2 ViT-L/14-reg patch cosine distance '
                'inside that region, both on grey = texture/appearance similarity')
    (out / 'progress.json').write_text(json.dumps(prog, indent=1))
    xl = [c['sightings'] for c in curve]
    cv2.imwrite(str(out / 'progress.png'), cv2.cvtColor(np.concatenate([
        line_plot({'PSNR': ([c['psnr'] for c in curve], (31, 119, 180)),
                   'low-pass PSNR': ([c['psnr_lowpass'] for c in curve], (44, 160, 44))}, xl, 'held-out masked PSNR, dB (higher is better)'),
        line_plot({'DINOv2 distance': ([c['dino'] for c in curve], (214, 39, 40))}, xl, 'held-out DINOv2 patch distance (lower is better)')], 1),
        cv2.COLOR_RGB2BGR))
    heldout_sheet(out, test, byid, evs[0], ev_best, ev_alt, other)
    turntable(out, gen_raw, refined_raw, state)
    return state


def heldout_sheet(out, test, byid, ev_gen, ev_ref, ev_alt, alt_name, nmax=10):
    tiles = []
    idx = np.linspace(0, len(test) - 1, min(nmax, len(test))).astype(int)
    for i in idx:
        img = rg.make_target(load_crop(byid[test[i]['id']]), FUSE_RES).img.cpu().numpy()
        comp = lambda e: e['_render'] * (e['_alpha'][..., None] > 0.5) + img * 0.3 * (e['_alpha'][..., None] <= 0.5)
        t = lambda e, n: label(comp(e), f"{n}\nPSNR {e['psnr']:.2f} lp {e['psnr_lowpass']:.2f}\nDINO {e['dino']:.3f}")
        tiles += [label(img, 'real, held out\n' + test[i]['id'][3:15] + '\n' + test[i]['view']), t(ev_gen[i], 'generated'),
                  t(ev_ref[i], 'refined'), t(ev_alt[i], alt_name)]
    sheet = grid([cv2.resize(u8(t), (256, 256), interpolation=cv2.INTER_AREA) for t in tiles], 8)
    cv2.imwrite(str(out / 'heldout_sheet.jpg'), cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])


def turntable(out, gen, ref, state, seconds=10, fps=24, res=512):
    import imageio
    meas = (state.W / (state.W + state.lam0)).clamp(0, 1)
    ev_col = torch.stack([1 - meas, meas, 1 - meas], 1)  # magenta = generated only, green = measured
    frames = []
    for y in np.linspace(0, 2 * np.pi, seconds * fps, endpoint=False):
        V, K = trellis_cam(y, res=res)
        row = []
        for sp, cols, name in ((gen, None, 'generated'), (ref, None, 'refined'), (ref, ev_col, 'measured (green) / generated (magenta)')):
            rgb, al, _ = render(sp, V, K, res, res, colors=cols, bg=(0, 0, 0))
            row.append(label(rgb.clamp(0, 1).cpu().numpy(), name))
        frames.append(np.concatenate(row, 1))
    imageio.mimsave(out / 'turntable.mp4', frames, fps=fps, quality=8)
    cv2.imwrite(str(out / 'turntable_sheet.jpg'), cv2.cvtColor(np.concatenate([frames[i] for i in range(0, len(frames), len(frames) // 4)], 0), cv2.COLOR_RGB2BGR))
