"""v4.9d tail tip: re-loft the last ~10 cm of the tail (the clenched, lumpy blob riding on tail_07) as a smooth taper
round the tail bones, vertex moves only (order, faces, UVs, weights and attributes unchanged).

  geodesic distance D from the tail root ring (edge graph) orders the tail; the region is D >= --start-mm, with a
  --blend-mm ramp at its start (100 mm: the region has to take in the inward pocket on the tail's side at D 130-160 mm,
  so it covers about the last 11-12 cm of the tail rather than 8-10)
  centre line: a cubic spline through the mesh's ring centroid at the region start (tangent matched to the tail above
  it), the tail_06 and tail_07 heads, and an end point --end-mm short of the old tip along the old ring centroids
  radius: the ring's own radius at the start, easing to --r-mid-mm half way, then down to --r-end-mm, closed by a
  hemisphere of that radius
  each vertex keeps its D-order along the line (D maps onto line length + cap meridian) and its angle round the line,
  then a few rounds of Laplacian relaxation re-projected onto the target tube even out the spacing

  env/run base python -m emma3d.asset.tail_tip_v49d --dump DUMP.npz --out NEW.npz
DUMP.npz from tail_dump (rest vertices, polygons, tail bone heads, per-vertex tail weights).
"""
from __future__ import annotations

import argparse

import numpy as np
import scipy.sparse as sp
from scipy.interpolate import CubicSpline
from scipy.sparse.csgraph import dijkstra


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dump', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--start-mm', type=float, default=100.0)
    ap.add_argument('--blend-mm', type=float, default=32.0)
    ap.add_argument('--r-mid-mm', type=float, default=14.0)
    ap.add_argument('--r-end-mm', type=float, default=6.0)
    ap.add_argument('--end-mm', type=float, default=6.0)
    ap.add_argument('--relax', type=int, default=150)
    ap.add_argument('--dome-mm', type=float, default=25.0)
    ap.add_argument('--band-mm', type=float, default=50.0)
    ap.add_argument('--taubin', type=int, default=20)
    a = ap.parse_args()
    d = np.load(a.dump)
    V = d['rig_V'].copy(); W = d['Wt']; L = d['F_len']; FF = d['F_flat']; H = d['tail_heads']
    st = np.concatenate([[0], np.cumsum(L)])
    I, J = [], []
    for k in range(len(L)):
        f = FF[st[k]:st[k + 1]]
        I += list(f); J += list(np.roll(f, -1))
    I = np.array(I); J = np.array(J)
    G = sp.coo_matrix((np.linalg.norm(V[I] - V[J], axis=1), (I, J)), shape=(len(V), len(V))).tocsr()
    G = G.maximum(G.T)
    tw = W[:, :7].sum(1)
    base = np.flatnonzero((tw > 0.35) & (tw < 0.65) & (np.linalg.norm(V - H[0], axis=1) < 0.05))
    D = dijkstra(G, indices=base, min_only=True)
    s0 = a.start_mm / 1000
    tailv = np.flatnonzero(np.isfinite(D) & (tw > 0.3))
    Dmax = D[tailv].max()
    reg = tailv[D[tailv] >= s0 - 1e-9]
    # sanity: every region vertex is a tail vertex well away from the body
    def ring(d0, w=0.005):
        m = tailv[(D[tailv] >= d0) & (D[tailv] < d0 + w)]
        return V[m].mean(0), m
    # old axis: ring centroids smoothed along D (single oblique rings sit off the axis on a bent tube)
    from scipy.ndimage import gaussian_filter1d
    dd_ = np.arange(0.02, s0 + 0.0001, 0.0025)
    cc_ = np.array([ring(x, 0.01)[0] for x in dd_])
    cc_ = np.column_stack([gaussian_filter1d(cc_[:, i], 4, mode='nearest') for i in range(3)])
    c0 = cc_[-7]; c_up = cc_[-15]                          # axis point ~15 mm before the region, tangent from 20 mm further up
    m0 = tailv[(D[tailv] >= s0 - 0.02) & (D[tailv] < s0 - 0.01)]
    c_old = [ring(x)[0] for x in np.arange(s0, Dmax - 0.01, 0.005)]
    tip_old = V[tailv[np.argmax(D[tailv])]]
    t_end_dir = (tip_old - c_old[-3]); t_end_dir /= np.linalg.norm(t_end_dir)
    r_end = a.r_end_mm / 1000
    p_end = tip_old - t_end_dir * (a.end_mm / 1000 + r_end)   # cap centre: the rounded end lands end-mm inside the old tip
    ctrl = np.array([c0] + [h for h in H[4:7] if np.linalg.norm(h - c0) > 0.008] + [p_end])
    # chord-length parameters, start tangent from the tail above
    u = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(ctrl, axis=0), axis=1))])
    t0 = (c0 - c_up); t0 = t0 / np.linalg.norm(t0) * (u[1] - u[0])
    cs = CubicSpline(u, ctrl, bc_type=((1, t0), 'not-a-knot'))
    uu = np.linspace(0, u[-1], 400); C = cs(uu)
    seg = np.linalg.norm(np.diff(C, axis=0), axis=1); arc = np.concatenate([[0], np.cumsum(seg)]); Lc = arc[-1]
    T = np.gradient(C, axis=0); T /= np.linalg.norm(T, axis=1)[:, None]
    r0 = float(np.linalg.norm(V[m0] - c0, axis=1).mean())
    r_mid = a.r_mid_mm / 1000
    def rad(s):
        s = np.asarray(s)
        k = Lc * 0.5
        return np.where(s < k, r0 + (r_mid - r0) * ss(0, k, s), r_mid + (r_end - r_mid) * np.clip((s - k) / (Lc - k), 0, 1) ** 1.2)
    def at(s):
        i = np.clip(np.searchsorted(arc, s), 1, len(arc) - 1)
        f = ((s - arc[i - 1]) / np.maximum(arc[i] - arc[i - 1], 1e-12))[..., None]
        c = C[i - 1] * (1 - f) + C[i] * f; t = T[i - 1] * (1 - f) + T[i] * f
        return c, t / np.linalg.norm(t, axis=-1, keepdims=True)
    cap = r_end * np.pi / 2
    def place(p, uparam):
        """Target point for unrolled length uparam (0 .. Lc + cap) and the angle of p round the line."""
        s = np.minimum(uparam, Lc)
        c, t = at(s)
        rv = p - c; rv -= (rv * t).sum(-1, keepdims=True) * t
        n = np.linalg.norm(rv, axis=-1, keepdims=True); rv = rv / np.maximum(n, 1e-9)
        th = np.clip((uparam - Lc) / r_end, 0, np.pi / 2)[..., None]
        r = rad(s)[..., None]
        on_tube = c + r * rv
        on_cap = c + r_end * (np.cos(th) * rv + np.sin(th) * t)
        return np.where((uparam > Lc)[..., None], on_cap, on_tube)
    def project(p):
        """Closest point of the target surface (tube + end cap) for points near it."""
        dd = np.linalg.norm(p[:, None, :] - C[None, ::4, :], axis=2)
        j = dd.argmin(1) * 4
        s = arc[np.clip(j, 0, len(arc) - 1)]
        for _ in range(3):           # refine along the tangent
            c, t = at(s); s = np.clip(s + ((p - c) * t).sum(1), 0, Lc)
        c, t = at(s)
        beyond = ((p - C[-1]) * T[-1]).sum(1) > 0
        rv = p - c; rv -= (rv * t).sum(1, keepdims=True) * t
        rv /= np.maximum(np.linalg.norm(rv, axis=1, keepdims=True), 1e-9)
        q = c + rad(s)[:, None] * rv
        e = p - C[-1]; e /= np.maximum(np.linalg.norm(e, axis=1, keepdims=True), 1e-9)
        q[beyond] = C[-1] + r_end * e[beyond]
        return q
    def normal(p):
        q = project(p)
        dd = np.linalg.norm(q[:, None, :] - C[None, ::4, :], axis=2); s = arc[np.clip(dd.argmin(1) * 4, 0, len(arc) - 1)]
        for _ in range(3):
            c, t = at(s); s = np.clip(s + ((q - c) * t).sum(1), 0, Lc)
        c, t = at(s)
        beyond = ((q - C[-1]) * T[-1]).sum(1) > 0
        n = q - c; n[beyond] = q[beyond] - C[-1]
        return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    w = ss(s0, s0 + a.blend_mm / 1000, D[reg])
    # D -> unrolled length: the old rounded end (last --dome-mm of D) becomes the new hemisphere, the rest the tube
    Dd = Dmax - a.dome_mm / 1000
    U = np.where(D[reg] < Dd, (D[reg] - s0) / (Dd - s0) * Lc, Lc + (D[reg] - Dd) / (Dmax - Dd) * cap)
    tgt = place(V[reg], U)
    new = V.copy()
    new[reg] = V[reg] + w[:, None] * (tgt - V[reg])
    # relaxation on the target tube, the ramp vertices held toward their old place by their ramp weight
    full = reg[w > 0.999]
    pos = {v: i for i, v in enumerate(reg)}
    nb = [[] for _ in reg]
    for x, y in zip(I, J):
        if x in pos: nb[pos[x]].append(y)
        if y in pos: nb[pos[y]].append(x)
    nb = [np.unique(n) for n in nb]
    for it in range(a.relax):
        lap = np.array([new[n].mean(0) for n in nb])
        x = new[reg]; dl = lap - x
        nrm = normal(x)
        dl -= (dl * nrm).sum(1, keepdims=True) * nrm        # tangential only: no shrinking of the rounded end
        new[reg] = (1 - w[:, None]) * V[reg] + w[:, None] * project(x + 0.5 * dl)
    # Taubin smoothing over the ramp and the first of the tube (the old surface meets the new one there)
    band = reg[D[reg] < s0 + a.band_mm / 1000]
    bpos = {v: i for i, v in enumerate(band)}
    bnb = [nb[pos[v]] for v in band]
    for it in range(a.taubin):
        for lam in (0.5, -0.53):
            lap = np.array([new[n].mean(0) for n in bnb])
            new[band] += lam * (lap - new[band]) * ss(s0, s0 + 0.008, D[band])[:, None]
    move = np.linalg.norm(new - V, axis=1)
    print('region', len(reg), 'fully moved', len(full), 'Lc mm', round(Lc * 1000, 1), 'r0 mm', round(r0 * 1000, 1),
          'max move mm', round(move.max() * 1000, 1), 'moved >0.01mm', int((move > 1e-5).sum()),
          'outside region moved', int((move[np.setdiff1d(np.arange(len(V)), reg)] > 0).sum()))
    np.savez(a.out, V=new, region=reg, D=D, C=C, arc=arc, r=rad(arc), weight=w)


if __name__ == '__main__':
    main()
