"""Body corrections v4.4 -> v4.4b (Blender): vertex moves on the rest mesh (order, UVs, attributes kept), measured by
PAINT's body ruler (her head as the scale on 8 gallery photos, data/out/paint/head2/body_ruler.md):
  topline   raised by A(y) (0 at the neck base, +33 mm at the withers, +40 mm at mid-back, 0 at the tail root), each
            vertex by A(y) x smoothstep(belly line, topline, z) at its y, so the belly line stays and the flanks stretch;
  legs      lower fore- and hind legs slimmed front-to-back (across the leg axis in the side plane) to k_fore / k_hind
            of their depth, by the weight of the forearm / metacarpus (elbow, wrist bones) or shank / cannon (knee, hock)
            bones, the paws and the front-on width kept;
  tail      lengthened by tail_mult along its bone chain (each tail bone's segment scaled, its vertices carried);
  prow      (optional) the forechest under the neck pushed forward.
The same displacement moves the rig joints (spine and tail chain) so skinning bends where a spine would.

  env/blender emma3d/asset/body_v4.py -- --rest data/out/asset_v4/emma_rest_v44.blend --rig data/out/asset_v4/emma_rig_poses_v44.blend
      --out data/out/asset_v4/emma_rest_v44b.blend --work DIR
Writes OUT and DIR/displace.npz (V0 = v4.4 rest vertices, D = their moves), DIR/joints.json (new bone heads, canonical
metres, for reskin_v4.py --joints), DIR/body.json.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import numpy as np

from emma3d.asset import bl

FORE = {'L': ('elbow.L', 'wrist.L', 'front_paw.L'), 'R': ('elbow.R', 'wrist.R', 'front_paw.R')}
HIND = {'L': ('knee.L', 'hock.L', 'hind_paw.L'), 'R': ('knee.R', 'hock.R', 'hind_paw.R')}
TAIL = [f'tail_0{i}' for i in range(1, 8)]
LEGS = [b for d in (FORE, HIND) for t in d.values() for b in t] + ['shoulder.L', 'shoulder.R']


def ss(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def amp(y, a):
    """Topline raise (m) along the body: 0 at y_neck, a_w at y_withers, a_m at y_mid, 0 at y_tail."""
    y = np.asarray(y, float)
    up = a.a_withers * ss(a.y_neck, a.y_withers, y)
    mid = (a.a_mid - a.a_withers) * ss(a.y_withers, a.y_mid, y)
    down = 1 - ss(a.y_mid, a.y_tail, y)
    return (up + mid) * np.where(y > a.y_mid, down, 1.0)


def profile(V, torso, a, bins):
    """Belly line and topline (z) per y bin on the torso's midline, smoothed."""
    y0, y1 = a.y_neck - 0.05, a.y_tail + 0.05
    edges = np.linspace(y0, y1, bins + 1); yc = (edges[:-1] + edges[1:]) / 2
    lo, hi = np.full(bins, np.nan), np.full(bins, np.nan)
    xm = np.median(V[torso, 0])
    for i in range(bins):
        m = torso & (V[:, 1] >= edges[i]) & (V[:, 1] < edges[i + 1]) & (np.abs(V[:, 0] - xm) < 0.02)
        if m.sum() > 5:
            lo[i], hi[i] = V[m, 2].min(), V[m, 2].max()
    ok = ~np.isnan(lo)
    lo = np.interp(yc, yc[ok], lo[ok]); hi = np.interp(yc, yc[ok], hi[ok])
    k = np.ones(5) / 5
    lo = np.convolve(np.pad(lo, 2, mode='edge'), k, 'valid'); hi = np.convolve(np.pad(hi, 2, mode='edge'), k, 'valid')
    return yc, lo, hi


def seg_closest(P, A, B):
    d = B - A; t = np.clip(((P - A) @ d) / (d @ d), 0, 1)
    return A + t[:, None] * d, t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rest', required=True)
    ap.add_argument('--rig', required=True, help='a rig blend on the same vertex order (weights, bone heads)')
    ap.add_argument('--out', required=True)
    ap.add_argument('--work', required=True)
    ap.add_argument('--a-withers', type=float, default=0.033)
    ap.add_argument('--a-mid', type=float, default=0.040)
    ap.add_argument('--y-neck', type=float, default=-0.075)
    ap.add_argument('--y-withers', type=float, default=-0.028)
    ap.add_argument('--y-mid', type=float, default=0.060)
    ap.add_argument('--y-tail', type=float, default=0.165)
    ap.add_argument('--k-fore', type=float, default=0.80)
    ap.add_argument('--k-fore-r', type=float, default=1.0, help="her right foreleg: the v4.4 rest has it reaching forward as a flattened ribbon that the stand twists; slimming it thins the front-on width too")
    ap.add_argument('--k-hind', type=float, default=0.70)
    ap.add_argument('--tail-mult', type=float, default=1.12)
    ap.add_argument('--plume-mult', type=float, default=1.13)
    ap.add_argument('--prow-mm', type=float, default=0.0)
    ap.add_argument('--pose', default='stand', help='action in the --rig blend whose leg orientation defines side-on (empty: rest)')
    a = ap.parse_args(bl.args())
    work = Path(a.work); work.mkdir(parents=True, exist_ok=True)
    # weights + bone heads from the rig blend
    bpy.ops.wm.open_mainfile(filepath=a.rig)
    arm, rb = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    names = [g.name for g in rb.vertex_groups]
    W = np.zeros((len(rb.data.vertices), len(names)))
    for v in rb.data.vertices:
        for g in v.groups:
            W[v.index, g.group] = g.weight
    heads = {b.name: np.array(arm.matrix_world @ b.head_local) for b in arm.data.bones}
    # the side-on direction is taken in the display stand: each lower-leg bone's rest->stand rotation carries world +y
    # (square to the posed bone) back to rest, so the leg is slimmed in the direction a side photo of her standing sees
    Rst = {}
    if a.pose:
        ad = arm.animation_data or arm.animation_data_create()
        ad.action = bpy.data.actions[a.pose]
        if hasattr(ad, 'action_slot') and ad.action.slots:
            ad.action_slot = ad.action.slots[0]
        bpy.context.scene.frame_set(0); bpy.context.view_layer.update()
        Mw = np.array(arm.matrix_world)[:3, :3]
        for pb in arm.pose.bones:
            Rl = np.array((pb.matrix @ pb.bone.matrix_local.inverted()).to_3x3())
            Rst[pb.name] = Mw @ Rl @ Mw.T
        ad.action = None
    Vr = bl.verts(rb)
    ix = {n: i for i, n in enumerate(names)}
    wsum = lambda bs: W[:, [ix[b] for b in bs if b in ix]].sum(1)
    bpy.ops.wm.open_mainfile(filepath=a.rest)
    rest = bpy.data.objects['emma_rest']
    V0 = bl.verts(rest)
    assert len(V0) == len(Vr) and np.abs(V0 - Vr).max() < 1e-6, 'rig and rest vertex order differ'
    uv = np.empty(len(rest.data.loops) * 2); rest.data.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(rest.data.loops), int); rest.data.loops.foreach_get('vertex_index', lv)
    tile = np.zeros(len(V0), int); np.maximum.at(tile, lv, np.floor(uv[:, 0]).astype(int))
    D = np.zeros_like(V0)
    rep = {}
    # --- topline
    legw = wsum(LEGS); tailw = wsum(TAIL); headw = wsum(['head', 'jaw', 'ear.L', 'ear.R'])
    torso = (legw < 0.3) & (tailw < 0.3) & (headw < 0.3) & (tile != 1)
    yc, lo, hi = profile(V0, torso, a, 48)
    zb, zt = np.interp(V0[:, 1], yc, lo), np.interp(V0[:, 1], yc, hi)
    s = ss(zb, zt, V0[:, 2])
    A = amp(V0[:, 1], a)
    keep = 1 - np.clip(headw, 0, 1)                      # the head never moves
    D[:, 2] += A * s * keep
    rep['topline'] = dict(max_mm=float(D[:, 2].max() * 1e3), profile_y=yc.round(3).tolist(), belly=lo.round(3).tolist(), top=hi.round(3).tolist())
    def field(p):
        zb_, zt_ = np.interp(p[1], yc, lo), np.interp(p[1], yc, hi)
        return float(amp(p[1], a) * ss(zb_, zt_, p[2]))
    # --- legs: slim across the leg axis in the side plane
    legrep = {}
    for kind, d, k in (('fore', FORE, a.k_fore), ('hind', HIND, a.k_hind)):
        for sd, (b1, b2, b3) in d.items():
            k = a.k_fore_r if (kind == 'fore' and sd == 'R') else (a.k_fore if kind == 'fore' else a.k_hind)
            if k == 1.0:
                continue
            pts = [heads[b1], heads[b2], heads[b3]]
            w = wsum([b1, b2])
            sel = np.flatnonzero(w > 0.05)
            P = V0[sel] + D[sel]
            best = None
            for bn_, (A_, B_) in zip((b1, b2), ((pts[0], pts[1]), (pts[1], pts[2]))):
                c, _ = seg_closest(P, A_, B_)
                dd = np.linalg.norm(P - c, axis=1)
                ax = (B_ - A_) / np.linalg.norm(B_ - A_)
                Rb = Rst.get(bn_, np.eye(3))
                ap_ = Rb @ ax; yw = np.array([0, 1.0, 0]); yp = yw - (yw @ ap_) * ap_
                n = Rb.T @ (yp / np.linalg.norm(yp))
                if best is None:
                    best = (dd, c, np.tile(n, (len(P), 1)))
                else:
                    m = dd < best[0]
                    best[0][m] = dd[m]; best[1][m] = c[m]; best[2][m] = n
            _, C, N = best
            off = ((P - C) * N).sum(1)
            near = ss(0.045, 0.03, np.linalg.norm(P - C, axis=1))      # the leg itself, not the chest it joins
            f = 1 - (1 - k) * np.clip(w[sel], 0, 1) * near
            mid = (np.linalg.norm(P - (pts[0] + pts[1]) / 2, axis=1) < 0.012) if kind == 'fore' else (np.linalg.norm(P - pts[1], axis=1) < 0.015)
            D[sel] += N * (off * (f - 1))[:, None]
            legrep[f'{kind}.{sd}'] = dict(verts=int(len(sel)), depth_before_mm=float(np.ptp(off[mid]) * 1e3) if mid.any() else None,
                                          depth_after_mm=float(np.ptp((off * f)[mid]) * 1e3) if mid.any() else None)
    rep['legs'] = legrep
    # --- tail
    P = np.array([heads[b] for b in TAIL])
    tw = W[:, [ix[b] for b in TAIL]]
    tsel = np.flatnonzero(tw.sum(1) > 1e-3)
    t7 = np.flatnonzero(tw[:, -1] > 0.5)
    tipv = V0[t7][np.argmax(np.linalg.norm(V0[t7] - P[-1], axis=1))]       # the tail tip: farthest of tail_07's own
    chain = np.vstack([P, tipv])
    newc = chain.copy()
    for i in range(1, len(chain)):
        newc[i] = newc[i - 1] + a.tail_mult * (chain[i] - chain[i - 1])
    for j, b in enumerate(TAIL):
        A_, B_ = chain[j], chain[j + 1]
        u = (B_ - A_) / np.linalg.norm(B_ - A_)
        t = np.clip((V0[tsel] - A_) @ u, 0, np.linalg.norm(B_ - A_))
        disp = (newc[j] - chain[j]) + (a.tail_mult - 1) * t[:, None] * u
        D[tsel] += tw[tsel, j:j + 1] * disp
    if a.plume_mult != 1.0:                       # the plume thicker round its axis (tail_02 on; the root stays)
        Pt = V0[tsel]
        best_d, best_c = np.full(len(tsel), np.inf), np.zeros((len(tsel), 3))
        for j in range(1, len(chain) - 1):
            c, _ = seg_closest(Pt, chain[j], chain[j + 1]); dd = np.linalg.norm(Pt - c, axis=1)
            m = dd < best_d; best_d[m] = dd[m]; best_c[m] = c[m]
        wt = np.clip(tw[tsel, 1:].sum(1), 0, 1)
        D[tsel] += (a.plume_mult - 1) * wt[:, None] * (Pt - best_c)
    rep['tail'] = dict(plume_mult=a.plume_mult, length_before_mm=float(np.linalg.norm(np.diff(chain, axis=0), axis=1).sum() * 1e3),
                       length_after_mm=float(np.linalg.norm(np.diff(newc, axis=0), axis=1).sum() * 1e3))
    # --- prow: forechest under the neck forward (Gaussian bump on the chest front, midline)
    if a.prow_mm > 0:
        c0 = np.array([0.0, -0.13, 0.10])
        g = np.exp(-((V0[:, 0] / 0.045) ** 2 + ((V0[:, 2] - c0[2]) / 0.035) ** 2)) * (V0[:, 1] < -0.06)
        g *= (legw < 0.6) & (headw < 0.1)
        D[:, 1] -= a.prow_mm * 1e-3 * g
    # --- joints
    J = {}
    for b, h in heads.items():
        if b in TAIL:
            J[b] = newc[TAIL.index(b)].tolist()
        elif b in ('head', 'neck', 'jaw', 'ear.L', 'ear.R'):
            continue
        else:
            dz = field(h) if b not in LEGS else 0.0
            if abs(dz) > 1e-5:
                J[b] = (h + np.array([0, 0, dz])).tolist()
    rep['joints_moved_mm'] = {b: float(np.linalg.norm(np.array(J[b]) - heads[b]) * 1e3) for b in J}
    rest.data.vertices.foreach_set('co', (V0 + D).astype(np.float32).ravel()); rest.data.update()
    np.savez(work / 'displace.npz', V0=V0, D=D)
    (work / 'joints.json').write_text(json.dumps(J, indent=1))
    rep['moved_verts'] = int((np.linalg.norm(D, axis=1) > 1e-4).sum())
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=a.out)
    (work / 'body.json').write_text(json.dumps(rep, indent=1))
    print('BODY', json.dumps({k: v for k, v in rep.items() if k != 'topline'}), rep['topline']['max_mm'])


if __name__ == '__main__':
    main()
