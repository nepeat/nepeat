"""Neck v4 junction surface (base venv: numpy, scipy, skimage, open3d). See neck_v4.py.

f = (1 - w) f_old + w f_new, level 0.5, marching cubes:
  f_old  the old surface's occupancy (cut.npz), blurred by 1 voxel
  f_new  blurred (sigma_vox) union of: the old occupancy behind the shoulder plane or below the neck floor (chest, the
         forelegs' tops), the old occupancy of the head (H), and the column: the convex hull of both rims (column=hull) or an oval loft between them (column=loft, see loft())
  w      0 at every rim plane, smoothstep to 1 over blend_m into the junction, so the new surface leaves B and H exactly
         where they end and turns smoothly into the column.
  env/run base python -m emma3d.asset.neck_v4_solid --work DIR    -> DIR/junction_raw.ply (canonical metres)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def side(P, pl):
    return (P - np.array(pl['point'])) @ np.array(pl['normal'])


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def hull_column(c, V, F, tl, z, Gf, shape, floor):
    from scipy.spatial import Delaunay
    pts = np.concatenate([V[z['rim_b']], V[z['rim_h']]])
    pts = pts[side(pts, c['Pz']) < -0.002]
    if floor:
        pts = pts[side(pts, floor) < 0]
        jv = V[np.unique(F[tl == 2])]
        pts = np.concatenate([pts, jv[(np.abs(side(jv, floor)) < 0.003) & (side(jv, c['Pz']) < -0.01)]])
    hull = (Delaunay(pts).find_simplex(Gf) >= 0).reshape(shape)
    if floor:
        hull &= side(Gf, floor).reshape(shape) < 0
    return hull


def loft(c, V, F, tl, z, Gf, shape, floor, info):
    """The neck column as a lofted oval: a straight spine from the head rim's centre to the body rim's centre, sections
    super-ellipses (exponent loft_p) whose half-width, half-height and centre ease (smoothstep) from the head rim's
    to the body rim's; past either end the end section continues (loft_ext) so the blend has something to meet."""
    rb = V[z['rim_b']]; rb = rb[side(rb, c['Pz']) < -0.002]
    if floor:
        rb = rb[side(rb, floor) < 0]
        jv = V[np.unique(F[tl == 2])]
        rb = np.concatenate([rb, jv[(np.abs(side(jv, floor)) < 0.003) & (side(jv, c['Pz']) < -0.01)]])
    rh = V[z['rim_h']]
    if c.get('loft_head_ph_only', False):        # the head section from the skull-base ring only (not the jaw rim)
        rh = rh[np.abs(side(rh, c['Ph'])) < 0.002]
    ch, cb = rh.mean(0), rb.mean(0)
    d = cb - ch; L = np.linalg.norm(d); d /= L
    ex = np.array([1.0, 0, 0]) - d[0] * d; ex /= np.linalg.norm(ex)
    ey = np.cross(d, ex)
    if ey[2] < 0:
        ey = -ey
    def frame(P):
        t = (P - ch) @ d / L
        q = P - ch - np.outer(t * L, d)
        return t, q @ ex, q @ ey
    def section(P):
        _, u, v = frame(P)
        return np.array([(u.max() + u.min()) / 2, (u.max() - u.min()) / 2, (v.max() + v.min()) / 2, (v.max() - v.min()) / 2])
    sh_, sb_ = section(rh), section(rb)
    grow = float(c.get('loft_grow', 1.0))
    sh_[[1, 3]] *= grow; sb_[[1, 3]] *= grow
    t, u, v = frame(Gf)
    ext = c.get('loft_ext', [0.1, 0.25])
    s = smoothstep(0.0, 1.0, t)[:, None]
    S = (1 - s) * sh_ + s * sb_
    p = float(c.get('loft_p', 2.0))
    inside = (np.abs((u - S[:, 0]) / S[:, 1]) ** p + np.abs((v - S[:, 2]) / S[:, 3]) ** p) <= 1.0
    inside &= (t > -ext[0]) & (t < 1 + ext[1])
    out = inside.reshape(shape)
    info['_below'] = ((v - S[:, 2]) < 0).reshape(shape)
    if floor:
        out &= side(Gf, floor).reshape(shape) < 0
    info['loft'] = dict(head=dict(zip(('u0', 'half_w', 'v0', 'half_h'), np.round(sh_, 4).tolist())),
                        body=dict(zip(('u0', 'half_w', 'v0', 'half_h'), np.round(sb_, 4).tolist())),
                        spine_m=round(float(L), 4), vox=int(out.sum()))
    return out


def _angle_bins(P, c0, ex, ey, n):
    """Per angle bin round c0 (in the ex-ey plane) the index of the outermost point; empty bins filled from neighbours."""
    u, v = (P - c0) @ ex, (P - c0) @ ey
    th = np.arctan2(v, u); r = np.hypot(u, v)
    b = ((th + np.pi) / (2 * np.pi) * n).astype(int) % n
    idx = np.full(n, -1)
    for k in range(n):
        m = np.flatnonzero(b == k)
        if len(m):
            idx[k] = m[np.argmax(r[m])]
    have = np.flatnonzero(idx >= 0)
    for k in np.flatnonzero(idx < 0):             # nearest filled bin (periodic)
        d = np.minimum(np.abs(have - k), n - np.abs(have - k))
        idx[k] = idx[have[np.argmin(d)]]
    return idx


def hermite(c, work, V, F, tl, z, Gf, shape, floor, info):
    """The neck column as a Hermite tube from the head's cut ring to the body's opening: per angle round each end (in
    the head cut plane and in the shoulder plane, x and 'up' matched), a cubic whose start tangent continues the head
    surface past its ring (head_ring.npz T, from graft_v4.py) and whose end tangent runs into the body along its own
    surface (body mesh vertices just behind the shoulder plane; up out of the chest along the neck floor), so the
    column is tangent-continuous with the head at the ring by construction."""
    from scipy.spatial import cKDTree
    H = np.load(work / c['hermite_ring'])
    Rh, Th = H['R'], H['T']
    nh = np.array(H['n'], float)
    # body end: the shoulder rim above the neck floor + the chest's section on the neck floor (as loft())
    rb = V[z['rim_b']]; rb = rb[side(rb, c['Pz']) < -0.002]
    tb = []
    BV = np.load(work / c.get('hermite_body_mesh', 'body_occ.npz'))['V']
    sbv = side(BV, c['Pb'])
    beh = BV[(sbv > 0.003) & (sbv < 0.012)]
    kd = cKDTree(beh)
    if floor:
        rb = rb[side(rb, floor) < 0]
    for p in rb:
        ii = kd.query_ball_point(p, 0.010)
        t = p - beh[ii].mean(0) if ii else -np.array(c['Pb']['normal'])
        tb.append(t / np.linalg.norm(t))
    tb = np.array(tb).reshape(-1, 3)
    # (the chest's section on the neck floor is not part of the tube's end: the throat in front of it is the hull's)
    n = int(c.get('hermite_n', 144))
    ex = np.array([1.0, 0, 0])
    def up(nrm):
        u = np.array([0.0, -nrm[2], nrm[1]]); return u if u[2] > 0 else -u
    ih = _angle_bins(Rh, Rh.mean(0), ex, up(nh), n)
    nb = np.array(c['Pb']['normal'])
    ib = _angle_bins(rb, rb.mean(0), ex, up(nb), n)
    A, TA, B, TB = Rh[ih], Th[ih], rb[ib], -tb[ib]
    # smooth the end tangents round the ring a little
    for _ in range(4):
        TA = 0.5 * TA + 0.25 * (np.roll(TA, 1, 0) + np.roll(TA, -1, 0))
        TB = 0.5 * TB + 0.25 * (np.roll(TB, 1, 0) + np.roll(TB, -1, 0))
    TA /= np.linalg.norm(TA, axis=1, keepdims=True); TB /= np.linalg.norm(TB, axis=1, keepdims=True)
    L = np.linalg.norm(B - A, axis=1, keepdims=True) * float(c.get('hermite_tension', 1.0))
    K = int(c.get('hermite_k', 48))
    t = np.linspace(0, 1, K)[:, None, None]
    h00, h10, h01, h11 = 2 * t**3 - 3 * t**2 + 1, t**3 - 2 * t**2 + t, -2 * t**3 + 3 * t**2, t**3 - t**2
    P = h00 * A + h10 * (L * TA) + h01 * B + h11 * (L * TB)            # (K, n, 3)
    pre = A - TA * 0.003; post = B + TB * 0.006                        # overlap into the head and the body
    P = np.concatenate([pre[None], P, post[None]])
    K = len(P)
    Vt = np.concatenate([P.reshape(-1, 3), P[0].mean(0)[None], P[-1].mean(0)[None]])
    Ft = []
    for k in range(K - 1):
        for i in range(n):
            j = (i + 1) % n
            Ft += [[k * n + i, k * n + j, (k + 1) * n + j], [k * n + i, (k + 1) * n + j, (k + 1) * n + i]]
    c0, c1 = K * n, K * n + 1
    for i in range(n):
        j = (i + 1) % n
        Ft += [[c0, j, i], [c1, (K - 1) * n + i, (K - 1) * n + j]]
    Ft = np.array(Ft)
    import trimesh
    trimesh.Trimesh(Vt, Ft, process=False).export(work / 'hermite_tube.ply')
    occ = occupancy(Vt, Ft, Gf, shape, False)
    if floor:
        occ &= side(Gf, floor).reshape(shape) < 0.004
    info['hermite'] = dict(n=n, k=K, body_pts=int(len(rb)), head_pts=int(len(Rh)), len_m=[float(L.min()), float(np.median(L)), float(L.max())],
                           vox=int(occ.sum()))
    return occ


def occupancy(V, F, Gf, shape, components):
    """Inside test of the grid points against the mesh; components=True: each connected piece on its own, OR'ed (closed
    pieces that overlap would cancel in one parity test)."""
    import open3d as o3d
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    parts = [F]
    if components:
        n = len(V)
        A = coo_matrix((np.ones(F.size), (np.repeat(F[:, 0], 3), F.ravel())), shape=(n, n))
        _, lab = connected_components(A, directed=False)
        fl = lab[F[:, 0]]
        parts = [F[fl == k] for k in np.unique(fl) if (fl == k).sum() >= 4]
    occ = np.zeros(len(Gf), bool)
    for Fk in parts:
        sc = o3d.t.geometry.RaycastingScene()
        sc.add_triangles(o3d.core.Tensor(V.astype(np.float32)), o3d.core.Tensor(Fk.astype(np.uint32)))
        occ |= sc.compute_occupancy(o3d.core.Tensor(Gf.astype(np.float32)), nsamples=3).numpy() > 0.5
    return occ.reshape(shape)


def main():
    import open3d as o3d
    import trimesh
    from scipy import ndimage
    from scipy.spatial import Delaunay
    from skimage.measure import marching_cubes
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True)
    a = ap.parse_args()
    work = Path(a.work)
    c = json.loads((work / 'neck_planes.json').read_text())
    z = np.load(work / 'cut.npz')
    V, F, tl = z['V'], z['F'], z['tri_label']
    h = float(c['h'])
    J = V[np.unique(F[tl == 2])]
    lo, hi = J.min(0) - 0.02, J.max(0) + 0.02
    shape = np.ceil((hi - lo) / h).astype(int) + 1
    G = np.stack(np.meshgrid(*[lo[i] + h * np.arange(shape[i]) for i in range(3)], indexing='ij'), -1)
    Gf = G.reshape(-1, 3)
    if c.get('occ_sources'):
        # the inside is the union of closed source meshes (each minus its clip region: the points on the negative side
        # of all its clip planes), instead of the cut mesh itself (a grafted head is a separate closed piece and the
        # body around it an open one; overlapping closed pieces would cancel in one parity test)
        # f_old fades the clipped part out over fade_m instead of cutting it (a hard cut leaves a wall in the old surface)
        occ = np.zeros(shape, bool)
        f_old = np.zeros(shape, np.float32)
        for s_ in c['occ_sources']:
            X = np.load(work / s_['npz'])
            o_ = occupancy(X['V'], X['F'], Gf, shape, True)
            fo = ndimage.gaussian_filter(o_.astype(np.float32), float(c.get('sigma_old_vox', 1.5)))
            if s_.get('clip'):
                sd = [side(Gf, pl).reshape(shape) for pl in s_['clip']]
                o_ &= ~np.all([d < 0 for d in sd], axis=0)
                fm = float(s_.get('fade_m', 0.008))
                fo *= np.max([smoothstep(-fm, 0.0, d) for d in sd], axis=0)
            occ |= o_
            f_old = np.maximum(f_old, fo)
    else:
        occ = occupancy(V, F, Gf, shape, False)
        f_old = ndimage.gaussian_filter(occ.astype(np.float32), float(c.get('sigma_old_vox', 1.5)))
    sb, sz, sh, sj = (side(Gf, c[k]).reshape(shape) for k in ('Pb', 'Pz', 'Ph', 'Pj'))
    near = (np.linalg.norm(Gf - np.array(c['head_centre']), axis=1) < c['head_radius']).reshape(shape)
    Hreg = (sh < 0) & (sj < 0) & near
    floor = c.get('neck_floor')
    keep_body = (sb >= 0) | (sz >= 0)
    if floor:
        keep_body |= side(Gf, floor).reshape(shape) >= 0
    U = (occ & keep_body) | (occ & Hreg)
    info = {}
    if c.get('column', 'hull') == 'hermite':
        U |= hermite(c, work, V, F, tl, z, Gf, shape, floor, info) & ~Hreg
        loft(c, V, F, tl, z, Gf, shape, floor, info)
        below = info.pop('_below'); info.pop('loft', None)
        if c.get('hull_below_jaw', False):         # the throat: the hull of the rims under the jaw plane
            U |= hull_column(c, V, F, tl, z, Gf, shape, floor) & ~Hreg & (sj > 0)
        elif c.get('hull_below_spine', False):
            U |= hull_column(c, V, F, tl, z, Gf, shape, floor) & ~Hreg & below
    elif c.get('column', 'hull') == 'loft':
        U |= loft(c, V, F, tl, z, Gf, shape, floor, info) & ~Hreg
        below = info.pop('_below')
        if c.get('hull_union', False):               # the hull keeps the shoulders and chest sides; the oval rounds it
            U |= hull_column(c, V, F, tl, z, Gf, shape, floor) & ~Hreg
        elif c.get('hull_below_spine', False):       # the hull only under the spine (throat, chest sides)
            U |= hull_column(c, V, F, tl, z, Gf, shape, floor) & ~Hreg & below
    elif c.get('hull', True):
        pts = np.concatenate([V[z['rim_b']], V[z['rim_h']]])
        pts = pts[side(pts, c['Pz']) < -0.002] if len(pts) else pts      # leg-top rims are not part of the column
        if floor:
            pts = pts[side(pts, floor) < 0]                                # nor the chest below the neck floor
            jv = V[np.unique(F[tl == 2])]                                  # + the chest's section at the floor: no ledge
            pts = np.concatenate([pts, jv[(np.abs(side(jv, floor)) < 0.003) & (side(jv, c['Pz']) < -0.01)]])
        hull = (Delaunay(pts).find_simplex(Gf) >= 0).reshape(shape)
        if floor:
            hull &= side(Gf, floor).reshape(shape) < 0
        info['hull_vox'] = int(hull.sum())
        info['hull_outside_head_in_H'] = int((hull & Hreg & ~occ).sum())
        U |= hull & ~Hreg
    if c.get('close_vox', 0):                  # small gaps between the column, the throat hull and the head: closed
        k = int(c['close_vox'])
        Uc = ndimage.binary_closing(np.pad(U, k), structure=ndimage.generate_binary_structure(3, 1), iterations=k)[k:-k, k:-k, k:-k]
        U |= Uc & ~Hreg
    f_new = ndimage.gaussian_filter(U.astype(np.float32), float(c['sigma_vox']))
    bm = float(c['blend_m'])
    bb = float(c.get('blend_body_m', bm))
    bh, bj = float(c.get('blend_head_m', bm)), float(c.get('blend_jaw_m', bm))
    w = (smoothstep(0.0, bb, -sb) * smoothstep(0.0, bm, -sz)
         * np.where(near | (not c.get('blend_near', True)), np.maximum(smoothstep(0.0, bh, sh), smoothstep(0.0, bj, sj)), 1.0))
    f = (1 - w) * f_old + w * f_new
    if c.get('debug_fields'):
        np.savez_compressed(work / 'fields.npz', f_old=f_old.astype(np.float16), f_new=f_new.astype(np.float16),
                            w=w.astype(np.float16), occ=occ, U=U, lo=lo, h=h)
    vv, ff, _, _ = marching_cubes(f, 0.5, step_size=int(c['step']))
    vv = vv * h + lo
    m = trimesh.Trimesh(vv, ff[:, ::-1], process=True)
    m.export(work / 'junction_raw.ply')
    info.pop('_below', None)
    info.update(grid=shape.tolist(), verts=len(m.vertices), faces=len(m.faces), watertight=bool(m.is_watertight))
    (work / 'solid.json').write_text(json.dumps(info, indent=1))
    print('SOLID', json.dumps(info))


if __name__ == '__main__':
    main()
