"""v4.7 nape: the dorsal strip of the neck re-weighted as one smooth ramp from the withers to the occiput, so the skin
over the neck moves like a fur sleeve between the chest and the head instead of folding into a step behind the skull.

  env/run base python -m emma3d.asset.nape_v47 --dump RIG_DUMP.npz --out W.npz [--y0 -0.02 --y1 -0.095 --bones 3]

RIG_DUMP from rest_io dump (rest V, F, tile, W, groups, bone heads). Along the topline, t runs 0 at y0 (behind the
withers) to 1 at y1 (the occiput); the ramp R(t) goes from the vertex's own weights at t=0 through the neck bone
(--bones 3) to the head bone at t=1, smoothstepped. Each vertex takes a = dorsal(angle from up about the chest->head
joint line) * along(t) of the ramp; the head tile is not touched (rigid head). A few Laplacian passes inside the
band then soften the lateral edge. --ventral does the same on the underside (bib) with the bones' own order.
Write the result into a rig with rest_io weights.
"""
from __future__ import annotations

import argparse

import numpy as np

from emma3d.asset.v46_fit import laplacian, ss


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dump', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--y0', type=float, default=-0.02); ap.add_argument('--y1', type=float, default=-0.095)
    ap.add_argument('--bones', type=int, default=3, choices=[2, 3])
    ap.add_argument('--cos', nargs=2, type=float, default=(0.15, 0.55), help='dorsal factor: smoothstep of cos(angle from up)')
    ap.add_argument('--smooth', type=int, default=12)
    ap.add_argument('--ventral', action='store_true')
    a = ap.parse_args()
    d = np.load(a.dump, allow_pickle=True)
    V, F, W, tile = d['V'], d['F'], d['W'].astype(float).copy(), d['tile']
    G = [str(g) for g in d['groups']]; bn = [str(b) for b in d['bone_names']]; bh = d['bone_head']
    gi = {g: i for i, g in enumerate(G)}
    c0, c1 = bh[bn.index('chest')], bh[bn.index('head')]
    # axis point at each vertex's y on the chest->head joint line (clamped), direction from it in the x-z plane
    s = np.clip((V[:, 1] - c0[1]) / (c1[1] - c0[1]), -0.5, 1.5)
    C = c0 + s[:, None] * (c1 - c0)
    D = V - C; D[:, 1] = 0; D /= np.linalg.norm(D, axis=1, keepdims=True) + 1e-12
    up = D[:, 2] if not a.ventral else -D[:, 2]
    adors = ss(a.cos[0], a.cos[1], up)
    t = (a.y0 - V[:, 1]) / (a.y0 - a.y1)
    along = ss(-0.35, 0.0, t) * ss(1.45, 1.15, t)
    A = adors * along; A[tile == 1] = 0
    # ramp: start mixture = the band's own mean weights at t ~ 0 (dorsal part)
    band = (np.abs(V[:, 1] - a.y0) < 0.004) & (adors > 0.5)
    W0 = W[band].mean(0); W0 /= W0.sum()
    eN = np.zeros(len(G)); eN[gi['neck']] = 1; eH = np.zeros(len(G)); eH[gi['head']] = 1
    tc = np.clip(t, 0, 1)[:, None]
    if a.bones == 3:
        s1 = ss(0.0, 0.6, tc); s2 = ss(0.4, 1.0, tc)
        Rm = (1 - s1) * W0 + (s1 - s2) * eN + s2 * eH
    else:
        s2 = ss(0.0, 1.0, tc); Rm = (1 - s2) * W0 + s2 * eH
    Wn = (1 - A[:, None]) * W + A[:, None] * Rm
    # soften inside the band (dilated), head tile and far vertices fixed
    L, E = laplacian(len(V), F)
    nb = (A > 0.02)
    for _ in range(3):
        nb2 = nb.copy(); nb2[E[:, 0]] |= nb[E[:, 1]]; nb2[E[:, 1]] |= nb[E[:, 0]]; nb = nb2
    nb &= tile != 1
    Adj = (np.eye(1) if False else None)
    import scipy.sparse as sp
    Mx = (sp.eye(len(V)) - L).tocsr()
    for _ in range(a.smooth):
        Ws = Mx @ Wn
        Wn[nb] = 0.5 * Wn[nb] + 0.5 * Ws[nb]
    Wn = np.clip(Wn, 0, None); Wn /= Wn.sum(1, keepdims=True) + 1e-12
    np.savez(a.out, W=Wn.astype(np.float32), groups=np.array(G))
    ch = np.abs(Wn - W).sum(1)
    top = np.argsort(-ch)[:1]
    print('NAPE changed', int((ch > 0.05).sum()), 'verts, max L1', round(float(ch.max()), 3), 'band start', {G[k]: round(float(W0[k]), 2) for k in np.argsort(-W0)[:4]})


if __name__ == '__main__':
    main()
