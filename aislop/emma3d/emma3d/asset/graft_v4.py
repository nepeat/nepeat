"""Graft v4.5 (Blender): the multi-view head (head2 head_v4b, PAINT's fit of HEAD's closed solid) onto the v4.4 neck.

  env/blender emma3d/asset/graft_v4.py -- --src data/out/asset_v4/emma_rest_v44.blend --head data/out/paint/head2/head_v4b
      --work WORK [--scale-mult 1.03] [--eye-withers 0.176] [--faces 60000]
  then neck_v4.py cut --no-pockets / neck_v4_solid / neck_v4.py stitch on WORK (emma3d/asset/graft_v4.sh runs all).

What it builds (WORK/pre.blend, object emma_rest, the input of neck_v4.py cut):
  body  the v4.4 rest mesh without its head (v4.4 H) and without the front of its neck column (everything of the neck
        tile in front of a plane trim_m behind the new head's cut ring, above the neck floor), left open; what is left
        of the column is rebuilt (J). The junction solid's inside comes from WORK/body_occ.npz (v4.4, closed, minus the
        same region), WORK/head_occ.npz (the head, closed) and WORK/head_ext.npz (planes.json occ_sources).
  head  head_mesh.glb placed in the canonical frame: p = S (p_raw - eye_mid_raw) + eye_mid_target, S = HEAD's
        to_body_canonical scale x scale_mult, eye_mid_target on the line from the withers to HEAD's placement of the
        eye midpoint at --eye-withers metres (x kept). Decimated (collapse, UVs carried), UVs moved into the head tile
        (u + 1, PAINT's atlas unchanged), eye openings cut from eyes.json (balls, gaze, almond size): the vertices
        inside each almond are pushed behind the ball, so the lids overlap it and the painted eye on the skin is hidden.
  eyes  eye_L / eye_R balls (radius, centre, gaze from eyes.json) textured with PAINT's iris images (orthographic
        front view on the gaze axis, half-width = ball radius), cornea_L / cornea_R.
Also WORK/planes.json (neck_v4 planes: Ph = the head's cut plane moved ph_shift into the head, Pj = parallel to HEAD's
synthetic floor under the jaw, pj_lift above it, so the floor is J and is buried in the junction), WORK/head_ext.npz
(the head continued past its cut ring along its own surface tangents, closed: the junction solid's old surface there)
and WORK/graft.json (placement, landmarks in canonical metres, eyes).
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

from emma3d.asset import albedo, bl, frame
from emma3d.asset.neck_v4 import classify, neck_planes, side
from emma3d.asset.uv import PARTS

HEAD = PARTS.index('head')
ROOT = frame.ROOT
WITHERS = np.array([0.0073, -0.0276, 0.2651])   # head_measure.model_points on v4 (highest midline back over the shoulders)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def tile_of_faces(me):
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    return np.array([int(math.floor(uv[p.loop_start:p.loop_start + p.loop_total, 0].mean())) for p in me.polygons])


def withers_of(rest):
    """head_measure.model_points' withers: the highest midline body-tile vertex over the shoulders (y in -0.07..-0.02)."""
    V = bl.verts(rest)
    tile = np.zeros(len(V), int)
    me = rest.data
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', lv)
    np.maximum.at(tile, lv, np.floor(uv[:, 0]).astype(int))
    wi = np.flatnonzero((np.abs(V[:, 0]) < 0.025) & (V[:, 1] > -0.07) & (V[:, 1] < -0.02) & (tile == 0))
    return V[wi[np.argmax(V[wi, 2])]]


def placement(L, mult, eye_withers, lift=0.0):
    """head2's eye-mid (placed on the v4 body) carried up by the withers' lift (body_v4.py's topline raise), then
    pulled toward the (lifted) withers to eye_withers."""
    WITHERS_ = WITHERS + np.array([0, 0, lift])
    T = L['to_body_canonical']
    S = float(T['scale']) * mult
    raw = L['landmarks_raw']
    em_raw = (np.array(raw['eye_left']['xyz']) + np.array(raw['eye_right']['xyz'])) / 2
    em0 = float(T['scale']) * em_raw + np.array(T['translation_m']) + np.array([0, 0, lift])
    d = em0 - WITHERS_
    dx = d[0]
    k = math.sqrt(max(eye_withers ** 2 - dx ** 2, 1e-12)) / np.linalg.norm(d[1:])
    em1 = np.array([em0[0], *(WITHERS_[1:] + d[1:] * k)])
    f = lambda p: S * (np.asarray(p, float) - em_raw) + em1
    return S, em_raw, em0, em1, f


def import_head(path, f):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path), merge_vertices=True)     # glTF splits vertices at UV seams
    new = [o for o in bpy.data.objects if o not in before]
    h = next(o for o in new if o.type == 'MESH')
    for o in new:
        if o is not h:
            bpy.data.objects.remove(o)
    h.parent = None
    from mathutils import Matrix
    M = np.array(h.matrix_world)
    V = bl.verts(h) @ M[:3, :3].T + M[:3, 3]   # world = the raw head frame
    h.matrix_world = Matrix.Identity(4)
    h.data.vertices.foreach_set('co', f(V).astype(np.float32).ravel()); h.data.update()
    h.name = 'head_v4b'
    return h


def decimate(h, faces):
    bm = bmesh.new(); bm.from_mesh(h.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bm.to_mesh(h.data); bm.free(); h.data.update()
    n0 = len(h.data.polygons)
    if faces and faces < n0:
        m = h.modifiers.new('dec', 'DECIMATE'); m.decimate_type = 'COLLAPSE'; m.ratio = faces / n0
        m.use_collapse_triangulate = True
        bl.activate(h); bpy.ops.object.modifier_apply(modifier=m.name)
    bm = bmesh.new(); bm.from_mesh(h.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-7)
    bm.to_mesh(h.data); bm.free(); h.data.update()
    return dict(faces_in=n0, faces=len(h.data.polygons), verts=len(h.data.vertices))


def uv_check(me):
    """UV sanity after decimation: flipped faces and faces stretched across islands."""
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    flips, ratio = 0, []
    for p in me.polygons:
        t = uv[p.loop_start:p.loop_start + p.loop_total]
        a2 = 0.5 * sum(t[i, 0] * t[(i + 1) % len(t), 1] - t[i, 1] * t[(i + 1) % len(t), 0] for i in range(len(t)))
        flips += a2 < 0
        ratio.append(math.sqrt(abs(a2) / max(p.area, 1e-14)))
    r = np.array(ratio)
    med = np.median(r)
    return dict(uv_flipped=int(flips), stretch_p50=float(med), faces_over_3x=int((r > 3 * med).sum()),
                faces_under_third=int((r < med / 3).sum()))


def cut_ring(h, cp, cn, tol=2e-4):
    """Faces of the flat cap on the cut plane (normal toward the body) and the ordered ring of vertices around it."""
    me = h.data
    C = np.array([p.center[:] for p in me.polygons]); N = np.array([p.normal[:] for p in me.polygons])
    cap = (np.abs((C - cp) @ cn) < tol) & (N @ cn > 0.98)
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table(); bm.verts.ensure_lookup_table()
    capf = {bm.faces[i] for i in np.flatnonzero(cap)}
    edges = [e for e in bm.edges if sum(f in capf for f in e.link_faces) == 1]
    nb = {}
    for e in edges:
        a_, b_ = e.verts
        nb.setdefault(a_.index, []).append(b_.index); nb.setdefault(b_.index, []).append(a_.index)
    loops, seen = [], set()
    for s in nb:
        if s in seen:
            continue
        L = [s]; seen.add(s); prev = None; cur = s
        while True:
            nx = [q for q in nb[cur] if q != prev and q not in seen]
            if not nx:
                break
            prev, cur = cur, nx[0]; L.append(cur); seen.add(cur)
        loops.append(L)
    bm.free()
    # the outer ring: cap-boundary vertices, the farthest from the cap centre in each of 360 directions in the plane
    # (the cap's boundary also runs round slivers inside it that failed the flatness test)
    cand = np.unique([v for L in loops for v in L])
    V = bl.verts(h)
    P = V[cand]; c0 = P.mean(0)
    e1 = np.cross(cn, [1.0, 0, 0]); e1 /= np.linalg.norm(e1); e2 = np.cross(cn, e1)
    u, v = (P - c0) @ e1, (P - c0) @ e2
    th = np.arctan2(v, u); rr = np.hypot(u, v)
    b = ((th + np.pi) / (2 * np.pi) * 360).astype(int) % 360
    ring = [cand[np.flatnonzero(b == k)[np.argmax(rr[b == k])]] for k in range(360) if (b == k).any()]
    return cap, np.array(ring), dict(cap_faces=int(cap.sum()), ring_verts=len(ring), loops=len(loops))


def head_extension(h, ring, cn, length=0.016, step=0.002, inner=(0.003, 0.010)):
    """The head continued past its cut ring: each ring vertex moves along the head surface's own direction there (ring
    point minus the mean of the head surface 3-10 mm in front of the cut, within 8 mm), smoothed round the ring;
    rings every 2 mm out to length, closed with flat caps at both ends. Canonical metres, outward-facing."""
    V = bl.verts(h)
    R = V[ring]
    cp = R.mean(0)
    s = (V - cp) @ cn
    band = V[(s < -inner[0]) & (s > -inner[1])]
    from scipy.spatial import cKDTree
    kd = cKDTree(band)
    T = []
    for p in R:
        idx = kd.query_ball_point(p, 0.008)
        m = band[idx].mean(0) if idx else p - cn * 0.005
        t = p - m; t /= np.linalg.norm(t)
        T.append(t)
    T = np.array(T)
    for _ in range(6):                          # smooth round the ring
        T = 0.5 * T + 0.25 * (np.roll(T, 1, 0) + np.roll(T, -1, 0))
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    T = T / np.maximum(T @ cn, 0.35)[:, None]    # one step = 'step' metres along the cut normal
    n = len(R); K = int(round(length / step))
    rings = [R + T * (k * step) for k in range(K + 1)]
    rings[0] = R - T * 0.001                     # start 1 mm inside the head: no seam of the two solids on the cap
    P = np.concatenate(rings + [R.mean(0)[None], rings[-1].mean(0)[None]])
    F = []
    for k in range(K):
        a0, b0 = k * n, (k + 1) * n
        for i in range(n):
            j = (i + 1) % n
            F += [[a0 + i, a0 + j, b0 + j], [a0 + i, b0 + j, b0 + i]]
    c0, c1 = len(P) - 2, len(P) - 1
    for i in range(n):
        j = (i + 1) % n
        F += [[c0, j, i]]
        F += [[c1, K * n + i, K * n + j]]
    F = np.array(F)
    # orient outward: signed volume > 0
    v = np.einsum('ij,ij->i', P[F[:, 0]], np.cross(P[F[:, 1]], P[F[:, 2]])).sum()
    if v < 0:
        F = F[:, ::-1]
    Tu = T / np.linalg.norm(T, axis=1, keepdims=True)
    return P, F, R, Tu, dict(rings=K, ring_verts=n, tangent_dot_normal_p10=float(np.percentile((T / np.linalg.norm(T, axis=1, keepdims=True)) @ cn, 10)))


def eye_frame(g):
    ex = np.array([1.0, 0, 0]) - g[0] * g; ex /= np.linalg.norm(ex)
    ez = np.cross(g, ex); ez /= np.linalg.norm(ez)
    if ez[2] < 0:
        ez = -ez
    return ex, ez


def eye_sockets(h, eyes, cfg, iod, mid_x):
    """Almond openings round each eye's gaze axis (PAINT's eye cfg: width open_w iod, height open_h of that, outer corner
    up tilt_deg). Head vertices inside the almond go behind the ball's centre (so the lids overlap the ball, proud < 0);
    the lid margin is pulled onto the almond. Returns per-vertex lid weight (1 on the rim)."""
    from mathutils.bvhtree import BVHTree
    me = h.data
    V = bl.verts(h)
    tree = BVHTree.FromPolygons([Vector(p) for p in V], [tuple(p.vertices) for p in me.polygons])
    lid = np.zeros(len(V))
    out = {}
    for k, e in eyes.items():
        C, r, g = e['centre'], e['radius'], e['gaze']
        ex, ez = eye_frame(g)
        hit = tree.ray_cast(Vector((C + g * 0.04).tolist()), Vector((-g).tolist()), 0.08)
        s = np.array(hit[0]) if hit[0] is not None else C + g * r
        A = 0.5 * cfg['open_w'] * iod; B = cfg['open_h'] * A
        th = math.radians(cfg['tilt_deg']) * (1 if C[0] > mid_x else -1)       # outer corner up
        d = V - s
        a, b = d @ ex, d @ ez
        a, b = a * math.cos(th) + b * math.sin(th), -a * math.sin(th) + b * math.cos(th)
        rho = np.sqrt((a / A) ** 2 + (b / B) ** 2)
        near = (np.abs(d @ g) < 1.5 * r) & (rho < 2.0)
        inside = near & (rho < 1.0)
        V[inside] = C - g * (0.35 * r) + 0.8 * (np.outer(d[inside] @ ex, ex) + np.outer(d[inside] @ ez, ez))
        lid = np.maximum(lid, np.where(near, 1 - smoothstep(0.0, 0.35, np.abs(rho - 1.05)), 0))
        rim = near & (rho >= 1.0) & (rho < 1.5)
        k_ = rho[rim]
        tgt = 1.0 + (k_ - 1.0) * 0.5
        V[rim] -= (1 - tgt / k_)[:, None] * (np.outer(d[rim] @ ex, ex) + np.outer(d[rim] @ ez, ez))
        out[k] = dict(surface=s.round(5).tolist(), surface_to_centre_mm=float(np.linalg.norm(s - C) * 1e3),
                      opening_half_mm=[float(A * 1e3), float(B * 1e3)], moved_verts=int(inside.sum()), rim_verts=int(rim.sum()))
    me.vertices.foreach_set('co', V.astype(np.float32).ravel()); me.update()
    return lid, out


def eye_material(name, img_path):
    m = bpy.data.materials.new(name)
    nt = m.node_tree; p = nt.nodes['Principled BSDF']
    p.inputs['Roughness'].default_value = 0.3
    t = nt.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(str(img_path), check_existing=True)
    t.image.colorspace_settings.name = 'sRGB'; t.extension = 'EXTEND'
    uvn = nt.nodes.new('ShaderNodeUVMap'); uvn.uv_map = 'UVMap'
    nt.links.new(uvn.outputs[0], t.inputs['Vector']); nt.links.new(t.outputs['Color'], p.inputs['Base Color'])
    return m


def add_eyes(eyes, eye_dir):
    """Balls with PAINT's iris textures: UV = orthographic front view along the gaze (u to her left = image right,
    v up), half-width = ball radius, so the texture's iris (0.84 of the half-width) sits on the ball's front."""
    cor = bpy.data.materials.new('emma_cornea')
    p = cor.node_tree.nodes['Principled BSDF']
    p.inputs['Roughness'].default_value = 0.0; p.inputs['Transmission Weight'].default_value = 1.0
    p.inputs['IOR'].default_value = 1.376
    obs = []
    for k, e in eyes.items():
        sd = 'L' if k == 'eye_left' else 'R'
        C, r, g = e['centre'], e['radius'], e['gaze']
        ex, ez = eye_frame(g)
        for name, rad, mat in ((f'eye_{sd}', r, eye_material(f'emma_eye_{sd}', eye_dir / f'iris_{sd}.png')),
                               (f'cornea_{sd}', 1.03 * r, cor)):
            bm = bmesh.new()
            bmesh.ops.create_uvsphere(bm, u_segments=64, v_segments=32, radius=rad)
            # pole on the gaze axis: rotate local +z to g
            R = np.column_stack([ex, np.cross(g, ex), g])      # local x->ex, y, z->g
            for v in bm.verts:                          # object at the ball's centre, mesh local
                v.co = Vector((R @ np.array(v.co[:])).tolist())
            uvl = bm.loops.layers.uv.new('UVMap')
            for f in bm.faces:
                f.smooth = True
                for l in f.loops:
                    d = np.array(l.vert.co[:])
                    l[uvl].uv = (0.5 + 0.5 * (d @ ex) / r, 0.5 + 0.5 * (d @ ez) / r)
            me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
            o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
            o.location = Vector(C.tolist())
            me.materials.append(mat)
            obs.append(o)
    return obs


def sample_albedo(img_path, uv):
    img = bpy.data.images.load(str(img_path), check_existing=True)
    W_, H_ = img.size
    px = np.empty(W_ * H_ * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(H_, W_, 4)[..., :3]
    x = np.clip((uv[:, 0] % 1.0) * W_, 0, W_ - 1).astype(int); y = np.clip(uv[:, 1] * H_, 0, H_ - 1).astype(int)
    c = px[y, x]
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def body_without_head(rest, c44, cut_pt, cut_n, trim_m, floor_pl):
    """Remove v4.4's head and the front of its neck column; close the hole."""
    me = rest.data
    tile = tile_of_faces(me)
    C = np.array([p.center[:] for p in me.polygons])
    lab44 = classify(C, c44)
    front = ((C - cut_pt) @ cut_n < trim_m) & (side(C, floor_pl) < 0)
    gone = ((tile == 1) & (lab44 == 1)) | ((tile == 2) & front) | ((tile == 1) & front & (lab44 != 0))
    at = me.attributes.new('src_index', 'INT', 'POINT'); at.data.foreach_set('value', np.arange(len(me.vertices), dtype=np.int32))
    n0 = len(me.vertices)
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in np.flatnonzero(gone)], context='FACES_ONLY')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(me); bm.free(); me.update()
    src = np.empty(len(me.vertices), np.int32); me.attributes['src_index'].data.foreach_get('value', src)
    me.attributes.remove(me.attributes['src_index'])
    src_to_pre = np.full(n0, -1, np.int64); src_to_pre[src] = np.arange(len(src))
    return dict(removed_faces=int(gone.sum())), src_to_pre


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', required=True)
    ap.add_argument('--head', required=True)
    ap.add_argument('--eye-dir', default=str(ROOT / 'data/out/paint/head2/eyes'))
    ap.add_argument('--planes44', default=str(ROOT / 'data/out/asset_v4/neckwork_v44/neck_planes.json'))
    ap.add_argument('--neck-img', default=str(ROOT / 'data/out/asset_v4/neckwork_v44/albedo_neck_paint_4k.png'))
    ap.add_argument('--work', required=True)
    ap.add_argument('--scale-mult', type=float, default=1.03)
    ap.add_argument('--eye-withers', type=float, default=0.176)
    ap.add_argument('--faces', type=int, default=60000)
    ap.add_argument('--ph-shift-mm', type=float, default=2.0)
    ap.add_argument('--pj-lift-mm', type=float, default=3.0)
    ap.add_argument('--trim-mm', type=float, default=15.0)
    ap.add_argument('--ext-mm', type=float, default=16.0)
    ap.add_argument('--planes', default=None, help='extra neck_v4 plane keys (JSON) merged over the computed ones')
    a = ap.parse_args(bl.args())
    work = Path(a.work); work.mkdir(parents=True, exist_ok=True)
    hd = Path(a.head)
    L = json.loads((hd / 'landmarks.json').read_text())
    E = json.loads((hd / 'eyes.json').read_text())
    bpy.ops.wm.open_mainfile(filepath=a.src)
    wth = withers_of(bpy.data.objects['emma_rest'])
    lift = max(0.0, float(wth[2] - WITHERS[2]))
    S, em_raw, em0, em1, f = placement(L, a.scale_mult, a.eye_withers, lift)
    wth = WITHERS + np.array([0, 0, lift])
    rep = dict(withers=wth.round(4).tolist(), withers_lift_m=lift, scale=S, scale_mult=a.scale_mult, eye_mid_head2=em0.round(5).tolist(), eye_mid=em1.round(5).tolist(),
               moved_mm=float(np.linalg.norm(em1 - em0) * 1e3),
               eye_withers_m=float(np.linalg.norm(em1 - wth)), eye_withers_head2_m=float(np.linalg.norm(em0 - wth)))
    for o in [o for o in bpy.data.objects if o.name.startswith(('eye_', 'cornea_')) or o.name == 'emma_src']:
        bpy.data.objects.remove(o)
    rest = bpy.data.objects['emma_rest']
    albedo.set_images(neck=a.neck_img, head=hd / 'albedo_head_v4b_4k.png')
    # --- the new head
    h = import_head(hd / 'head_mesh.glb', f)
    cut = L['cut_plane_raw']
    cut_n = np.array(cut['normal_toward_body'], float); cut_n /= np.linalg.norm(cut_n)
    cut_pt = f(cut['point'])
    cap, ring, rep['cap'] = cut_ring(h, cut_pt, cut_n)          # on the full-resolution solid (its cap is exact)
    P, F, Rr, Tr, rep['extension'] = head_extension(h, ring, cut_n, length=a.ext_mm * 1e-3)
    np.savez(work / 'head_ext.npz', V=P, F=F)
    np.savez(work / 'head_ring.npz', R=Rr, T=Tr, n=cut_n)
    rep['uv_full'] = uv_check(h.data)
    rep['decimate'] = decimate(h, a.faces)
    rep['uv'] = uv_check(h.data)
    lmc = {k: f(v['xyz']).tolist() for k, v in L['landmarks_raw'].items()}
    iod = float(np.linalg.norm(np.array(lmc['eye_left']) - np.array(lmc['eye_right'])))
    mid_x = (lmc['eye_left'][0] + lmc['eye_right'][0]) / 2
    eyes = {}
    for k in ('eye_left', 'eye_right'):
        e = E[k]
        g = np.array(e['gaze_raw'], float); g /= np.linalg.norm(g)
        eyes[k] = dict(centre=f(e['mesh_centre_raw']), radius=float(e['mesh_radius_raw']) * S, gaze=g)
    lid, rep['sockets'] = eye_sockets(h, eyes, E['graft_eye_cfg'], iod, mid_x)
    rep['eyes'] = {k: dict(centre=v['centre'].round(5).tolist(), radius_mm=v['radius'] * 1e3, gaze=v['gaze'].round(4).tolist())
                   for k, v in eyes.items()}
    rep['iod_m'] = iod
    add_eyes(eyes, Path(a.eye_dir))
    # head attributes + tile
    me = h.data
    uv = np.empty(len(me.loops) * 2); me.uv_layers[0].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', lv)
    vuv = np.zeros((len(me.vertices), 2)); vuv[lv] = uv
    col = sample_albedo(hd / 'albedo_head_v4b_4k.png', vuv)
    uv[:, 0] += 1.0
    me.uv_layers[0].name = 'UVMap'
    me.uv_layers['UVMap'].data.foreach_set('uv', uv.ravel())
    for nm, typ, dom in (('headw', 'FLOAT', 'POINT'), ('lid', 'FLOAT', 'POINT'), ('bodycol', 'FLOAT_COLOR', 'POINT'),
                         ('part', 'INT', 'FACE')):
        if nm not in me.attributes:
            me.attributes.new(nm, typ, dom)
    me.attributes['headw'].data.foreach_set('value', np.ones(len(me.vertices), np.float32))
    me.attributes['lid'].data.foreach_set('value', lid.astype(np.float32))
    me.attributes['bodycol'].data.foreach_set('color', np.concatenate([col, np.ones((len(col), 1))], 1).astype(np.float32).ravel())
    me.attributes['part'].data.foreach_set('value', np.full(len(me.polygons), HEAD, np.int32))
    me.materials.clear(); me.materials.append(rest.data.materials[0])
    np.savez(work / 'head_occ.npz', V=bl.verts(h), F=bl.tris(h))
    # head-local landmark vertex ids (nearest head vertex) before joining
    from scipy.spatial import cKDTree
    HV = bl.verts(h)
    lm_vid = {k: int(cKDTree(HV).query(v)[1]) for k, v in lmc.items()}
    # --- the body without the v4.4 head and column front
    c44 = json.loads(Path(a.planes44).read_text())
    np.savez(work / 'body_occ.npz', V=bl.verts(rest), F=bl.tris(rest))   # v4.4, closed
    floor_pl = c44['neck_floor']
    rep['body'], src_to_pre = body_without_head(rest, c44, cut_pt, cut_n, a.trim_mm * 1e-3, floor_pl)
    np.savez(work / 'src_to_pre.npz', src_to_pre=src_to_pre)     # source (v4.4 / v4.4b) vertex -> pre.blend vertex, -1 = removed
    n_body = len(rest.data.vertices)
    bpy.ops.object.select_all(action='DESELECT')
    h.select_set(True); rest.select_set(True); bpy.context.view_layer.objects.active = rest
    bpy.ops.object.join()
    rest = bpy.data.objects['emma_rest']
    lm_vid = {k: v + n_body for k, v in lm_vid.items()}
    # --- planes
    # HEAD's floor (solid.py): z = z0 + slope * y in the raw frame, fitted on its down-facing faces
    me = rest.data
    pid = np.array([p.index for p in me.polygons if min(p.vertices) >= n_body])
    Cn = np.array([me.polygons[i].center[:] for i in pid]); Nn = np.array([me.polygons[i].normal[:] for i in pid])
    down = (Nn[:, 2] < -0.97) & ((Cn - cut_pt) @ cut_n < -0.004)
    A_ = np.c_[Cn[down, 1], np.ones(down.sum())]
    kf = np.linalg.lstsq(A_, Cn[down, 2], rcond=None)[0]
    rep['floor'] = dict(faces=int(down.sum()), slope_deg=float(math.degrees(math.atan(kf[0]))), z_at_chin=float(kf[0] * lmc['chin'][1] + kf[1]),
                        y_range=[float(Cn[down, 1].min()), float(Cn[down, 1].max())])
    lift = a.pj_lift_mm * 1e-3
    jf = [0.0, float(lmc['chin'][1]), float(kf[0] * lmc['chin'][1] + kf[1] + lift)]
    # back end of the jaw plane: the bottom edge of the cut ring (where the cap meets the floor region), lifted, so
    # the head's whole underside behind the chin (floor and the bottom-back corner under the cap) is J and is rebuilt
    eyv = np.array([0.0, -cut_n[2], cut_n[1]]); eyv = eyv if eyv[2] > 0 else -eyv
    hv_ = (Rr - Rr.mean(0)) @ eyv
    low = Rr[hv_ < hv_.min() + 0.002]
    jb = [0.0, float(low[:, 1].mean()), float(max(low[:, 2].mean(), kf[0] * low[:, 1].mean() + kf[1]) + lift)]
    rep['jaw_plane'] = dict(front=jf, back=jb)
    ph0 = cut_pt - cut_n * (a.ph_shift_mm * 1e-3)
    tdir = np.array([0.0, -cut_n[2], cut_n[1]])          # in the plane, in y-z
    HVc = bl.verts(rest)[n_body:]
    hc = HVc.mean(0)
    cfg = dict(column='hermite', hermite_ring='head_ring.npz', hull_below_jaw=True, blend_body_m=0.03, loft_p=2.0, loft_ext=[0.1, 0.25],
               occiput=(ph0 + 0.05 * tdir).tolist(), jaw_angle=(ph0 - 0.05 * tdir).tolist(),
               jaw_front=jf, jaw_back=jb, head_centre=hc.round(5).tolist(),
               head_radius=float(np.linalg.norm(HVc - hc, axis=1).max() * 1.02),
               occ_sources=[dict(npz='body_occ.npz', clip=[dict(point=(cut_pt + cut_n * a.trim_mm * 1e-3).tolist(), normal=cut_n.tolist()),
                                                            floor_pl]),
                            dict(npz='head_occ.npz'), dict(npz='head_ext.npz')],
               blend_head_m=0.012, blend_jaw_m=0.004, blend_near=False, close_vox=5, sigma_vox=9.0, hermite_tension=0.6,
               loft_head_ph_only=True)
    if a.planes:
        cfg.update(json.loads(Path(a.planes).read_text()))
    (work / 'planes.json').write_text(json.dumps(cfg, indent=1))
    c = neck_planes(cfg)
    rep['check'] = dict(cut_plane_vs_Ph_deg=float(math.degrees(math.acos(min(1, abs(np.dot(c['Ph']['normal'], cut_n)))))))
    rep['landmarks_canonical_m'] = {k: np.round(v, 5).tolist() for k, v in lmc.items()}
    rep['landmark_vertex_ids_pre'] = lm_vid
    rep['n_body_pre'] = n_body
    bpy.ops.wm.save_as_mainfile(filepath=str(work / 'pre.blend'))
    (work / 'graft.json').write_text(json.dumps(rep, indent=1, default=float))
    print('GRAFT', json.dumps(rep, default=float))


if __name__ == '__main__':
    main()
