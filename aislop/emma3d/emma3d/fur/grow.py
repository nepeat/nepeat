"""Grow a layer of soft fur on a base splat of Emma.

Every fur strand is rooted at a visible, opaque surface Gaussian (its parent) and made of K elongated, translucent
Gaussians along a short curved path:
  direction  = outward normal * lift + the region's fur flow (head to tail along the body, down on flanks and belly,
               down and back on the britches, forward-down on the chest ruff, outward and toward the tip on the tail,
               down on legs), randomly jittered; each segment bends further into the flow
  length     = per region: the measured silhouette deficit (if positive) plus a short "wisp" margin; the strand is sunk
               into the shell by a per-region depth calibrated on the measurement frames so that her 50 %-alpha outline
               moves out by exactly the measured deficit (and not at all where the render already reaches her outline)
  opacity    = fades from root to tip; colour = the parent's colour (f_dc copied; a later colour projection can repaint
               roots and tips consistently through the saved parent index)
No strands on the face (eyes, nose) or paws; lower legs and head get short fur.

  env/run base python -m emma3d.fur.grow --base data/out/gen/BEST/walk/emma_walk_splat.ply --posture walk --out <ply>
writes <ply> (base Gaussians first, unchanged, then the fur) and <ply minus .ply>.fur.npz:
  n_base, parent (n_fur,) index of the parent base Gaussian, segment (n_fur,) 0 = root .. K-1 = tip, region (n_fur,)
  --calibrate re-fits the per-region sink depths on the measurement frames and stores them in recipe.json.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from emma3d.refine.splat import Splat, mat_to_quat, save_ply
from .body import RID, REGIONS, Body, load_body, visible

RECIPE = Path(__file__).with_name('recipe.json')

# fur prior per region: wisp = strand length beyond what the silhouette asks for (tiles), lift = how much it stands
# off the surface, bend = how fast it curls into the flow. Face and paw get none.
PRIOR = {
    'back':     dict(wisp=0.030, lift=0.45, bend=0.35),
    'head':     dict(wisp=0.012, lift=0.35, bend=0.30),
    'chest':    dict(wisp=0.040, lift=0.70, bend=0.30),
    'belly':    dict(wisp=0.035, lift=0.45, bend=0.45),
    'britches': dict(wisp=0.040, lift=0.55, bend=0.40),
    'tail':     dict(wisp=0.045, lift=0.90, bend=0.25),
    'leg':      dict(wisp=0.014, lift=0.30, bend=0.40),
}
K_SEG = 4
SKIP = 0.01  # tiles: regions whose median offset is below -SKIP get no fur
GUARD = 0.03  # tiles: no roots this close to the face, ears or paws
OVERSHOOT = 0.006  # tiles: a region whose calibrated outline still lies this far beyond the target loses its fur


def near(b: Body, cand, regions, dist):
    """Mask of candidate Gaussians within dist (tiles) of any Gaussian of the given regions."""
    out = torch.zeros_like(cand)
    src = torch.isin(b.region, torch.tensor(regions, device=b.P.device)).nonzero()[:, 0]
    if len(src) == 0:
        return out
    src = b.P[src[torch.randperm(len(src), device=b.P.device)[:6000]]]
    ci = cand.nonzero()[:, 0]
    for a in range(0, len(ci), 16384):
        d = torch.cdist(b.P[ci[a:a + 16384]], src).min(1).values
        out[ci[a:a + 16384]] = d < dist
    return out


def flow(b: Body, idx, tail_t):
    """Unit fur-flow direction (body frame) for the Gaussians idx."""
    P, n, r = b.P[idx], b.normal[idx], b.region[idx]
    ex = torch.tensor([1., 0, 0], device=P.device)
    ez = torch.tensor([0., 0, 1], device=P.device)
    g = -ex[None] - 0.6 * n[:, 1:2].abs() * ez[None]                      # back / flanks: to the tail and down the sides
    g = torch.where((r == RID['head'])[:, None], -ex[None] - 0.3 * ez[None], g)
    g = torch.where((r == RID['chest'])[:, None], 0.35 * ex[None] - ez[None], g)
    g = torch.where((r == RID['belly'])[:, None], -0.3 * ex[None] - ez[None], g)
    g = torch.where((r == RID['britches'])[:, None], -ex[None] - 0.8 * ez[None], g)
    g = torch.where((r == RID['leg'])[:, None], -ez[None].expand_as(g), g)
    if tail_t is not None:
        g = torch.where((r == RID['tail'])[:, None], tail_t[idx], g)
    g = g - (g * n).sum(1, keepdim=True) * n                               # tangent to the surface
    return F.normalize(g + 1e-6, dim=1)


def tail_tangent(b: Body, k=48):
    """Per Gaussian (zeros off the tail): local principal axis of the tail, pointing away from its root."""
    t = torch.zeros_like(b.P)
    ti = (b.region == RID['tail']).nonzero()[:, 0]
    if len(ti) < k:
        return None
    Q = b.P[ti]
    torso = b.P[(b.region == RID['back'])].mean(0)
    root = Q[(Q - torso).norm(dim=1).argmin()]
    for a in range(0, len(ti), 4096):
        d = torch.cdist(Q[a:a + 4096], Q)
        nb = d.topk(k, largest=False).indices
        X = Q[nb] - Q[nb].mean(1, keepdim=True)
        C = X.transpose(1, 2) @ X
        ax = torch.linalg.eigh(C).eigenvectors[..., -1]
        sgn = torch.sign(((Q[a:a + 4096] - root) * ax).sum(1, keepdim=True)).clamp_min(0) * 2 - 1
        t[ti[a:a + 4096]] = ax * sgn
    return t


def grow(b: Body, sink: dict, deficit: dict, n_roots=90_000, seed=0, opacity=(0.45, 0.06), vis=None, wisp_scale=1.0):
    """-> (fur Splat in the recentred asset frame, parent idx, segment idx, region idx)."""
    gen = torch.Generator(device='cuda').manual_seed(seed)
    sp = b.asset.splat
    if vis is None:
        vis = visible(sp)
    ok = (vis > 0) & (torch.sigmoid(sp.opacity) > 0.5)
    L = torch.zeros(len(REGIONS), device='cuda')
    S = torch.zeros(len(REGIONS), device='cuda')
    lift = torch.zeros(len(REGIONS), device='cuda'); bend = torch.zeros(len(REGIONS), device='cuda')
    for name, p in PRIOR.items():
        i = RID[name]
        if deficit.get(name, 0.0) < -SKIP or sink.get(name, 0.0) is None:   # no fur here (see SKIP, OVERSHOOT)
            continue
        L[i] = max(deficit.get(name, 0.0), 0.0) + p['wisp'] * wisp_scale
        S[i] = sink.get(name, 0.5 * p['wisp'] * wisp_scale)
        lift[i], bend[i] = p['lift'], p['bend']
    ok &= L[b.region] > 0
    ok &= ~((b.P[:, 2] < 0.03) & (b.normal[:, 2] < -0.5))   # no roots on the floor contact (loaf underside)
    ok &= ~near(b, ok, (RID['face'], RID['paw']), GUARD)     # keep eyes, nose, ears and paws clear
    cand = ok.nonzero()[:, 0]
    pick = cand[torch.randperm(len(cand), generator=gen, device='cuda')[:n_roots]]
    r = b.region[pick]
    n = b.normal[pick]
    tt = tail_tangent(b)
    g = flow(b, pick, tt)
    length = L[r] * (0.55 + 0.5 * torch.rand(len(pick), generator=gen, device='cuda'))
    legs = r == RID['leg']                                   # lower legs short, fading to nothing at the paw
    length = torch.where(legs, length * ((b.P[pick, 2] - 0.05) / 0.12).clamp(0.15, 1), length)
    d = F.normalize(n * lift[r, None] + g + 0.22 * torch.randn(len(pick), 3, generator=gen, device='cuda'), dim=1)
    d = torch.where(((d * n).sum(1, keepdim=True) < 0.1), F.normalize(d + 0.3 * n, dim=1), d)
    pos = b.P[pick] - n * S[r, None]                         # sink the strand into the shell
    seg = length / K_SEG
    means, dirs, ks = [], [], []
    for k in range(K_SEG):
        means.append(pos + d * (0.5 * seg[:, None])); dirs.append(d); ks.append(torch.full_like(seg, k))
        pos = pos + d * seg[:, None]
        d = F.normalize(d + bend[r, None] * g, dim=1)
    M = torch.cat(means); D = torch.cat(dirs); kk = torch.cat(ks)
    rr = r.repeat(K_SEG); par = pick.repeat(K_SEG); sg = seg.repeat(K_SEG); nn = n.repeat(K_SEG, 1)
    keep = M[:, 2] > 0.002                                   # nothing below the floor
    M, D, kk, rr, par, sg, nn = M[keep], D[keep], kk[keep], rr[keep], par[keep], sg[keep], nn[keep]
    # frame: x along the strand, y in the surface, z ~ normal (flat ribbons that lie into the coat)
    y = F.normalize(torch.linalg.cross(nn, D) + 1e-6, dim=1)
    z = torch.linalg.cross(D, y)
    Rm = torch.stack([D, y, z], 2)
    sc = torch.stack([0.55 * sg, (0.30 * sg).clamp(0.0012, 0.004), (0.18 * sg).clamp(0.0008, 0.0025)], 1)
    o0, o1 = opacity
    op = o0 + (o1 - o0) * (kk + 0.5) / K_SEG
    # back to the recentred asset frame (asset units)
    Rb = b.Rb
    means_a = (M / b.s) @ Rb
    R_a = Rb.T[None] @ Rm
    fur = Splat(means_a, mat_to_quat(R_a), torch.log(sc / b.s), torch.logit(op), sp.sh0[par].clone(),
                None if sp.shN is None else sp.shN[par].clone())
    return fur, par, kk.long(), rr


def combine(base: Splat, fur: Splat):
    cat = lambda a, c: None if a is None or c is None else torch.cat([a, c])
    return Splat(torch.cat([base.means, fur.means]), torch.cat([base.quats, fur.quats]),
                 torch.cat([base.log_scales, fur.log_scales]), torch.cat([base.opacity, fur.opacity]),
                 torch.cat([base.sh0, fur.sh0]), cat(base.shN, fur.shN))


def regions_full(b: Body, rr):
    return torch.cat([b.region, rr])


def calibrate(b: Body, posture, deficit, iters=3, log=print, wisp_scale=1.0):
    """Fit per-region sink depths so that the furred outline offset equals min(deficit, 0) on the measurement frames
    (i.e. the measured deficit is closed and nowhere is she made bigger than measured)."""
    from . import measure
    frames, _ = measure.split(posture)
    crops = measure.crops_for(frames)
    vis = visible(b.asset.splat)
    sink = {k: 0.5 * p['wisp'] * wisp_scale for k, p in PRIOR.items()}
    hist = []
    for it in range(iters + 2):
        fur, par, kk, rr = grow(b, sink, deficit, vis=vis, wisp_scale=wisp_scale)
        st = measure.run(combine(b.asset.splat, fur), regions_full(b, rr), b.s, frames, crops)
        T = measure.table(st, b.length)
        err = {k: T[k]['median'] - min(deficit.get(k, 0), 0) for k in PRIOR if k in T}
        hist.append(dict(sink=dict(sink), offset={k: T[k]['median'] for k in T}, err=err,
                         iou=float(np.median([s['iou'] for s in st]))))
        log(f'calib {it}: ' + ' '.join(f'{k} sink {sink[k] if sink[k] is not None else float("nan"):.4f} err {err.get(k, 0):+.4f}' for k in PRIOR) + f'  IoU {hist[-1]["iou"]:.4f}')
        if it > iters:
            break
        if it == iters:
            drop = [k for k, e in err.items() if e < -OVERSHOOT and sink[k] is not None]
            if not drop:
                break
            for k in drop:                 # sinking cannot pull this region's outline back to hers: no fur there
                sink[k] = None
            log(f'calib: no fur on {drop} (outline beyond hers by more than {OVERSHOOT} tiles at the deepest sink)')
            continue
        for k, e in err.items():   # outline too far out (e < 0) -> sink deeper; not far enough -> raise
            if sink[k] is None:
                continue
            L = max(deficit.get(k, 0), 0) + PRIOR[k]['wisp'] * wisp_scale
            sink[k] = float(np.clip(sink[k] - 0.9 * e, -0.3 * L, 0.95 * L))
    return sink, hist


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', required=True)
    ap.add_argument('--posture', required=True, choices=['walk', 'loaf'])
    ap.add_argument('--out', required=True)
    ap.add_argument('--calibrate', action='store_true', help='re-fit sink depths from data/out/fur/<posture>/deficit.json')
    ap.add_argument('--roots', type=int, default=90_000)
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--wisp-scale', type=float, default=1.0, help='with --calibrate: scale of the wisp margin beyond the outline')
    ap.add_argument('--recipe', default=str(RECIPE), help='recipe json (per posture: deficit, sink, wisp_scale)')
    a = ap.parse_args()
    b = load_body(a.base, a.posture)
    if a.calibrate:
        from .body import ROOT
        dj = json.loads((ROOT / 'data/out/fur' / a.posture / 'deficit.json').read_text())
        deficit = {k: v['median'] for k, v in dj['table'].items()}
        sink, hist = calibrate(b, a.posture, deficit, wisp_scale=a.wisp_scale)
        rp = Path(a.recipe)
        rec = json.loads(rp.read_text()) if rp.exists() else {}
        rec[a.posture] = dict(deficit=deficit, sink=sink, wisp_scale=a.wisp_scale, prior=PRIOR, roots=a.roots, seed=a.seed,
                              note='deficit = median signed outline offset (tiles) of the base on the measurement frames')
        rp.write_text(json.dumps(rec, indent=1))
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).with_suffix('.calib.json').write_text(json.dumps(hist, indent=1))
    rc = json.loads(Path(a.recipe).read_text())[a.posture]
    fur, par, kk, rr = grow(b, rc['sink'], rc['deficit'], n_roots=rc.get('roots', a.roots), seed=rc.get('seed', a.seed),
                            wisp_scale=rc.get('wisp_scale', 1.0))
    off = b.asset.offset
    from dataclasses import replace
    fur_file = replace(fur, means=fur.means + off)            # undo the recentring: same frame as the base file
    from emma3d.refine.splat import load_ply
    base = load_ply(a.base)
    save_ply(combine(base, fur_file), a.out)
    np.savez_compressed(Path(a.out).with_suffix('.fur.npz'), n_base=base.n, parent=par.cpu().numpy().astype(np.int32),
                        segment=kk.cpu().numpy().astype(np.int8), region=rr.cpu().numpy().astype(np.int8),
                        region_names=np.array(REGIONS))
    print(f'{a.out}: {base.n} base + {fur.n} fur Gaussians ({len(np.unique(par.cpu().numpy()))} strands)')


if __name__ == '__main__':
    main()
