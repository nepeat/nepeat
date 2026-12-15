"""Throat and chest prow on the grafted rest mesh (Blender; vertex moves only, order and UVs kept).

The graft's fill under the jaw leaves the throat as a wall straight down from the chin to the chest floor. Her side
photos (PAINT's body ruler, 3207 / 0652) show the throat set back under the jaw and an upright chest prow below it. This
pushes the front of the neck back (+y) to a target front profile y_t(z) (midline, canonical metres; rounder to the sides by
dx_k * dx^2), each vertex by p(z, x) * smoothstep over L behind the local front, so the push fades into the neck.
Head-weighted vertices (attribute headw) do not move; nothing moves above z_top or below z_bot.

  env/blender emma3d/asset/throat_v4.py -- --rest IN.blend --out OUT.blend [--report R.json]
v4.6 (on the published v4.5 rest; the ruff as one convex curve from under the jaw to the chest, 10 mm shadow line):
  env/blender emma3d/asset/throat_v4.py -- --rest emma_rest_v45.blend --out emma_rest_v46.blend --signed --profile V46
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import bpy
import numpy as np

from emma3d.asset import bl

PROFILE = '0.205:-0.240,0.192:-0.200,0.180:-0.183,0.165:-0.175,0.150:-0.182,0.137:-0.196,0.125:-0.204,0.110:-0.210'

# v4.6: convex (bulging forward) from 10 mm behind the chin down to the chest floor
PROFILE_V46 = '0.193:-0.200,0.180:-0.208,0.165:-0.211,0.150:-0.210,0.135:-0.206,0.120:-0.198,0.105:-0.185,0.095:-0.172'


def ss(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rest', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--report', default=None)
    ap.add_argument('--profile', default=PROFILE, help='z:y pairs, the target front at the midline')
    ap.add_argument('--dx-k', type=float, default=6.0)
    ap.add_argument('--dx-max', type=float, default=0.06)
    ap.add_argument('--L', type=float, default=0.08)
    ap.add_argument('--z-bot', type=float, default=0.085)
    ap.add_argument('--head-fade', type=float, default=0.012)
    ap.add_argument('--smooth', type=int, default=40)
    ap.add_argument('--signed', action='store_true', help='also pull the front forward where it lies behind the target (v4.6: fill a notch)')
    ap.add_argument('--z-top', type=float, default=0.203)
    ap.add_argument('--xm', type=float, default=0.01, help='midline x (the body is at 0, the head at 0.02)')
    a = ap.parse_args(bl.args())
    if a.profile == 'V46':
        a.profile = PROFILE_V46
    bpy.ops.wm.open_mainfile(filepath=a.rest)
    ob = bpy.data.objects['emma_rest']
    V = bl.verts(ob)
    hw = np.zeros(len(V))
    if 'headw' in ob.data.attributes:
        ob.data.attributes['headw'].data.foreach_get('value', hw)
    zp, yp = np.array([[float(t) for t in s.split(':')] for s in a.profile.split(',')]).T
    o = np.argsort(zp); zp, yp = zp[o], yp[o]
    xm = a.xm if a.xm is not None else float(np.median(V[(V[:, 1] > -0.05) & (V[:, 1] < 0.05), 0]))
    # local front y per (z, |dx|) bin, from the neck and chest (y < -0.06, not the head)
    zb = np.arange(zp[0] - 0.01, zp[-1] + 0.015, 0.004); xb = np.arange(0, a.dx_max + 0.006, 0.005)
    front = np.full((len(zb), len(xb)), np.nan)
    sel = (V[:, 1] < -0.06) & (hw < 0.99)
    dxv = np.abs(V[:, 0] - xm)
    for i, z in enumerate(zb):
        mz = sel & (np.abs(V[:, 2] - z) < 0.004)
        for j, dx in enumerate(xb):
            m = mz & (np.abs(dxv - dx) < 0.004)
            if m.sum() >= 2:
                front[i, j] = V[m, 1].min()
    for j in range(len(xb)):                                    # fill gaps along z
        c = front[:, j]; ok = ~np.isnan(c)
        if ok.sum() >= 2:
            front[:, j] = np.interp(zb, zb[ok], c[ok])
    for i in range(len(zb)):
        c = front[i]; ok = ~np.isnan(c)
        if ok.any():
            front[i] = np.interp(xb, xb[ok], c[ok])
    tgt = np.interp(zb, zp, yp)[:, None] + a.dx_k * xb[None, :] ** 2
    push = tgt - front if a.signed else np.clip(tgt - front, 0, None)
    push[(zb > zp[-1]) | (zb < zp[0])] = 0
    k = np.array([0.25, 0.5, 0.25])                              # smooth the push field
    for _ in range(3):
        push = np.apply_along_axis(lambda r: np.convolve(np.pad(r, 1, mode='edge'), k, 'valid'), 0, push)
        push = np.apply_along_axis(lambda r: np.convolve(np.pad(r, 1, mode='edge'), k, 'valid'), 1, push)
    # per vertex: bilinear lookup of push and front
    zi = np.clip((V[:, 2] - zb[0]) / (zb[1] - zb[0]), 0, len(zb) - 1.001); xi = np.clip(dxv / (xb[1] - xb[0]), 0, len(xb) - 1.001)
    z0, x0 = zi.astype(int), xi.astype(int); tz, tx = zi - z0, xi - x0
    bil = lambda G: (G[z0, x0] * (1 - tz) * (1 - tx) + G[z0 + 1, x0] * tz * (1 - tx) + G[z0, x0 + 1] * (1 - tz) * tx + G[z0 + 1, x0 + 1] * tz * tx)
    p, yf = bil(push), bil(front)
    # the head's own surface (headw = 1) stays; the push fades in over head_fade from it (headw itself is graded
    # over the upper neck, so using it as the mask would leave a step where it falls off)
    from mathutils.kdtree import KDTree
    hv = np.flatnonzero(hw > 0.99)
    kd = KDTree(len(hv))
    for i in hv:
        kd.insert(V[i], int(i))
    kd.balance()
    near = np.flatnonzero((V[:, 1] < -0.06) & (V[:, 2] > a.z_bot - 0.01) & (V[:, 2] < a.z_top + 0.01))
    dh = np.full(len(V), 1.0)
    for i in near:
        dh[i] = kd.find(V[i])[2]
    w = ss(yf + a.L, yf, V[:, 1]) * ss(0.0, a.head_fade, dh) * ss(a.dx_max, a.dx_max - 0.015, dxv)
    w *= ss(a.z_bot, a.z_bot + 0.06, V[:, 2]) * ss(a.z_top, a.z_top - 0.015, V[:, 2])     # gentle into the chest floor
    D = np.zeros_like(V); D[:, 1] = p * w
    # smooth the move over the mesh (edge-neighbour averaging): the push grid is coarse and the stitch seams are dense
    E = np.empty(len(ob.data.edges) * 2, int); ob.data.edges.foreach_get('vertices', E); E = E.reshape(-1, 2)
    deg = np.bincount(E.ravel(), minlength=len(V)).astype(float)
    for _ in range(a.smooth):
        acc = np.zeros(len(V)); np.add.at(acc, E[:, 0], D[E[:, 1], 1]); np.add.at(acc, E[:, 1], D[E[:, 0], 1])
        D[:, 1] = 0.5 * D[:, 1] + 0.5 * acc / np.maximum(deg, 1)
    ob.data.vertices.foreach_set('co', (V + D).astype(np.float32).ravel()); ob.data.update()
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=a.out)
    rep = dict(xm=xm, max_push_mm=float(D[:, 1].max() * 1e3), moved=int((D[:, 1] > 1e-4).sum()),
               midline=[dict(z=round(float(z), 3), front_before=round(float(front[i, 0]), 4), target=round(float(tgt[i, 0]), 4),
                             push_mm=round(float(push[i, 0] * 1e3), 1)) for i, z in enumerate(zb)])
    if a.report:
        Path(a.report).write_text(json.dumps(rep, indent=1))
    print('THROAT', json.dumps({k: v for k, v in rep.items() if k != 'midline'}))


if __name__ == '__main__':
    main()
