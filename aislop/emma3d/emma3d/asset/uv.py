"""Body-part islands, seams and the UV layout of the rest mesh (Blender).

Parts (canonical frame, metres) from simple geometry of this walking pose:
  legs  the four components of {z < LEG_Z} that are not the tail tip, i.e. each leg up to about elbow / hock height
  tail  geodesic disc around the tail tip (her tail hangs to the floor behind the hind feet) out to where the
        surface per geodesic band jumps (the rump)
  head  the component of {y < NECK_Y} that holds the nose, minus legs
  body  the rest (torso, neck, thighs)
Seams: every part boundary (rings at shoulder / hip / neck / tail base) plus one cut per tube: inside each leg (medial
side, ring to paw sole), under the tail (ring to tip) and along the belly midline (throat to tail base); the head is a
disc already (open only at the neck ring) and needs no cut. Seven islands, angle-based unwrap relaxed by Blender's
minimize-stretch, averaged to one texel density with the head scaled up 1.35x, packed for 4096 px.
Part ids (face attribute 'part' on the mesh): 0 body, 1 head, 2 tail, 3 leg_fl, 4 leg_fr, 5 leg_hl, 6 leg_hr
(l/r = the cat's own left/right; her left is +X).
"""
from __future__ import annotations

import json

import bmesh
import bpy
import numpy as np
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components, dijkstra

from emma3d.asset import bl

LEG_Z = 0.065
TAIL_BAND, TAIL_JUMP = 0.01, 1.5
NECK_Y = -0.150
HEAD_SCALE = 1.35     # texel density of the head relative to the rest
PARTS = ['body', 'head', 'tail', 'leg_fl', 'leg_fr', 'leg_hl', 'leg_hr']


def graph(ob, mask=None):
    me = ob.data
    E = np.empty(len(me.edges) * 2, np.int64); me.edges.foreach_get('vertices', E); E = E.reshape(-1, 2)
    V = bl.verts(ob)
    if mask is not None:
        E = E[mask[E[:, 0]] & mask[E[:, 1]]]
    w = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1)
    n = len(V)
    return sp.coo_matrix((np.r_[w, w], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), (n, n)).tocsr(), E


def comps(ob, mask):
    G, _ = graph(ob, mask)
    _, lab = connected_components(G, directed=False)
    lab = np.where(mask, lab, -1)
    ids, cnt = np.unique(lab[lab >= 0], return_counts=True)
    return lab, ids[np.argsort(-cnt)]


def segment(ob):
    V = bl.verts(ob)
    part = np.zeros(len(V), np.int64)  # body
    # tail: geodesic bands from the tip (far back, low: it hangs to the floor) until a band holds clearly more surface
    # than the tail's own bands did (= the rump); the base ring is then a geodesic circle around the tip
    tip = np.argmax(V[:, 1] - 2 * V[:, 2])
    d = dijkstra(graph(ob)[0], directed=False, indices=tip)
    ns, base = [], None
    for lo in np.arange(0, 0.5, TAIL_BAND):
        n = int(((d >= lo) & (d < lo + TAIL_BAND)).sum())
        if lo >= 0.05 and n > TAIL_JUMP * np.median(ns[2:]):
            base = lo
            break
        ns.append(n)
    assert base is not None
    tail = d < base
    part[tail] = PARTS.index('tail')
    # legs: biggest four components of z < LEG_Z outside the tail
    lab, ids = comps(ob, (V[:, 2] < LEG_Z) & ~tail)
    legs = []
    for i in ids[:6]:
        m = lab == i
        legs.append((m, V[m].mean(0), int(m.sum())))
    info = {'tail_length_m': float(base), 'leg_candidates': [(c.round(3).tolist(), n) for _, c, n in legs]}
    legs = sorted(legs, key=lambda t: -t[2])[:4]
    legs = sorted(legs, key=lambda t: t[1][1])        # front two first (more negative y)
    for (m, c, _), side in zip(legs, ['f', 'f', 'h', 'h']):
        pass
    front, hind = legs[:2], legs[2:]
    for pair, tag in ((front, 'f'), (hind, 'h')):
        pair = sorted(pair, key=lambda t: t[1][0])     # x < 0 first; the cat faces -Y, so her left is +X
        part[pair[0][0]] = PARTS.index(f'leg_{tag}r')
        part[pair[1][0]] = PARTS.index(f'leg_{tag}l')
    # head: component of y < NECK_Y holding the front-most point that is not a leg
    free = part == 0
    lab, ids = comps(ob, (V[:, 1] < NECK_Y) & free)
    nose = np.where(free & (V[:, 1] < NECK_Y))[0]
    nose = nose[np.argmin(V[nose, 1])]
    part[lab == lab[nose]] = PARTS.index('head')
    info['counts'] = {p: int((part == i).sum()) for i, p in enumerate(PARTS)}
    return part, info


def _path(G, a, b):
    _, pred = dijkstra(G, directed=False, indices=a, return_predecessors=True)
    assert pred[b] >= 0 or a == b, 'no path'
    p = [b]
    while p[-1] != a:
        p.append(pred[p[-1]])
    return p[::-1]


def cuts(ob, fpart):
    """Seam edges (as vertex pairs): part boundaries + one cut per tube. Returns (set of (i, j)), info."""
    me = ob.data
    V = bl.verts(ob)
    vin = {i: np.zeros(len(V), bool) for i in range(len(PARTS))}
    for p in me.polygons:
        for v in p.vertices:
            vin[fpart[p.index]][v] = True
    # boundary edges between parts
    ef = {}
    for p in me.polygons:
        for k in p.edge_keys:
            ef.setdefault(k, []).append(fpart[p.index])
    seams = {k for k, fs in ef.items() if len(set(fs)) > 1}
    onb = np.zeros(len(V), bool); onb[list({v for k in seams for v in k})] = True   # part boundaries only
    ring = lambda i: np.where(vin[i] & onb)[0]
    paths = {}

    def cut(i, a, b, cost=None, trim=True):
        G, E = graph(ob, vin[i])
        if cost is not None:
            G = G.tocoo()
            G = sp.coo_matrix((G.data * cost(V[G.row], V[G.col]), (G.row, G.col)), G.shape).tocsr()
        p = _path(G, a, b)
        if trim:   # start at the last boundary vertex: a path touching its ring twice would cut off a sliver island
            p = p[max(k for k, v in enumerate(p) if onb[v]):]
        paths[PARTS[i]] = len(p)
        seams.update(tuple(sorted(e)) for e in zip(p[:-1], p[1:]))

    for name in ['leg_fl', 'leg_fr', 'leg_hl', 'leg_hr']:
        i = PARTS.index(name)
        r = ring(i)
        a = r[np.argmin(V[r, 0])] if name.endswith('l') else r[np.argmax(V[r, 0])]   # medial side (left legs are +X)
        vs = np.where(vin[i])[0]
        cut(i, a, vs[np.argmin(V[vs, 2])])                                             # to the paw sole
    i = PARTS.index('tail'); r = ring(i); vs = np.where(vin[i])[0]
    a = r[np.argmin(V[r, 2])]
    d = dijkstra(graph(ob, vin[i])[0], directed=False, indices=a)
    cut(i, a, vs[np.argmax(np.where(np.isfinite(d[vs]), d[vs], -1))])                 # underside of the tail, to the tip
    ih, ib = PARTS.index('head'), PARTS.index('body')
    rh, rt = ring(ih), ring(PARTS.index('tail'))
    rh, rt = rh[vin[ib][rh]], rt[vin[ib][rt]]          # the neck / tail-base rings proper (shared with the body)
    throat = rh[np.argmin(V[rh, 2])]
    tb = rt[np.argmin(V[rt, 2])]
    belly = lambda P, Q: 1 + (np.abs(P[:, 0] + Q[:, 0]) / 0.02) ** 2 + ((P[:, 2] + Q[:, 2]) / 0.2) ** 2
    cut(ib, throat, tb, belly, trim=False)                                                        # belly midline, throat to tail base
    return seams, paths


def unwrap(ob, out=None, method='ANGLE_BASED', margin=0.003, relax=0):
    vpart, info = segment(ob)
    fpart = face_parts(ob, vpart)
    seams, paths = cuts(ob, fpart)
    info['cut_lengths_edges'] = paths
    me = ob.data
    for e in me.edges:
        e.use_seam = tuple(sorted(e.vertices)) in seams
    if 'part' in me.attributes:
        me.attributes.remove(me.attributes['part'])
    me.attributes.new('part', 'INT', 'FACE').data.foreach_set('value', fpart.astype(np.int32))
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    me.uv_layers.new(name='UVMap')
    bl.activate(ob)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method=method, fill_holes=True, margin=margin)
    if relax:
        bpy.ops.uv.minimize_stretch(fill_holes=True, blend=0.0, iterations=relax)
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode='OBJECT')
    # head up-weighted
    uvs = np.empty(len(me.loops) * 2); me.uv_layers[0].data.foreach_get('uv', uvs); uvs = uvs.reshape(-1, 2)
    li = np.array([fpart[p.index] for p in me.polygons for _ in range(p.loop_total)])
    h = li == PARTS.index('head')
    c = uvs[h].mean(0)
    uvs[h] = c + (uvs[h] - c) * HEAD_SCALE
    me.uv_layers[0].data.foreach_set('uv', uvs.ravel())
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(udim_source='CLOSEST_UDIM', rotate=True, scale=True, margin_method='FRACTION',
                            margin=margin, shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')
    info.update(uv_stats(ob, fpart))
    return info


def uv_stats(ob, fpart):
    """Islands, UV coverage and texel density (px per cm at 4096) per part."""
    me = ob.data
    uvs = np.empty(len(me.loops) * 2); me.uv_layers[0].data.foreach_get('uv', uvs); uvs = uvs.reshape(-1, 2)
    V = bl.verts(ob)
    a3, a2 = np.zeros(len(me.polygons)), np.zeros(len(me.polygons))
    for p in me.polygons:
        a3[p.index] = p.area
        u = uvs[p.loop_start:p.loop_start + p.loop_total]
        a2[p.index] = 0.5 * abs(np.dot(u[:, 0], np.roll(u[:, 1], -1)) - np.dot(u[:, 1], np.roll(u[:, 0], -1)))
    dens = np.sqrt(a2 / np.maximum(a3, 1e-12)) * 4096 / 100   # px per cm
    # islands = face components across non-seam edges
    ek = {}
    for p in me.polygons:
        for k in p.edge_keys:
            ek.setdefault(k, []).append(p.index)
    seam = {tuple(sorted(e.vertices)) for e in me.edges if e.use_seam}
    rows, cols = [], []
    for k, fs in ek.items():
        if len(fs) == 2 and k not in seam:
            rows.append(fs[0]); cols.append(fs[1])
    n = len(me.polygons)
    k, k_lab = connected_components(sp.coo_matrix((np.ones(len(rows)), (rows, cols)), (n, n)), directed=False)
    isl = [dict(faces=int((k_lab == j).sum()), parts={PARTS[q]: int(c) for q, c in zip(*np.unique(fpart[k_lab == j], return_counts=True))})
           for j in range(k)]
    per = {}
    for i, name in enumerate(PARTS):
        m = fpart == i
        if m.any():
            d = dens[m]
            per[name] = dict(px_per_cm_median=round(float(np.median(d)), 1), p10=round(float(np.percentile(d, 10)), 1),
                             p90=round(float(np.percentile(d, 90)), 1))
    return dict(islands=int(k), island_list=sorted(isl, key=lambda d: -d['faces']), uv_coverage=round(float(a2.sum()), 3), texel_density=per,
                overlap_px_at_1024=overlap_px(ob, uvs),
                in_unit_square=bool((uvs >= 0).all() and (uvs <= 1).all()))


def overlap_px(ob, uvs, res=1024):
    """Pixel centres covered by more than one UV triangle (0 = no overlapping islands or folds)."""
    me = ob.data
    me.calc_loop_triangles()
    L = np.empty(len(me.loop_triangles) * 3, np.int64); me.loop_triangles.foreach_get('loops', L)
    T = uvs[L.reshape(-1, 3)] * res - 0.5
    cnt = np.zeros((res, res), np.int32)
    for t in T:
        x0, y0 = np.floor(t.min(0)).astype(int) + 1
        x1, y1 = np.floor(t.max(0)).astype(int)
        if x1 < x0 or y1 < y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
        p = np.stack([xs.ravel(), ys.ravel()], 1).astype(float)
        a, b, c = t
        d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(d) < 1e-12:
            continue
        l1 = ((b[1] - c[1]) * (p[:, 0] - c[0]) + (c[0] - b[0]) * (p[:, 1] - c[1])) / d
        l2 = ((c[1] - a[1]) * (p[:, 0] - c[0]) + (a[0] - c[0]) * (p[:, 1] - c[1])) / d
        ins = (l1 >= 0) & (l2 >= 0) & (1 - l1 - l2 >= 0)
        q = p[ins].astype(int)
        q = q[(q[:, 0] >= 0) & (q[:, 0] < res) & (q[:, 1] >= 0) & (q[:, 1] < res)]
        cnt[q[:, 1], q[:, 0]] += 1
    return int((cnt > 1).sum())


def face_parts(ob, vpart):
    P = np.array([np.bincount(vpart[list(p.vertices)], minlength=len(PARTS)).argmax() for p in ob.data.polygons])
    return P


def color_attr(ob, fpart):
    pal = np.array([[.8, .8, .8], [.9, .4, .3], [.3, .5, .9], [.3, .8, .3], [.8, .8, .2], [.7, .3, .8], [.2, .8, .8]])
    if 'part' in ob.data.color_attributes:
        ob.data.color_attributes.remove(ob.data.color_attributes['part'])
    ca = ob.data.color_attributes.new('part', 'FLOAT_COLOR', 'CORNER')
    cols = np.zeros((len(ob.data.loops), 4)); cols[:, 3] = 1
    for p in ob.data.polygons:
        cols[p.loop_start:p.loop_start + p.loop_total, :3] = pal[fpart[p.index]]
    ca.data.foreach_set('color', cols.ravel())
