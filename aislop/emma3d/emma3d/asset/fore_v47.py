"""NOT APPLIED in v4.7 (unfinished: lifting the web to a flat chest floor leaves a hammock and fans between the legs,
and the right paw can turn inside out). v4.7 forelegs: the armpit web carved and the forepaws re-lofted, as rest-mesh vertex moves (order, UVs and skin
weights unchanged), designed in the four-square stand and carried back to rest through each vertex's blended skinning.

  env/run base python -m emma3d.asset.fore_v47 --dump STAND_DUMP.npz --out D.npz

STAND_DUMP: rest_io dump --pose stand of the poses blend (rest V, F, W, groups, bone heads, stand pose_R / pose_t).
Per foreleg, in the stand: the skin of the forearm family (elbow + wrist + front_paw weight) below the elbow is pulled
onto a target leg: an elliptic column (--side-mm deep, --front-mm wide) running straight from the elbow down to the paw,
and a compact paw (--paw-len x --paw-wid mm, --paw-h mm high, flat sole on the floor) under the wrist; a sheet of
leg skin hanging off toward the chest (the armpit web) lands on the column, the forward toe hook on the paw. The pull
fades in from --fade-top below the elbow, then a few Laplacian passes re-projected onto the target spread the skin.
Each moved posed point p' goes back to rest as R_v^-1 (p' - t_v) with the vertex's blended skinning (R_v, t_v), so
the stand shows exactly the target shape.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import scipy.sparse as sp

from emma3d.asset.v46_fit import laplacian, ss


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dump', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--side-mm', type=float, default=29.0); ap.add_argument('--front-mm', type=float, default=31.0)
    ap.add_argument('--paw-len', type=float, default=45.0); ap.add_argument('--paw-wid', type=float, default=44.0)
    ap.add_argument('--paw-h', type=float, default=34.0, help='paw dome height above the floor (sole to top)')
    ap.add_argument('--fade-top', type=float, nargs=2, default=(0.008, 0.035), help='pull fades in from this far below the elbow (m)')
    ap.add_argument('--relax', type=int, default=20)
    ap.add_argument('--chest-floor', type=float, default=0.110, help='stand: lowest chest skin between and around the forelegs (m above the floor)')
    ap.add_argument('--catch-mm', type=float, default=12.0, help='skin this close to a leg column (beyond its radius) joins the leg')
    ap.add_argument('--sides', default='LR')
    a = ap.parse_args()
    z = dict(np.load(a.dump, allow_pickle=True))
    V, F, W = z['V'], z['F'], z['W'].astype(float)
    G = [str(g) for g in z['groups']]; bn = [str(b) for b in z['bone_names']]
    Wn = W / np.maximum(W.sum(1, keepdims=True), 1e-9)
    Rs = z['pose_R'][[bn.index(x) for x in G]]; ts = z['pose_t'][[bn.index(x) for x in G]]
    Rv = np.einsum('vk,kij->vij', Wn, Rs); Tv = Wn @ ts
    Vp = np.einsum('vij,vj->vi', Rv, V) + Tv
    fl = float(Vp[:, 2].min())
    ph = lambda b: z['pose_R'][bn.index(b)] @ z['bone_head'][bn.index(b)] + z['pose_t'][bn.index(b)]
    wf = {s: sum(W[:, G.index(f'{b}.{s}')] for b in ('elbow', 'wrist', 'front_paw')) for s in 'LR'}
    T = Vp.copy(); A = np.zeros(len(V)); rep = {'floor_m': fl}
    targets = {}; member = {}
    # both column axes first (each leg's catch zone stops halfway to the other)
    axes_o = {}
    for s in a.sides:
        E_, Wr_ = ph(f'elbow.{s}'), ph(f'wrist.{s}')
        zp_ = fl + a.paw_h * 1e-3
        axes_o[s] = (lambda P, E=E_, xc=Wr_[0], yc=Wr_[1] - 0.002, zp=zp_:
                     (E[0] + np.clip((E[2] - P[:, 2]) / max(E[2] - (zp - 0.005), 1e-6), 0, 1) * (xc - E[0]),
                      E[1] + np.clip((E[2] - P[:, 2]) / max(E[2] - (zp - 0.005), 1e-6), 0, 1) * (yc - E[1])))
    for s in a.sides:
        o = 'R' if s == 'L' else 'L'
        E, Wr = ph(f'elbow.{s}'), ph(f'wrist.{s}')
        xc, yc = Wr[0], Wr[1] - 0.002
        zp = fl + a.paw_h * 1e-3
        cp = np.array([xc, yc - 0.004, fl + 0.5 * a.paw_h * 1e-3])
        ax = np.array([a.paw_wid / 2, a.paw_len / 2, a.paw_h / 2]) * 1e-3
        af, al = a.side_mm / 2e3, a.front_mm / 2e3

        def axis(P, E=E, xc=xc, yc=yc, zp=zp):
            t = np.clip((E[2] - P[:, 2]) / max(E[2] - (zp - 0.005), 1e-6), 0, 1)
            return E[0] + t * (xc - E[0]), E[1] + t * (yc - E[1])

        def target(P, E=E, xc=xc, yc=yc, zp=zp, cp=cp, ax=ax, af=af, al=al, axis=axis):
            # column: horizontal ellipse about an axis from the elbow down to the paw centre, flaring a little into the
            # paw (pastern)
            cx, cy = axis(P)
            fl_ = 1 + 0.22 * ss(zp + 0.03, zp - 0.004, P[:, 2])
            dx, dy = P[:, 0] - cx, P[:, 1] - cy
            k = 1 / np.maximum(np.sqrt((dx / (al * fl_)) ** 2 + (dy / (af * fl_)) ** 2), 1e-9)
            col = np.stack([cx + dx * k, cy + dy * k, P[:, 2]], 1)
            # paw: ellipsoid about the paw centre, flat sole on the floor
            d = P - cp; kk = 1 / np.maximum(np.linalg.norm(d / ax, axis=1), 1e-9)
            paw = cp + d * kk[:, None]; paw[:, 2] = np.maximum(paw[:, 2], fl + 0.0005)
            b = ss(zp - 0.014, zp + 0.008, P[:, 2])[:, None]          # 0 = paw, 1 = column
            return b * col + (1 - b) * paw
        # the leg: forearm-family skin of this side, and any skin hanging below the chest floor within --catch-mm of the
        # column (the armpit web) or over the paw
        cx, cy = axis(Vp); dh = np.hypot(Vp[:, 0] - cx, Vp[:, 1] - cy)
        cx_o, cy_o = axes_o[o](Vp) if o in axes_o else (cx * 0 + 9, cy * 0 + 9)
        dh_o = np.hypot(Vp[:, 0] - cx_o, Vp[:, 1] - cy_o)
        low = Vp[:, 2] < a.chest_floor + fl
        near = low & (dh < max(al, af) + a.catch_mm * 1e-3) & (dh <= dh_o) & (np.abs(Vp[:, 1] - E[1]) < 0.06)
        mem = np.maximum(ss(0.25, 0.6, wf[s]) * (wf[s] >= wf[o]), near.astype(float))
        fade = ss(E[2] - a.fade_top[0], E[2] - a.fade_top[1], Vp[:, 2])
        w = mem * fade
        member[s] = mem > 0.5
        sel = w > 1e-3
        T[sel] = Vp[sel] + w[sel, None] * (target(Vp[sel]) - Vp[sel]); A = np.maximum(A, w)
        targets[s] = (target, w)
        rep[s] = dict(moved=int(sel.sum()), elbow=E.round(4).tolist(), wrist=Wr.round(4).tolist(), paw_centre=cp.round(4).tolist())
    # the chest floor: other skin hanging below --chest-floor around the forelegs (from the front of the chest to just
    # behind the elbows) is lifted to it
    Es = [ph(f'elbow.{s}') for s in 'LR']; yE = float(np.mean([e[1] for e in Es])); zE = float(np.mean([e[2] for e in Es]))
    zc = fl + a.chest_floor
    legm = np.zeros(len(V), bool)
    for s in member:
        legm |= member[s]
    hd = np.isin(np.argmax(W, 1), [G.index(n) for n in ('head', 'jaw', 'neck') if n in G])
    hind = np.isin(np.argmax(W, 1), [G.index(f'{b}.{s}') for b in ('hip', 'knee', 'hock', 'hind_paw') for s in 'LR'])
    lift = ~legm & ~hd & ~hind & (Vp[:, 2] < zc) & (A < 0.5)
    wl = lift * ss(yE + 0.05, yE + 0.025, Vp[:, 1])
    tl = Vp.copy(); tl[:, 2] = np.maximum(Vp[:, 2], zc)
    m = wl > 1e-3
    T[m] = Vp[m] + wl[m, None] * (tl[m] - Vp[m]); A = np.maximum(A, wl)
    rep['chest_floor_lifted'] = int(m.sum())
    LIFT = (wl, zc)
    # relax: uniform Laplacian on the moved region, re-projected onto the target by each vertex's pull
    L, E_ = laplacian(len(V), F)
    M = (sp.eye(len(V)) - L).tocsr()
    act = A > 1e-3
    for _ in range(a.relax):
        S = M @ T
        T[act] = 0.5 * T[act] + 0.5 * S[act]
        for s, (target, w) in targets.items():
            m = w > 1e-3
            T[m] = T[m] + w[m, None] * (target(T[m]) - T[m])
        wl, zc_ = LIFT; m = wl > 1e-3
        T[m, 2] = T[m, 2] + wl[m] * (np.maximum(T[m, 2], zc_) - T[m, 2])
        T[~act] = Vp[~act]
    Vn = np.einsum('vij,vj->vi', np.linalg.inv(Rv), T - Tv)
    D = Vn - V; D[~act] = 0
    np.savez(a.out, D=D)
    rep['max_move_mm'] = round(float(np.linalg.norm(D, axis=1).max() * 1000), 1); rep['verts_moved'] = int(act.sum())
    print('FORE', json.dumps(rep))


if __name__ == '__main__':
    main()
