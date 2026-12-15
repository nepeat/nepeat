"""The v4 body coat (pure numpy; used by groom.py inside Blender when the params have a 'coat' block).

Envelope rule: the reconstructed body surface is the OUTER envelope of her fur (it was fitted to photographs of a furry
cat). So per vertex the coat has a length L and a depth D = depth_frac * L; the skin sinks by D (fur_shrink) and the
guides, rooted on the original surface and carried inward with the skin by Deform Curves on Surface, fill the layer
[skin, skin + D] back out to the original surface. Guides are combed to LIE in that layer: they leave the skin at a
root angle, bend into the flow, droop with gravity where asked, and are held between the surface and the envelope at
every step (nearest-vertex plane of the ORIGINAL surface), so the outer half of each strand lies along the envelope
like real lying fur; a lateral wave with a spatially coherent phase gives the locks their slight S.

Fields come from per-region defaults plus ordered rules (filters on normal / position), then are smoothed over the
mesh edges so borders are ramps, not lines.
"""
from __future__ import annotations

import numpy as np

UP = np.array([0., 0., 1.])
NOSE = np.array([0., -1., 0.])
KEYS = ('length', 'depth_frac', 'angle', 'tip_angle', 'droop', 'density', 'wave', 'cap', 'over')


def _where(V, N, w):
    m = np.ones(len(V), bool)
    ops = {'nx_abs_gt': lambda: np.abs(N[:, 0]) > w['nx_abs_gt'], 'nx_abs_lt': lambda: np.abs(N[:, 0]) < w['nx_abs_lt'],
           'nz_gt': lambda: N[:, 2] > w['nz_gt'], 'nz_lt': lambda: N[:, 2] < w['nz_lt'],
           'ny_gt': lambda: N[:, 1] > w['ny_gt'], 'ny_lt': lambda: N[:, 1] < w['ny_lt'],
           'z_gt': lambda: V[:, 2] > w['z_gt'], 'z_lt': lambda: V[:, 2] < w['z_lt'],
           'y_gt': lambda: V[:, 1] > w['y_gt'], 'y_lt': lambda: V[:, 1] < w['y_lt']}
    for k in w:
        m &= ops[k]()
    return m


def fields(V, N, vreg, names, C):
    """Per-vertex coat fields {key: (n,)} from C['regions'] defaults and C['rules'] (in order)."""
    R = C['regions']
    F = {k: np.zeros(len(V)) for k in KEYS}
    for i, nm in enumerate(names):
        r = R.get(nm)
        if r is None:
            continue
        m = vreg == i
        for k in KEYS:
            F[k][m] = r.get(k, C['defaults'].get(k, 0.0))
    for rule in C.get('rules', []):
        m = np.isin(vreg, [names.index(r) for r in rule['regions']]) & _where(V, N, rule.get('where', {}))
        for k, v in rule['set'].items():
            F[k][m] = v
        if 'ramp_z' in rule:     # multiply length by a linear ramp in z: [z0, z1, m0, m1]
            z0, z1, m0, m1 = rule['ramp_z']
            t = np.clip((V[:, 2] - z0) / (z1 - z0), 0, 1)
            F['length'][m] *= (m0 + (m1 - m0) * t)[m]
    return F


def body_flow(V, N, vreg, names, tail_tree, tail_ax):
    """Unit tangent flow per vertex for the body: nose -> tail along the back, down the flanks, forward-down on the
    chest bib, down-back on the belly, back-down on the britches, down the legs, toward the toes on the paws, along
    the tail (the plume's splay comes from the root angle)."""
    Rg = {k: i for i, k in enumerate(names)}
    sel = lambda *ks: np.isin(vreg, [Rg[k] for k in ks if k in Rg])[:, None]
    ss = lambda e0, e1, x: np.clip((x - e0) / (e1 - e0), 0, 1) ** 2 * (3 - 2 * np.clip((x - e0) / (e1 - e0), 0, 1))
    # back: tailward; the pull down the flanks only where the surface faces sideways (no parting along the spine)
    g = -NOSE[None] - 0.7 * ss(0.5, 0.95, np.abs(N[:, :1])) * UP[None]
    # chest bib: forward-down on the front, but where the chest region reaches over the top of the shoulders it
    # follows the back (a forward flow there met the back's tailward flow in a whorl at the withers)
    top = ss(0.0, 0.5, N[:, 2:3])
    g = np.where(sel('chest'), (1 - top) * (0.25 * NOSE[None] - UP[None]) + top * g, g)
    g = np.where(sel('belly'), -0.35 * NOSE[None] - UP[None], g)
    g = np.where(sel('britches'), -0.7 * NOSE[None] - UP[None], g)
    g = np.where(sel('leg'), -UP[None] + 0.15 * (-NOSE[None]) + 0 * g, g)
    g = np.where(sel('paw'), 0.8 * NOSE[None] - 0.6 * UP[None] + 0 * g, g)
    if tail_tree is not None:
        _, j = tail_tree.query(V)
        g = np.where(sel('tail'), tail_ax[j] - 0.3 * UP[None], g)
    g = g - (g * N).sum(1, keepdims=True) * N
    # where the wanted direction is (nearly) along the normal (front of the neck base, underside of the chest), it
    # has no tangent part and the flow was undefined: fall back to tailward-and-down (no stray forward hair)
    m = np.linalg.norm(g, axis=1, keepdims=True)
    fb = -NOSE[None] - 0.3 * UP[None]
    fb = fb - (fb * N).sum(1, keepdims=True) * N
    g = g + (1 - np.minimum(m / 0.5, 1.0)) * fb
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)


def phase_field(P, wavelength, seed=0):
    """Smooth pseudo-random phase (radians) over space, so neighbouring guides (and the children interpolated between
    them) wave together and a lock keeps one S."""
    r = np.random.default_rng(seed + 101)
    k = r.standard_normal((4, 3)); k /= np.linalg.norm(k, axis=1, keepdims=True); k *= 2 * np.pi / wavelength
    o = r.uniform(0, 2 * np.pi, 4)
    return np.pi * np.sin(P @ k.T + o).sum(1)


def comb_lying(P0, N0, G0, L, angle, droop, depth, wave, phase, npts, surf, over=0.15, floor_z=None, tip_angle=None,
               layer_v=None):
    """Guide polylines (n, npts, 3) that lie in the coat layer.

    P0, N0, G0: roots, normals, flow; L length; angle: root angle above the skin (radians), decays to 0 toward the tip;
    droop: gravity pull (0..1) growing along the strand; depth: coat depth (metres; the strand is held between the
    surface and depth * (1 + over * s^2)); wave: [amplitude m, wavelength m] lateral S along the lock.
    surf = (V, Nv, Gv, kdtree) of the ORIGINAL surface: the local plane and flow at each step come from it.
    layer_v: optional per-vertex coat layer (metres) of the surface UNDER each step: a lock that runs past its own patch
    (chest or belly hair lying down over the top of a leg) is held in the layer there, not in its root's deeper one."""
    V, Nv, Gv, tree = surf
    n = len(P0)
    out = np.empty((n, npts, 3)); out[:, 0] = P0
    seg = (L / (npts - 1))[:, None]
    nrm, g = N0.copy(), G0.copy()
    for k in range(1, npts):
        s = (k - 0.5) / (npts - 1)
        ta = 0.0 if tip_angle is None else tip_angle
        th = (ta + (angle - ta) * (1 - s) ** 1.5)[:, None]
        d = np.cos(th) * g + np.sin(th) * nrm - (droop * s)[:, None] * UP[None]
        dn = (d * nrm).sum(1)
        lo = dn < 0.0
        d[lo] -= nrm[lo] * dn[lo, None]
        d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-9)
        p = out[:, k - 1] + d * seg
        _, j = tree.query(p)
        nv = Nv[j]
        h = ((p - V[j]) * nv).sum(1)
        lim = depth if layer_v is None else np.minimum(depth, layer_v[j])
        hmax = lim * (1 + over * s * s)        # over: scalar or per strand (fringe allowance beyond the envelope)
        hmin = np.minimum(0.15 * lim, 0.0005) * min(1.0, 4 * s)
        p += nv * (np.clip(h, hmin, hmax) - h)[:, None]
        if floor_z is not None:
            p[:, 2] = np.maximum(p[:, 2], floor_z)
        dd = p - out[:, k - 1]
        out[:, k] = out[:, k - 1] + dd / np.maximum(np.linalg.norm(dd, axis=1, keepdims=True), 1e-12) * seg
        # the frame follows the surface under the strand
        nrm = nv
        gv = Gv[j]
        g = gv - (gv * nrm).sum(1, keepdims=True) * nrm
        g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    if wave is not None:
        amp, lam = wave
        b = np.cross(N0, G0); b /= np.maximum(np.linalg.norm(b, axis=1, keepdims=True), 1e-9)
        s = np.linspace(0, 1, npts)[None]
        off = amp[:, None] * s * np.sin(2 * np.pi * s * L[:, None] / lam[:, None] + phase[:, None])
        out += b[:, None] * off[..., None]
    return out


def strand_height(C, F):
    """Coat depth per vertex in metres (the skin sinks by this): depth_frac x length, capped later by thickness."""
    return F['depth_frac'] * F['length']
