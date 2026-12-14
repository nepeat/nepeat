"""Graft a new head onto the rest mesh (Blender): remove the old head island, put a clean closed version of the new
head (head_solid.py) in place, bridge the neck with a smooth tangent-continuous sleeve, re-unwrap only the head island,
bake the head's texture (and the body's, across the sleeve) into it, add two-layer eyes.

  emma3d/asset/graft_head.sh [--head DIR] [--mesh F] [--landmarks F] [--head-albedo PNG] [--eyes DIR] [--publish] [placement args]
  (= env/run base python -m emma3d.asset.head_solid ... --out OUT  then  env/blender emma3d/asset/graft_head.py -- --work OUT ...)
Inputs from --work: head_solid.ply (closed head, canonical), head_placed.glb (original head + texture, placed),
placement.json (matrix, neck cut plane, landmarks in canonical).

Vertex order (what downstream tools must know): new mesh = [surviving old vertices, in their old relative order] +
[sleeve vertices] + [head vertices]; vertex_map.npz old_to_new maps old index -> new index (-1 = removed with the old
head). Body faces keep their UVs exactly; only the head island ('part' 1 = new head + sleeve) is re-unwrapped into the
old head island's UV box. Rig weights and the groom must be rebuilt (rig.build, fur groom.py).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector

from emma3d.asset import bl, frame
from emma3d.asset.uv import PARTS, uv_stats

HEAD = PARTS.index('head')
ROOT = frame.ROOT


# ------------------------------------------------------------------------------------------------------- geometry

def boundary_loops(bm):
    """Ordered vertex loops of the boundary."""
    bnd = {e for e in bm.edges if e.is_boundary}
    loops = []
    while bnd:
        e0 = bnd.pop(); start, v = e0.verts
        L = [start]
        while v is not start:
            L.append(v)
            nxt = [e for e in v.link_edges if e in bnd]
            if not nxt:
                break
            e = nxt[0]; bnd.discard(e); v = e.other_vert(v)
        loops.append(L)
    return loops


def load_head(work, relax=4):
    """head_neck.ply (head + neck + chest front, open at the old neck ring; head_solid.neck_surface): one piece, one
    boundary loop, relaxed."""
    bpy.ops.wm.ply_import(filepath=str(work / 'head_neck.ply'))
    h = bpy.context.selected_objects[0]
    h.name = 'head_new'
    bm = bmesh.new(); bm.from_mesh(h.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    loops = boundary_loops(bm)                       # one rim per opening of the body (e.g. neck + forward-leg top)
    inner = [v for v in bm.verts if not v.is_boundary]
    taubin(inner, relax)
    bm.to_mesh(h.data); bm.free()
    return h, dict(head_faces=len(h.data.polygons), rims=len(loops))


def _arc(P):
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.vstack([P, P[:1]]), axis=0), axis=1))]
    return s / s[-1]


def _align(B, head_loop):
    """Rotate/reverse the head loop to run alongside the body loop (by arc length); returns loop, positions, mean gap."""
    best = None
    H0 = np.array([v.co[:] for v in head_loop])
    for rev in (False, True):
        hl = head_loop[::-1] if rev else head_loop
        H = H0[::-1] if rev else H0
        for j0 in np.linspace(0, len(hl), 24, endpoint=False).astype(int):
            Hr = np.concatenate([H[j0:], H[:j0]])
            sh = _arc(Hr)
            P = np.stack([np.interp(_arc(B)[:-1], sh, np.vstack([Hr, Hr[:1]])[:, k]) for k in range(3)], 1)
            g = np.linalg.norm(P - B, axis=1).mean()
            if best is None or g < best[0]:
                best = (g, hl[j0:] + hl[:j0], Hr, P)
    return best


def _closest_params(B, H):
    """For each body point the position (in rim-vertex units, continuous) of its closest point on the closed rim
    polyline H, unwrapped to be non-decreasing along the body loop (small backtracks clamped)."""
    n = len(H)
    A, C = H, np.roll(H, -1, 0)
    AB = C - A
    t = np.clip(((B[:, None] - A[None]) * AB[None]).sum(-1) / np.maximum((AB * AB).sum(-1), 1e-12)[None], 0, 1)
    d = np.linalg.norm(B[:, None] - (A[None] + t[..., None] * AB[None]), axis=-1)
    k = d.argmin(1)
    p = k + t[np.arange(len(B)), k]
    p = np.unwrap(p * 2 * np.pi / n) * n / (2 * np.pi)
    return p, d[np.arange(len(B)), k]


def sleeve(bm, body_loop, head_loop, step=0.004):
    """Faces from the body's opening to the new surface's rim, built to lie next to each other: every body vertex is
    matched to its closest point on the rim (order kept), rings interpolate between them, a zipper closes onto the rim."""
    B = np.array([v.co[:] for v in body_loop])
    H = np.array([v.co[:] for v in head_loop])
    p, dist = _closest_params(B, H)
    if p[-1] < p[0]:                                      # rim runs the other way round
        head_loop, H = head_loop[::-1], H[::-1]
        p, dist = _closest_params(B, H)
    n = len(head_loop)
    p = np.maximum.accumulate(p - p[0]) + p[0]
    span = p[-1] - p[0]
    if span > n:                                          # cannot wind more than once
        p = p[0] + (p - p[0]) * (n - 1e-3) / span
    j0 = int(np.floor(p[0])) % n
    head_loop = head_loop[j0:] + head_loop[:j0]; H = np.concatenate([H[j0:], H[:j0]])
    p = p - j0
    Hc = np.vstack([H, H[:1]])
    P = np.stack([np.interp(p % n, np.arange(n + 1), Hc[:, k]) for k in range(3)], 1)
    gap = float(dist.mean())
    N = len(body_loop)
    K = int(round(np.linalg.norm(P - B, axis=1).max() / step))
    rings = [list(body_loop)]
    for k in range(1, K + 1):
        t = k / (K + 1)
        rings.append([bm.verts.new(B[i] * (1 - t) + P[i] * t) for i in range(N)])
    faces = []
    for a_, b_ in zip(rings[:-1], rings[1:]):
        for i in range(N):
            faces.append(bm.faces.new([a_[i], a_[(i + 1) % N], b_[(i + 1) % N], b_[i]]))
    r = rings[-1]
    sb, sh = np.r_[p, p[0] + n] / n, np.arange(n + 1) / n
    i = j = 0
    while i < N or j < n:
        if j >= n or (i < N and sb[i + 1] < sh[j + 1]):
            faces.append(bm.faces.new([r[i % N], r[(i + 1) % N], head_loop[j % n]])); i += 1
        else:
            faces.append(bm.faces.new([r[i % N], head_loop[(j + 1) % n], head_loop[j % n]])); j += 1
    return faces, [v for ring in rings[1:] for v in ring], dict(body_ring=N, head_rim=n, rings=K,
                                                                mean_gap_mm=float(gap * 1e3))


def taubin(verts, iters, lam=0.5, mu=-0.53):
    for _ in range(iters):
        for f in (lam, mu):
            new = [v.co + f * (sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges) - v.co)
                   for v in verts]
            for v, c in zip(verts, new):
                v.co = c


def graft(rest, head, n_head, a):
    me = rest.data
    n_old = len(me.vertices)
    bm = bmesh.new(); bm.from_mesh(me)
    play = bm.faces.layers.int.get('part')
    idl = bm.verts.layers.int.new('old_index')
    for v in bm.verts:
        v[idl] = v.index
    bm.faces.ensure_lookup_table()
    gone = [bm.faces[i] for i in a.region]               # rest_parts.py: old head island + connected front faces
    bmesh.ops.delete(bm, geom=gone, context='FACES_ONLY')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    body_loops = boundary_loops(bm)
    hb = bmesh.new(); hb.from_mesh(head.data)
    vmap = {}
    for v in hb.verts:
        nv = bm.verts.new(v.co); nv[idl] = -2; vmap[v] = nv
    head_faces = []
    for f in hb.faces:
        nf = bm.faces.new([vmap[v] for v in f.verts]); nf[play] = HEAD; head_faces.append(nf)
    head_loops = [[vmap[v] for v in L] for L in boundary_loops(hb)]
    hb.free()
    assert len(head_loops) == len(body_loops), f'{len(body_loops)} body openings but {len(head_loops)} new rims'
    cen = lambda L: np.mean([v.co[:] for v in L], 0)
    band, info = set(), {'sleeves': []}
    free = list(range(len(head_loops)))
    for bl_ in sorted(body_loops, key=len, reverse=True):
        j = min(free, key=lambda j: np.linalg.norm(cen(head_loops[j]) - cen(bl_))); free.remove(j)
        faces, sv, inf = sleeve(bm, bl_, head_loops[j])
        for f in faces:
            f[play] = HEAD
        band |= set(sv) | set(bl_) | set(head_loops[j])
        info['sleeves'].append(inf)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    for _ in range(a.blend_rings):
        band |= {e.other_vert(v) for v in list(band) for e in v.link_edges}
    taubin(list(band), a.smooth)
    old = sorted([v for v in bm.verts if v[idl] >= 0], key=lambda v: v[idl])
    newv = [v for v in bm.verts if v[idl] < 0]
    for i, v in enumerate(old + newv):
        v.index = i
    bm.verts.sort()
    old_to_new = np.full(n_old, -1, np.int64)
    for v in bm.verts:
        if v[idl] >= 0:
            old_to_new[v[idl]] = v.index
    bm.verts.layers.int.remove(idl)
    bm.to_mesh(me); bm.free(); me.update()
    info.update(old_verts=n_old, kept=int((old_to_new >= 0).sum()), verts=len(me.vertices), faces=len(me.polygons))
    return old_to_new, info


# ------------------------------------------------------------------------------------------------------------ UVs

def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def gaze_vec(pitch_deg):
    p = math.radians(pitch_deg)
    return np.array([0.0, -math.cos(p), -math.sin(p)])      # nose-down pitch turns the gaze down too


def eye_sockets(rest, P, eye_cfg):
    """Open almond-shaped eye openings in the head surface and set the eyeballs behind them.
    eye_cfg: iod-relative sizes measured on portrait p24 (opening width 0.41, iris diameter 0.38 of the distance
    between the eye centres). Vertices inside the almond (in the plane across the gaze, outer corner tilted up) are
    pushed behind the ball's centre, so the lids (the surface around) overlap the ball. Returns eye specs and per-vertex
    'lid' weights (1 on the rim, for a dark lid line in the texture)."""
    from mathutils.bvhtree import BVHTree
    me = rest.data
    part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
    V = bl.verts(rest)
    hv = np.zeros(len(V), bool)
    for p in me.polygons:
        if part[p.index] == HEAD:
            hv[list(p.vertices)] = True
    g = gaze_vec(P.get('pitch_deg', 0.0))
    ex = np.array([1.0, 0, 0]); ex -= g * (ex @ g); ex /= np.linalg.norm(ex)
    ez = np.cross(g, ex); ez /= np.linalg.norm(ez)
    lm = P['landmarks_canonical_m']
    cents = {k: np.array(P['eyes'][k]['xyz'] if k in P.get('eyes', {}) else lm[k]['xyz']) for k in ('eye_left', 'eye_right')}
    iod = np.linalg.norm(cents['eye_left'] - cents['eye_right'])
    mid_x = (cents['eye_left'][0] + cents['eye_right'][0]) / 2
    tree = BVHTree.FromObject(rest, bpy.context.evaluated_depsgraph_get())
    lid = np.zeros(len(V))
    specs = {}
    for k, c in cents.items():
        hit = tree.ray_cast(Vector(c + g * 0.03), Vector(-g), 0.06)
        s = np.array(hit[0]) if hit[0] is not None else c
        r = eye_cfg['ball_r'] * iod
        C = s - g * (r - eye_cfg['proud'])
        A = 0.5 * eye_cfg['open_w'] * iod; B = eye_cfg['open_h'] * A
        th = math.radians(eye_cfg['tilt_deg']) * (1 if c[0] > mid_x else -1)        # outer corner up
        d = V - s
        a, b = d @ ex, d @ ez
        a, b = a * math.cos(th) + b * math.sin(th), -a * math.sin(th) + b * math.cos(th)
        rho = np.sqrt((a / A) ** 2 + (b / B) ** 2)
        near = hv & (np.abs(d @ g) < 1.5 * r) & (rho < 2.0)
        inside = near & (rho < 1.0)
        # socket floor: behind the ball's centre, shrunk toward the axis so it stays hidden
        V[inside] = C - g * (0.35 * r) + 0.8 * (np.outer(d[inside] @ ex, ex) + np.outer(d[inside] @ ez, ez))
        lid = np.maximum(lid, np.where(near, 1 - smoothstep(0.0, 0.35, np.abs(rho - 1.05)), 0))
        rim = near & (rho >= 1.0) & (rho < 1.5)        # lid margin: pull it onto the almond so the opening edge is smooth
        k_ = np.sqrt((a[rim] / A) ** 2 + (b[rim] / B) ** 2)
        tgt_ = 1.0 + (k_ - 1.0) * 0.5
        V[rim] -= np.outer((1 - tgt_ / k_), 1) * (np.outer(d[rim] @ ex, ex) + np.outer(d[rim] @ ez, ez))
        specs[k] = dict(centre=C.tolist(), radius=float(r), opening_half=[float(A), float(B)], surface=s.tolist(),
                        moved_verts=int(inside.sum()))
    me.vertices.foreach_set('co', V.ravel()); me.update()
    return specs, lid, g


def iris_material(name, cfg):
    """Procedural eye: dark-amber iris with a darker limbal rim and a large, slightly vertical-oval pupil (indoor look,
    portraits p24 / p27), on the ball's front cap (generated coordinates: x right, z up, -y = gaze)."""
    m = bpy.data.materials.new(name)
    nt = m.node_tree; p = nt.nodes['Principled BSDF']
    p.inputs['Roughness'].default_value = 0.35
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ'); nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    # radial distance in the front view, pupil squeezed horizontally
    ax = nt.nodes.new('ShaderNodeMath'); ax.operation = 'SUBTRACT'; ax.inputs[1].default_value = 0.5
    az = nt.nodes.new('ShaderNodeMath'); az.operation = 'SUBTRACT'; az.inputs[1].default_value = 0.5
    nt.links.new(sep.outputs['X'], ax.inputs[0]); nt.links.new(sep.outputs['Z'], az.inputs[0])
    cmb = nt.nodes.new('ShaderNodeCombineXYZ')
    nt.links.new(ax.outputs[0], cmb.inputs['X']); nt.links.new(az.outputs[0], cmb.inputs['Y'])
    rr = nt.nodes.new('ShaderNodeVectorMath'); rr.operation = 'LENGTH'; nt.links.new(cmb.outputs[0], rr.inputs[0])
    sq = nt.nodes.new('ShaderNodeVectorMath'); sq.operation = 'MULTIPLY'
    sq.inputs[1].default_value = (1.0 / cfg['pupil_w_over_h'], 1.0, 0)
    nt.links.new(cmb.outputs[0], sq.inputs[0])
    pr = nt.nodes.new('ShaderNodeVectorMath'); pr.operation = 'LENGTH'; nt.links.new(sq.outputs[0], pr.inputs[0])
    hexc = lambda h: tuple(((int(h[i:i + 2], 16) / 255) ** 2.2) for i in (1, 3, 5)) + (1,)
    iris = nt.nodes.new('ShaderNodeValToRGB'); cr = iris.color_ramp
    R_ = cfg['iris_r']                                      # iris radius in generated units (0.5 = ball silhouette)
    cr.elements[0].position = 0.0; cr.elements[0].color = hexc(cfg['iris_inner'])
    cr.elements[1].position = R_ * 0.8; cr.elements[1].color = hexc(cfg['iris_outer'])
    e = cr.elements.new(R_ * 0.97); e.color = hexc(cfg['iris_rim'])
    e = cr.elements.new(R_ * 1.03); e.color = hexc(cfg['sclera'])
    nt.links.new(rr.outputs['Value'], iris.inputs[0])
    pup = nt.nodes.new('ShaderNodeMath'); pup.operation = 'LESS_THAN'; pup.inputs[1].default_value = cfg['pupil_r'] * R_
    nt.links.new(pr.outputs['Value'], pup.inputs[0])
    mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'
    nt.links.new(pup.outputs[0], mix.inputs['Factor']); nt.links.new(iris.outputs['Color'], mix.inputs['A'])
    mix.inputs['B'].default_value = (0.004, 0.003, 0.003, 1)
    nt.links.new(mix.outputs['Result'], p.inputs['Base Color'])
    return m


def add_eyes(specs, cfg, g):
    cor = bpy.data.materials.new('emma_cornea')
    p = cor.node_tree.nodes['Principled BSDF']
    p.inputs['Roughness'].default_value = 0.0; p.inputs['Transmission Weight'].default_value = 1.0
    p.inputs['IOR'].default_value = 1.376
    obs = []
    gv = Vector(g.tolist())
    for k, sp in specs.items():
        side = 'L' if k == 'eye_left' else 'R'
        for name, rad, mat in ((f'eye_{side}', sp['radius'], iris_material(f'emma_eye_{side}', cfg)),
                               (f'cornea_{side}', 1.03 * sp['radius'], cor)):
            bpy.ops.mesh.primitive_uv_sphere_add(radius=rad, segments=48, ring_count=24, location=sp['centre'])
            o = bpy.context.object; o.name = o.data.name = name
            o.rotation_euler = gv.to_track_quat('-Y', 'Z').to_euler()
            bpy.ops.object.shade_smooth()
            o.data.materials.append(mat)
            obs.append(o)
    return obs


def unwrap_tile(rest, chin, p0, n, head_weight=2.0):
    """Head + neck ('part' 1) get their own UV tile (u in [1, 2], image 'head'): islands = head (in front of the neck
    cut plane) and neck sleeve, plus a cut from the bottom of the region to the chin; ABF + relax; the head island at
    head_weight x the sleeve's texel density; packed into the tile. Body UVs are restored bit for bit."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    me = rest.data
    part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
    uv0 = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv0); uv0 = uv0.reshape(-1, 2)
    V = bl.verts(rest)
    cen = np.array([p.center[:] for p in me.polygons])
    sub = np.where(part == HEAD, np.where((cen - p0) @ n < 0, 1, 2), 0)
    li = np.repeat(sub, [p.loop_total for p in me.polygons])
    ef = {}
    for p in me.polygons:
        for k in p.edge_keys:
            ef.setdefault(k, set()).add(int(sub[p.index]))
    ring = {k for k, s in ef.items() if len(s) > 1}
    hv = np.zeros(len(V), bool)
    for p in me.polygons:
        if sub[p.index]:
            hv[list(p.vertices)] = True
    E = np.array([k for k, s in ef.items() if s <= {1, 2}])
    outer = sorted({v for k, s in ef.items() if 0 in s and len(s) > 1 for v in k if hv[v]})
    start = outer[int(np.argmin(V[outer, 2]))]
    end = int(np.argmin(np.where(hv, np.linalg.norm(V - chin, axis=1), np.inf)))
    w = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1) * (1 + (np.abs(V[E[:, 0], 0] + V[E[:, 1], 0] - 2 * chin[0]) / 0.01) ** 2)
    G = coo_matrix((np.r_[w, w], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), (len(V), len(V))).tocsr()
    _, pred = dijkstra(G, indices=start, return_predecessors=True)
    path = [end]
    while path[-1] != start and pred[path[-1]] >= 0:
        path.append(pred[path[-1]])
    inside = {k for k, s in ef.items() if s <= {1, 2} and len(s) == 1}
    seam = ring | {tuple(sorted(e)) for e in zip(path[:-1], path[1:])}
    for e in me.edges:
        k = tuple(sorted(e.vertices))
        e.use_seam = (k in seam) or (e.use_seam and k not in inside)
    bl.activate(rest)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_mode(type='FACE'); bpy.ops.mesh.select_all(action='DESELECT')
    bpy.ops.object.mode_set(mode='OBJECT')
    for p in me.polygons:
        p.select = bool(sub[p.index] > 0)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='ANGLE_BASED', fill_holes=True, margin=0.01)
    bpy.ops.uv.minimize_stretch(fill_holes=True, blend=0.0, iterations=100)
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode='OBJECT')
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    # islands (connected in UV through shared loops of non-seam edges) -> scale by density weight -> shelf pack
    from scipy.sparse.csgraph import connected_components
    lf = np.repeat(np.arange(len(me.polygons)), [p.loop_total for p in me.polygons])
    rows, cols = [], []
    ek = {}
    for p in me.polygons:
        if sub[p.index]:
            for k in p.edge_keys:
                ek.setdefault(k, []).append(p.index)
    seam_now = {tuple(sorted(e.vertices)) for e in me.edges if e.use_seam}
    for k, fs in ek.items():
        if len(fs) == 2 and k not in seam_now:
            rows.append(fs[0]); cols.append(fs[1])
    nf = len(me.polygons)
    _, lab = connected_components(coo_matrix((np.ones(len(rows)), (rows, cols)), (nf, nf)), directed=False)
    t = li > 0
    blocks = []
    for isl in np.unique(lab[sub > 0]):
        fm = (lab == isl) & (sub > 0)
        lm_ = fm[lf]
        q = uv[lm_]
        wgt = head_weight if (sub[fm] == 1).mean() > 0.5 else 1.0
        c = q.mean(0); _, _, vt = np.linalg.svd(q - c, full_matrices=False); q = (q - c) @ vt.T
        q = (q - q.min(0)) * wgt
        if np.ptp(q[:, 1]) > np.ptp(q[:, 0]):
            q = q[:, ::-1]
        blocks.append((lm_, q, 1 if wgt > 1 else 2))
    def place(blocks, tile):
        blocks = sorted(blocks, key=lambda b: -np.ptp(b[1][:, 1]))
        gap = 0.01 * max(b[1].max() for b in blocks)
        def shelf(width):
            x = y = rowh = 0.0; pos = []
            for b in blocks:
                w_, h_ = b[1].max(0)
                if x + w_ > width and x > 0:
                    y += rowh + gap; x = 0.0; rowh = 0.0
                pos.append((x, y)); x += w_ + gap; rowh = max(rowh, h_)
            return pos, y + rowh
        best = None
        for width in np.linspace(max(b[1][:, 0].max() for b in blocks), sum(b[1][:, 0].max() for b in blocks) + gap * len(blocks), 40):
            pos, hgt = shelf(width)
            s = 0.99 / max(width, hgt)
            if best is None or s > best[0]:
                best = (s, pos)
        s, pos = best
        for (lm_, q, _), (x0, y0) in zip(blocks, pos):
            uv[lm_] = (q + [x0, y0]) * s + [tile + 0.005, 0.005]
    place([b for b in blocks if b[2] == 1], 1.0)                 # head -> tile 1002 (u in [1, 2])
    place([b for b in blocks if b[2] == 2], 2.0)                 # neck / chest sleeve -> tile 1003 (u in [2, 3])
    uv[~t] = uv0[~t]
    me.uv_layers['UVMap'].data.foreach_set('uv', uv.ravel())
    return dict(chin_seam_edges=len(path) - 1, head_faces=int((sub == 1).sum()), sleeve_faces=int((sub == 2).sum()),
                tile_uv_min=uv[t].min(0).round(4).tolist(), tile_uv_max=uv[t].max(0).round(4).tolist())


def tile_density(rest, p0, n):
    me = rest.data
    part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    out = {'head': [], 'sleeve': [], 'body': []}
    for p in me.polygons:
        t = uv[p.loop_start:p.loop_start + p.loop_total]
        a2 = 0.5 * abs(sum(t[i, 0] * t[(i + 1) % len(t), 1] - t[i, 1] * t[(i + 1) % len(t), 0] for i in range(len(t))))
        k = {0: 'body', 1: 'head', 2: 'sleeve'}[min(int(math.floor(t[:, 0].mean())), 2)]
        out[k].append(math.sqrt(a2 / max(p.area, 1e-12)) * 4096 / 100)
    return {k: dict(px_per_cm_median=round(float(np.median(v)), 1), p10=round(float(np.percentile(v, 10)), 1))
            for k, v in out.items() if v}


def tile_copy(rest, tile):
    """A temporary object with only the faces in UV tile u in [tile, tile + 1), UVs shifted back to [0, 1] (baking)."""
    me = rest.data.copy()
    ob = bpy.data.objects.new('tile_bake', me); bpy.context.scene.collection.objects.link(ob)
    bm = bmesh.new(); bm.from_mesh(me)
    uvl = bm.loops.layers.uv['UVMap']
    tf = lambda f: int(math.floor(sum(l[uvl].uv.x for l in f.loops) / len(f.loops)))
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if tf(f) != tile], context='FACES')
    for f in bm.faces:
        for l in f.loops:
            l[uvl].uv.x -= tile
    bm.to_mesh(me); bm.free()
    me.materials.clear()
    return ob


def bake_image(target, sources, res, kind='DIFFUSE', attr=None, reach=(0.006, 0.03), color=False):
    """Bake into a new float image on target's UVMap: DIFFUSE colour from sources (selected to active), or EMIT of a
    point attribute (attr) of the target itself. Returns (H, W, 4) array and a hit mask."""
    img = bpy.data.images.new('bake_' + (attr or 'col'), res, res, alpha=True, float_buffer=True)
    mat = bpy.data.materials.new('bake_tmp')
    nt = mat.node_tree
    tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = img; nt.nodes.active = tex
    if attr:
        at = nt.nodes.new('ShaderNodeAttribute'); at.attribute_name = attr
        em = nt.nodes.new('ShaderNodeEmission'); nt.links.new(at.outputs['Color' if color else 'Fac'], em.inputs['Color'])
        nt.links.new(em.outputs[0], nt.nodes['Material Output'].inputs['Surface'])
    target.data.materials.clear(); target.data.materials.append(mat)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = 4
    b = sc.render.bake
    b.use_selected_to_active = not attr; b.cage_extrusion, b.max_ray_distance = reach; b.margin = 0
    bpy.ops.object.select_all(action='DESELECT')
    for s in ([] if attr else sources):
        s.hide_render = False; s.hide_set(False); s.select_set(True)
    target.hide_render = False; target.select_set(True); bpy.context.view_layer.objects.active = target
    if attr:
        bpy.ops.object.bake(type='EMIT', use_clear=True, margin=0)
    else:
        bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, use_clear=True, margin=0)
    px = np.empty(res * res * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(res, res, 4)
    bpy.data.images.remove(img); target.data.materials.clear(); bpy.data.materials.remove(mat)
    return px, (px[..., 3] > 0) & (px[..., :3].sum(-1) > 1e-5)


def fill_nearest(px, hit, mask):
    from scipy import ndimage
    if hit.any():
        _, (iy, ix) = ndimage.distance_transform_edt(~hit, return_indices=True)
        miss = mask & ~hit
        px[miss] = px[iy[miss], ix[miss]]
    return px


def body_colour_attr(rest, body_src, body_img):
    """Point colour attribute 'bodycol' on rest: the old body's albedo (linear) at the closest point of the old body
    WITHOUT its old head island, so the neck sleeve takes her ruff / chest colours, never the old face."""
    from mathutils.bvhtree import BVHTree
    from mathutils.interpolate import poly_3d_calc
    bme = body_src.data
    bV = [v.co.copy() for v in bme.vertices]
    tree = BVHTree.FromPolygons(bV, [tuple(p.vertices) for p in bme.polygons])
    buv = np.empty(len(bme.loops) * 2); bme.uv_layers['UVMap'].data.foreach_get('uv', buv); buv = buv.reshape(-1, 2)
    img = bpy.data.images.load(str(body_img), check_existing=True)
    W_, H_ = img.size
    px = np.empty(W_ * H_ * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(H_, W_, 4)[..., :3]
    lin = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
    me = rest.data
    part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
    need = np.zeros(len(me.vertices), bool)
    for p in me.polygons:
        if part[p.index] == HEAD:
            need[list(p.vertices)] = True
    col = np.ones((len(me.vertices), 4), np.float32)
    for i in np.flatnonzero(need):
        loc, _, fi, _ = tree.find_nearest(me.vertices[i].co)
        p = bme.polygons[fi]
        w = poly_3d_calc([bV[v] for v in p.vertices], loc)
        u = sum(wj * buv[p.loop_start + j] for j, wj in enumerate(w))
        x, y = int(np.clip(u[0] * W_, 0, W_ - 1)), int(np.clip(u[1] * H_, 0, H_ - 1))
        col[i, :3] = lin[y, x]
    if 'bodycol' in me.attributes:
        me.attributes.remove(me.attributes['bodycol'])
    me.attributes.new('bodycol', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', col.ravel())


def bake_tile(rest, hsrc, body_src, head_img, body_img, out_png, res=4096, lid_rgb=(0.10, 0.07, 0.05), tile=1):
    """Head tile: head colour (hsrc with head_img) blended into the body colour (body_src = old body WITHOUT its old head
    island, with body_img) by the vertex weight 'headw' (wide feather across the neck sleeve, zero under the chin), and
    darkened to a lid line by 'lid'. All bakes are linear float; saved as sRGB PNG."""
    from scipy import ndimage
    set_image(hsrc, head_img)
    body_colour_attr(rest, body_src, body_img)
    tgt = tile_copy(rest, tile)
    H, hh = bake_image(tgt, [hsrc], res)
    B, hb = bake_image(tgt, [], res, attr='bodycol', color=True)
    Wt, hw = bake_image(tgt, [], res, attr='headw')
    L, hl = bake_image(tgt, [], res, attr='lid')
    mask = hw | hl | ndimage.binary_erosion(hw, iterations=0)
    mask = ndimage.binary_closing(hw, iterations=2)
    H = fill_nearest(H, hh, mask); B = fill_nearest(B, hb, mask)
    w = fill_nearest(Wt, hw, mask)[..., :1]
    l = fill_nearest(L, hl, mask)[..., :1] if hl.any() else np.zeros_like(w)
    C = w * H[..., :3] + (1 - w) * B[..., :3]
    C = C * (1 - 0.8 * l) + 0.8 * l * np.array(lid_rgb)
    _, (iy, ix) = ndimage.distance_transform_edt(~mask, return_indices=True)
    rim = ndimage.binary_dilation(mask, iterations=12) & ~mask
    C[rim] = C[iy[rim], ix[rim]]
    o = bpy.data.images.new(Path(out_png).stem, res, res, float_buffer=True)
    o.pixels.foreach_set(np.concatenate([C, np.ones_like(w)], -1).astype(np.float32).ravel())
    o.file_format = 'PNG'; o.filepath_raw = str(out_png)
    o.save_render(str(out_png))          # linear float -> sRGB 8-bit through the colour management
    bpy.data.objects.remove(tgt)
    return dict(texels=int(mask.sum()), head_hits=round(float((hh & mask).sum() / max(mask.sum(), 1)), 3),
                body_hits=round(float((hb & mask).sum() / max(mask.sum(), 1)), 3))


def set_image(ob, path):
    if path is None:
        return
    img = bpy.data.images.load(str(path), check_existing=True)
    for m in ob.data.materials:
        for nd in m.node_tree.nodes:
            if nd.type == 'TEX_IMAGE':
                nd.image = img
        p = m.node_tree.nodes.get('Principled BSDF')
        if p:
            for l in list(p.inputs['Metallic'].links):
                m.node_tree.links.remove(l)
            p.inputs['Metallic'].default_value = 0.0


def weights(rest, p0, n, chin, lid):
    """Point attributes: headw (1 on the head, feathered to 0 across the neck sleeve over feather_m, 0 on the throat
    below and behind the chin: her white ruff there, not the portrait's collar) and lid."""
    V = bl.verts(rest)
    d = (V - p0) @ n
    w = 1 - smoothstep(-0.015, 0.035, d)
    throat = V[:, 1] > chin[1] - 0.004                   # behind the chin ...
    w *= 1 - np.where(throat, smoothstep(chin[2] - 0.002, chin[2] - 0.014, V[:, 2]), 0)   # ... and below it
    me = rest.data
    for name, val in (('headw', w), ('lid', lid)):
        if name in me.attributes:
            me.attributes.remove(me.attributes[name])
        me.attributes.new(name, 'FLOAT', 'POINT').data.foreach_set('value', val.astype(np.float32))


# ------------------------------------------------------------------------------------------------------------ main

EYE = dict(ball_r=0.25, proud=0.0008, open_w=0.41, open_h=0.78, tilt_deg=8.0,     # sizes x eye-centre distance
           iris_r=0.40, pupil_r=0.55, pupil_w_over_h=0.85,                          # measured on portrait p24
           iris_inner='#5a3c12', iris_outer='#94692a', iris_rim='#3a2812', sclera='#4a3a28')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--work', required=True, help='head_solid.py output dir; graft results go here too')
    ap.add_argument('--head-albedo', default=None, help="PAINT's head texture on head_mesh UVs (else the glb's own)")
    ap.add_argument('--smooth', type=int, default=12)
    ap.add_argument('--blend-rings', type=int, default=8)
    ap.add_argument('--res', type=int, default=4096)
    a = ap.parse_args(bl.args())
    work = Path(a.work)
    P = json.loads((work / 'placement.json').read_text())
    n, p0, lm = np.array(P['cut_normal_toward_body']), np.array(P['cut_point']), P['landmarks_canonical_m']
    chin = np.array(lm['chin']['xyz'])
    a.region = np.load(work / 'rest_parts.npz')['region_poly'].tolist()
    v1 = frame.ASSET / 'emma_rest_v1.blend'      # always graft onto the ungrafted rest mesh
    bpy.ops.wm.open_mainfile(filepath=str(v1 if v1.exists() else frame.ASSET / 'emma_rest.blend'))
    rest = bpy.data.objects['emma_rest']
    me = rest.data
    # the old body without its old head island = the colour source for the neck sleeve (no old face on the throat)
    old = rest.copy(); old.data = rest.data.copy(); old.name = 'emma_body_src'
    bpy.context.scene.collection.objects.link(old)
    bm = bmesh.new(); bm.from_mesh(old.data); pl = bm.faces.layers.int.get('part')
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f[pl] == HEAD], context='FACES'); bm.to_mesh(old.data); bm.free()
    old.hide_set(True); old.hide_render = True
    head, rep_head = load_head(work)
    old_to_new, rep = graft(rest, head, None, a)
    rep.update(rep_head)
    bpy.data.objects.remove(head)
    specs, lid, g = eye_sockets(rest, P, EYE)
    rep['eyes'] = specs
    rep['uv'] = unwrap_tile(rest, chin, p0, n)
    fp = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', fp)
    rep['texel_density'] = tile_density(rest, p0, n)
    rep['manifold'] = bl.manifold_report(rest)
    weights(rest, p0, n, chin, lid)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(work / 'head_placed.glb'))
    hsrc = next(o for o in bpy.data.objects if o not in before and o.type == 'MESH')
    for o in [o for o in bpy.data.objects if o not in before and o is not hsrc]:
        bpy.data.objects.remove(o)
    own = None
    for m in hsrc.data.materials:            # the head mesh's own (generated) texture, for the generated variant
        for nd in m.node_tree.nodes:
            if nd.type == 'TEX_IMAGE' and nd.image:
                own = work / 'head_own_texture.png'
                nd.image.save_render(str(own)) if not nd.image.filepath else None
                if nd.image.filepath:
                    own = Path(bpy.path.abspath(nd.image.filepath))
    rep['bake'] = {}
    for tag, himg, bimg in (('paint', a.head_albedo, ROOT / 'data/out/paint/albedo_4k.png'),
                            ('generated', own, frame.ASSET / 'albedo_generated_4k_v1.png'
                             if (frame.ASSET / 'albedo_generated_4k_v1.png').exists() else frame.ASSET / 'albedo_generated_4k.png')):
        if himg is None or not Path(bimg).exists():
            continue
        rep['bake'][tag] = {
            'head': bake_tile(rest, hsrc, old, himg, bimg, work / f'albedo_head_{tag}_4k.png', a.res, tile=1),
            'neck': bake_tile(rest, hsrc, old, himg, bimg, work / f'albedo_neck_{tag}_4k.png', a.res, tile=2)}
        shutil_copy(bimg, work / f'albedo_body_{tag}_4k.png')
    for o in (hsrc, old):
        bpy.data.objects.remove(o)
    from emma3d.asset import albedo
    albedo.group(work / 'albedo_body_paint_4k.png', work / 'albedo_head_paint_4k.png', work / 'albedo_neck_paint_4k.png')
    albedo.assign(rest)
    add_eyes(specs, EYE, g)
    np.savez(work / 'vertex_map.npz', old_to_new=old_to_new)
    bpy.ops.wm.save_as_mainfile(filepath=str(work / 'emma_rest_grafted.blend'))
    (work / 'graft.json').write_text(json.dumps(rep, indent=1, default=float))
    print(json.dumps({k: rep[k] for k in ('texel_density', 'manifold', 'bake', 'uv')}, indent=1, default=float))


def shutil_copy(a, b):
    import shutil
    shutil.copy2(a, b)


if __name__ == '__main__':
    main()
