"""v4.6 vertex moves on the published v4.5 rest (order and UVs unchanged), solved with sparse bi-Laplacian smoothing.

  env/run base python -m emma3d.asset.v46_fit throat --mesh M.npz --out D.npz      (M from rest_io.py dump)
      The ruff as ONE convex curve from just under the jaw to the chest: front-facing vertices of the throat and chest
      are pinned to a target front y_t(z) + k dx^2 (midline profile PROFILE, rounder to the sides), the head (headw = 1)
      and everything well behind the front stay, and the rest of the neck follows by a bi-Laplacian (smoothest) fill.
  env/run base python -m emma3d.asset.v46_fit legs --mesh M.npz --base D0.npz --out D.npz
      (see legs())
Apply with rest_io.py apply.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import spsolve

PROFILE = '0.193:-0.200,0.180:-0.208,0.165:-0.211,0.150:-0.210,0.135:-0.206,0.122:-0.199,0.112:-0.192'   # below 0.112 the chest floor is left to the fill


def laplacian(n, F):
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    E = np.unique(np.sort(E, 1), axis=0)
    A = sp.coo_matrix((np.ones(len(E) * 2), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(n, n)).tocsr()
    A.data[:] = 1.0
    deg = np.asarray(A.sum(1)).ravel()
    return sp.eye(n) - sp.diags(1 / np.maximum(deg, 1)) @ A, E


def vnormals(V, F):
    N = np.zeros_like(V); fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    for k in range(3):
        np.add.at(N, F[:, k], fn)
    return N / (np.linalg.norm(N, axis=1, keepdims=True) + 1e-12)


def smooth_fill(V, F, pinned, target, fixed, lam=1e3):
    """D (n,3) minimising |L D|^2 over the free vertices, D = target at pinned (soft, weight lam), D = 0 at fixed."""
    n = len(V)
    L, _ = laplacian(n, F)
    B = (L.T @ L).tocsr()
    free = ~fixed
    idx = np.flatnonzero(free); pos = -np.ones(n, int); pos[idx] = np.arange(len(idx))
    Bf = B[idx][:, idx]
    w = np.zeros(n); w[pinned] = lam
    M = Bf + sp.diags(w[idx])
    D = np.zeros((n, 3))
    for c in range(3):
        rhs = w[idx] * target[idx, c]
        D[idx, c] = spsolve(M.tocsc(), rhs)
    return D


def throat(a):
    z = np.load(a.mesh); V, F, hw = z['V'], z['F'], z['headw']
    N = vnormals(V, F)
    zp, yp = np.array([[float(t) for t in s.split(':')] for s in a.profile.split(',')]).T
    o = np.argsort(zp); zp, yp = zp[o], yp[o]
    xm = np.interp(V[:, 2], [0.12, 0.19], [0.0, 0.0197])
    dx = V[:, 0] - xm
    ytgt = np.interp(V[:, 2], zp, yp) + a.dx_k * dx ** 2
    head = (z['tile'] == 1) if 'tile' in z.files else hw > 0.99   # the head tile (headw saturates down the upper neck)
    # local front of the neck per (z, |dx|) bin from forward-facing, non-head vertices
    cand = (~head) & (N[:, 1] < -0.3) & (V[:, 1] < -0.06) & (V[:, 2] > zp[0] - 0.01) & (V[:, 2] < zp[-1] + 0.01)
    zb = np.round(V[:, 2] / 0.004).astype(int); xb = np.round(np.abs(dx) / 0.005).astype(int)
    key = zb * 1000 + xb
    front = np.full(len(V), np.nan)
    for k in np.unique(key[cand]):
        m = cand & (key == k)
        front[key == k] = V[m, 1].min()
    pin = cand & (np.abs(dx) < a.dx_pin) & (V[:, 2] >= zp[0]) & (V[:, 2] <= zp[-1]) & (N[:, 1] < -0.5) & (V[:, 1] < front + 0.006)
    region = (V[:, 1] < -0.04) & (V[:, 2] > zp[0] - 0.05) & (V[:, 2] < zp[-1] + 0.03) & (np.abs(dx) < 0.09)
    fixed = head | ~region | (V[:, 1] > np.where(np.isnan(front), np.inf, front) + a.L)
    fixed &= ~pin
    T = np.zeros_like(V); T[pin, 1] = ytgt[pin] - V[pin, 1]
    if a.debug:
        _, E = laplacian(len(V), F)
        nb = np.zeros(len(V), bool)
        for i, j in E:
            pass
        P = pin[E[:, 0]] & fixed[E[:, 1]] | pin[E[:, 1]] & fixed[E[:, 0]]
        q = np.unique(np.r_[E[P & fixed[E[:, 1]], 1], E[P & fixed[E[:, 0]], 0]])
        print('pinned-fixed edges', int(P.sum()), 'fixed nbrs', len(q), 'head', int(head[q].sum()), 'outregion', int((~region[q]).sum()), 'z', V[q, 2].round(3)[:20])
    D = smooth_fill(V, F, pin, T, fixed)
    D[:, 0] = 0; D[:, 2] = 0                                  # y only: the profile is a side-view correction
    rep = dict(pinned=int(pin.sum()), free=int((~fixed).sum()), max_back_mm=float(D[:, 1].max() * 1e3), max_fwd_mm=float(-D[:, 1].min() * 1e3))
    np.savez(a.out, D=D)
    print('THROAT46', json.dumps(rep))


def ss(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def leg_coords(z, side, sel_w=0.3, r_max=0.032):
    """Forearm vertices of one side in the stand-posed frame: t along elbow->wrist, angle theta from posed forward
    (-y, square to the posed forearm) toward the outside (her side), radius r; plus what is needed to go back."""
    V, W = z['V'], z['W']; g = list(z['groups']); bn = list(z['bone_names'])
    A = z['bone_head'][bn.index(f'elbow.{side}')]; B = z['bone_head'][bn.index(f'wrist.{side}')]
    Rb = z['pose_R'][bn.index(f'elbow.{side}')]
    ax = (B - A) / np.linalg.norm(B - A); Lg = np.linalg.norm(B - A)
    w = W[:, g.index(f'elbow.{side}')] + W[:, g.index(f'wrist.{side}')]
    t = (V - A) @ ax / Lg
    C = A + np.outer(t, B - A); o = V - C; r = np.linalg.norm(o, axis=1)
    # the mesh's own centreline (the SMAL joint line runs ~2 cm off the leg): per t slice, the median of the strongly
    # forearm-weighted vertices, smoothed along the leg
    core = (w > 0.6) & (t > -0.05) & (t < 1.05) & (r < 0.05)
    tb = np.linspace(-0.05, 1.05, 12); cen = np.zeros((len(tb), 3))
    for i, tt in enumerate(tb):
        m = core & (np.abs(t - tt) < 0.08)
        cen[i] = np.median(o[m], 0) if m.sum() > 5 else np.nan
    ok = ~np.isnan(cen[:, 0])
    for k in range(3):
        cen[:, k] = np.interp(tb, tb[ok], cen[ok, k])
    off = np.stack([np.interp(t, tb, cen[:, k]) for k in range(3)], 1)
    off -= np.outer(off @ ax, ax)
    o = o - off; r = np.linalg.norm(o, axis=1)
    sel = (w > sel_w) & (t > -0.05) & (t < 1.05) & (r < r_max)
    ap = Rb @ ax
    f = np.array([0, -1.0, 0]); f = f - (f @ ap) * ap; f /= np.linalg.norm(f)
    l = np.cross(ap, f); out = np.array([1.0 if side == 'L' else -1.0, 0, 0])
    if l @ out < 0:
        l = -l
    op = o @ Rb.T
    th = np.arctan2(op @ l, op @ f)
    return dict(sel=sel, t=t, r=r, th=th, o=o, op=op, f=f, l=l, Rb=Rb, w=w, A=A, B=B)


def _sqrtm2(M):
    w, U = np.linalg.eigh(M)
    return (U * np.sqrt(np.maximum(w, 1e-12))) @ U.T


def ot_map(S, T):
    """The symmetric (twist-free) linear map carrying a centred Gaussian of covariance S onto one of covariance T."""
    Th = _sqrtm2(T)
    return Th @ np.linalg.inv(_sqrtm2(Th @ S @ Th)) @ Th


def forearm_frame(z, side, step=0.006):
    V, W = z['V'], z['W']; g = list(z['groups']); bn = list(z['bone_names'])
    A = z['bone_head'][bn.index(f'elbow.{side}')]; B = z['bone_head'][bn.index(f'wrist.{side}')]
    Rb = z['pose_R'][bn.index(f'elbow.{side}')]
    w = W[:, g.index(f'elbow.{side}')] + W[:, g.index(f'wrist.{side}')]
    core = w > 0.7
    c = V[core].mean(0); a = np.linalg.svd(V[core] - c, full_matrices=False)[2][0]
    if a @ (B - A) < 0:
        a = -a
    ap = Rb @ a; f = np.array([0, -1.0, 0]); f -= (f @ ap) * ap; f /= np.linalg.norm(f)
    l = np.cross(ap, f)
    if l @ np.array([1.0 if side == 'L' else -1.0, 0, 0]) < 0:
        l = -l
    fr, lr = Rb.T @ f, Rb.T @ l                      # rest-space directions that are forward / outward in stand
    t = (V - c) @ a; P = V - c - np.outer(t, a)
    tA, tB = (A - c) @ a, (B - c) @ a
    tc = np.arange(tA, tB + step, step)
    cen = np.full((len(tc), 2), np.nan); S = np.full((len(tc), 2, 2), np.nan); ext = np.full((len(tc), 2), np.nan)
    Q = np.stack([P @ fr, P @ lr], 1)
    for i, tt in enumerate(tc):
        m = (w > 0.5) & (np.abs(t - tt) < step * 0.6) & (np.linalg.norm(P, axis=1) < 0.045)
        if m.sum() < 12:
            continue
        q = Q[m]; cen[i] = np.median(q, 0)
        d = q - cen[i]
        ev, E = np.linalg.eigh(np.cov(d.T))
        p = d @ E; hw = (np.percentile(p, 98, 0) - np.percentile(p, 2, 0)) / 2
        S[i] = (E * hw ** 2) @ E.T
        ext[i] = (np.percentile(d, 98, 0) - np.percentile(d, 2, 0))
    ok = ~np.isnan(cen[:, 0])
    for k in range(2):
        cen[:, k] = np.interp(tc, tc[ok], cen[ok, k])
        ext[:, k] = np.interp(tc, tc[ok], ext[ok, k])
    for j in range(2):
        for k in range(2):
            S[:, j, k] = np.interp(tc, tc[ok], S[ok, j, k])
    return dict(c=c, a=a, fr=fr, lr=lr, t=t, Q=Q, w=w, tA=tA, tB=tB, tc=tc, cen=cen, S=S, ext=ext)


def posed(z, V=None):
    """Stand-posed positions and each vertex's blended LBS rotation (to carry posed moves back to rest)."""
    V = z['V'] if V is None else V
    g = list(z['groups']); bn = list(z['bone_names']); W = z['W']
    Wn = W / np.maximum(W.sum(1, keepdims=True), 1e-9)
    Rs = z['pose_R'][[bn.index(x) for x in g]]; ts = z['pose_t'][[bn.index(x) for x in g]]
    Rv = np.einsum('vk,kij->vij', Wn, Rs)
    Vp = np.einsum('vij,vj->vi', Rv, V) + Wn @ ts
    return Vp, Rv


def forearm_sections(z, Vp, side, du=0.02):
    g = list(z['groups']); bn = list(z['bone_names']); W = z['W']
    ph = lambda n: z['pose_R'][bn.index(n)] @ z['bone_head'][bn.index(n)] + z['pose_t'][bn.index(n)]
    A, B = ph(f'elbow.{side}'), ph(f'wrist.{side}')
    Lg = np.linalg.norm(B - A); ax = (B - A) / Lg
    f = np.array([0, -1.0, 0]); f -= (f @ ax) * ax; f /= np.linalg.norm(f)
    l = np.cross(ax, f)
    if l @ np.array([1.0 if side == 'L' else -1.0, 0, 0]) < 0:
        l = -l
    w = W[:, g.index(f'elbow.{side}')] + W[:, g.index(f'wrist.{side}')]
    u = (Vp - A) @ ax / Lg; P = Vp - A - np.outer(u * Lg, ax); Q = np.stack([P @ f, P @ l], 1)
    uc = np.arange(0.2, 1.06, du); cen = np.full((len(uc), 2), np.nan); S = np.full((len(uc), 2, 2), np.nan); ext = np.full((len(uc), 2), np.nan)
    for i, uu in enumerate(uc):
        m = (w > 0.5) & (np.abs(u - uu) < du * 0.75) & (np.linalg.norm(Q, axis=1) < 0.035)
        if m.sum() < 10:
            continue
        q = Q[m]; lo, hi = np.percentile(q, 2, 0), np.percentile(q, 98, 0)
        cen[i] = (lo + hi) / 2; ext[i] = hi - lo
        d = q - cen[i]; E = np.linalg.eigh(np.cov(d.T))[1]
        p = d @ E; hw = (np.percentile(p, 98, 0) - np.percentile(p, 2, 0)) / 2
        S[i] = (E * hw ** 2) @ E.T
    ok = ~np.isnan(cen[:, 0])
    for k in range(2):
        cen[:, k] = np.interp(uc, uc[ok], cen[ok, k]); ext[:, k] = np.interp(uc, uc[ok], ext[ok, k])
    for j in range(2):
        for k in range(2):
            S[:, j, k] = np.interp(uc, uc[ok], S[ok, j, k])
    return dict(f=f, l=l, w=w, u=u, Q=Q, uc=uc, cen=cen, S=S, ext=ext)


def legs(a):
    z = np.load(a.mesh); V = z['V']; F = z['F']; g = list(z['groups']); W = z['W']
    D = np.load(a.base)['D'].copy() if a.base else np.zeros_like(V)
    Vp, Rv = posed(z, V + D)
    sec = {s: forearm_sections(z, Vp, s) for s in 'LR'}
    lat = np.convolve(np.pad(sec['L']['ext'][:, 1], 3, mode='edge'), np.ones(7) / 7, mode='valid')
    lat = np.maximum(lat, a.lat_min_mm * 1e-3)
    rep = {}
    Dp = np.zeros_like(V)
    for s in 'LR':
        c = sec[s]
        # taper: keep the elbow's own depth at u 0.3 and reach the measured forearm depth by u 0.55
        k = ss(0.3, 0.55, c['uc'])
        fw = np.sqrt(c['S'][:, 0, 0]) * 2 * (1 - k) + a.side_mm * 1e-3 * k
        la_ = np.sqrt(c['S'][:, 1, 1]) * 2 * (1 - k) + lat * k
        Ms = np.array([ot_map(S, np.diag([(x / 2) ** 2, (y / 2) ** 2])) for S, x, y in zip(c['S'], fw, la_)])
        beta = ss(0.2, 0.35, c['u']) * ss(1.02, 0.88, c['u']) * ss(0.3, 0.7, c['w']) * (np.linalg.norm(c['Q'], axis=1) < 0.045)
        sel = np.flatnonzero(beta > 1e-4); uu = np.clip(c['u'][sel], c['uc'][0], c['uc'][-1])
        cen = np.stack([np.interp(uu, c['uc'], c['cen'][:, k]) for k in range(2)], 1)
        M = np.stack([np.stack([np.interp(uu, c['uc'], Ms[:, j, k]) for k in range(2)], -1) for j in range(2)], -2)
        d = c['Q'][sel] - cen
        dq = beta[sel, None] * (np.einsum('nij,nj->ni', M, d) - d)
        Dp[sel] += np.outer(dq[:, 0], c['f']) + np.outer(dq[:, 1], c['l'])
        mid = np.argmin(np.abs(c['uc'] - 0.55))
        rep[s] = dict(mid_before_mm=(c['ext'][mid] * 1e3).round(1).tolist(), mid_target_mm=[a.side_mm, round(lat[mid] * 1e3, 1)],
                      verts=int(len(sel)), max_move_mm=round(float(np.abs(dq).max() * 1e3), 1))
    D += np.einsum('vji,vj->vi', Rv, Dp)           # posed move back to rest: Rv^T dp
    lap, E = laplacian(len(V), F)
    leg = np.zeros(len(V), bool)
    for s in 'LR':
        leg |= (W[:, [g.index(n) for n in (f'shoulder.{s}', f'elbow.{s}', f'wrist.{s}')]].sum(1) > 0.05)
    Avg = sp.eye(len(V)) - lap; idx = np.flatnonzero(leg); Dl = D - (np.load(a.base)['D'] if a.base else 0)
    for _ in range(a.relax):
        Dl[idx] = 0.5 * Dl[idx] + 0.5 * (Avg @ Dl)[idx]
    D = (np.load(a.base)['D'] if a.base else 0) + Dl
    Vp2, _ = posed(z, V + D); after = {s: forearm_sections(z, Vp2, s) for s in 'LR'}
    for s in 'LR':
        mid = np.argmin(np.abs(after[s]['uc'] - 0.55)); rep[s]['mid_after_mm'] = (after[s]['ext'][mid] * 1e3).round(1).tolist()
        rep[s]['profile_after_mm'] = {f'{u:.1f}': (after[s]['ext'][i] * 1e3).round(0).tolist() for i, u in enumerate(after[s]['uc']) if abs(u * 10 - round(u * 10)) < 1e-6}
    np.savez(a.out, D=D)
    print('LEGS46', json.dumps(rep))


def main():
    ap = argparse.ArgumentParser(); s = ap.add_subparsers(dest='cmd', required=True)
    t = s.add_parser('throat'); t.add_argument('--mesh', required=True); t.add_argument('--out', required=True)
    t.add_argument('--profile', default=PROFILE); t.add_argument('--dx-k', type=float, default=6.0)
    t.add_argument('--dx-pin', type=float, default=0.02); t.add_argument('--debug', action='store_true'); t.add_argument('--L', type=float, default=0.07)
    g = s.add_parser('legs'); g.add_argument('--mesh', required=True); g.add_argument('--base', default=None); g.add_argument('--out', required=True)
    g.add_argument('--side-mm', type=float, default=29.0); g.add_argument('--lat-min-mm', type=float, default=18.0); g.add_argument('--relax', type=int, default=6)
    a = ap.parse_args()
    throat(a) if a.cmd == 'throat' else legs(a)


if __name__ == '__main__':
    main()
