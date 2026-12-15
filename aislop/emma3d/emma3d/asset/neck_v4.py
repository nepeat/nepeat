"""Neck v4 (Blender): replace the junction between the skull base and the shoulders by one smooth, thick, short column.

The grafted rest mesh is cut by four planes (canonical frame, see neck_planes()):
  Pb  shoulder plane through the withers and the front of the forelegs' tops (normal toward the body)
  Pz  leg plane z = leg_z (below it the forelegs are kept as they are)
  Ph  skull-base plane through the occiput and the jaw angles (normal from the head toward the body)
  Pj  jaw plane under the head (normal down): the plate under the jaw is not kept
  H = in front of Ph and above Pj (the head), J = in front of Pb, above Pz, not H (the junction, rebuilt), B = the rest.
All cuts are exact (bmesh bisect), so every rim lies on a plane. neck_v4_solid.py builds the new junction surface as the
level set of: the original surface near every rim (so the new surface leaves B and H exactly where they end), blended
over 8 mm into a smooth union of the body below the neck, the head, and the convex hull of the two rims (no groove: the
column is as wide as the skull and the shoulders it joins). Here (stitch) it is clipped by the same planes, zipped to the
rims, relaxed, unwrapped into the neck tile (u in [2, 3]), coloured from the old surface, and the fur attributes and
vertex groups are copied over by nearest vertex.

  env/blender emma3d/asset/neck_v4.py -- cut    --src BLEND --work DIR [--planes JSON]
  env/run base python -m emma3d.asset.neck_v4_solid --work DIR
  env/blender emma3d/asset/neck_v4.py -- stitch --src BLEND --work DIR --out BLEND
  (emma3d/asset/neck_v4.sh SRC WORK OUT runs all three)
Vertex order: B and H vertices first (old relative order), then the new junction vertices. Body (tile 0) and head (tile 1)
UVs are kept; the neck tile (u in [2, 3]) is new. vertex_map.npz: old_to_new (-1 = removed with J).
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

from emma3d.asset import bl
from emma3d.asset.graft_head import boundary_loops, sleeve, taubin

HEADPART = 1


def plane_from_line(p, q, side):
    """A plane containing the X axis direction and the (y, z) line p -> q; normal (in y-z) toward the point side."""
    p, q, side = map(lambda v: np.array(v, float), (p, q, side))
    d = q - p; d[0] = 0; d /= np.linalg.norm(d)
    n = np.array([0.0, -d[2], d[1]])
    if (side - p) @ n < 0:
        n = -n
    return dict(point=p.tolist(), normal=n.tolist())


def neck_planes(cfg=None):
    """Defaults measured on the v3.2 rest mesh (side and bottom views with a 1 cm grid): override with a JSON of the
    same keys. Normals: Pb toward the body (+y), Pz down, Ph toward the body, Pj down (away from the head)."""
    c = dict(withers=[0, -0.050, 0.262], foreleg_top=[0, -0.090, 0.065], leg_z=0.065,
             occiput=[0, -0.168, 0.215], jaw_angle=[0, -0.178, 0.135],
             jaw_front=[0, -0.222, 0.137], jaw_back=[0, -0.168, 0.163], head_centre=[0.02, -0.205, 0.175],
             head_radius=0.10, blend_m=0.014, hull=True, sigma_vox=7.0, h=0.0012, step=2,
             floor_front=[0, -0.20, 0.118], floor_back=[0, -0.09, 0.112])
    c.update(cfg or {})
    c['neck_floor'] = plane_from_line(c['floor_front'], c['floor_back'], [0, -0.15, 0.0])   # normal down: below = chest
    c['Pb'] = plane_from_line(c['withers'], c['foreleg_top'], [0, 0.2, 0.15])
    c['Pz'] = dict(point=[0, 0, c['leg_z']], normal=[0, 0, -1.0])
    c['Ph'] = plane_from_line(c['occiput'], c['jaw_angle'], [0, 0.0, 0.17])
    c['Pj'] = plane_from_line(c['jaw_front'], c['jaw_back'], [0, -0.2, 0.0])
    return c


def side(P, pl):
    return (np.asarray(P) - np.array(pl['point'])) @ np.array(pl['normal'])


def classify(C, c):
    """Face centroids -> 0 = B (kept body), 1 = H (kept head), 2 = J (rebuilt)."""
    near = np.linalg.norm(C - np.array(c['head_centre']), axis=1) < c['head_radius']
    H = (side(C, c['Ph']) < 0) & (side(C, c['Pj']) < 0) & near
    J = (side(C, c['Pb']) < 0) & (side(C, c['Pz']) < 0) & ~H
    return np.where(H, 1, np.where(J, 2, 0))


def face_components(faces):
    """Connected components (edge-adjacent) of a set of BMFaces."""
    fs, seen, comps = set(faces), set(), []
    for f in faces:
        if f in seen:
            continue
        st, comp = [f], []
        seen.add(f)
        while st:
            g = st.pop(); comp.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h in fs and h not in seen:
                        seen.add(h); st.append(h)
        comps.append(comp)
    return comps


def relabel(bm, flab, small=60, pockets=True):
    """Clean regions: H = its largest piece (other H pieces -> J); J pieces that do not reach B (pockets inside the
    head) -> H (unless pockets=False: a head that is its own closed piece, whose cap and floor are J and touch only H);
    tiny pieces of any label -> the label most of their neighbours have."""
    def neighbours(comp):
        cs = set(comp); cnt = {}
        for f in comp:
            for e in f.edges:
                for h in e.link_faces:
                    if h not in cs:
                        cnt[h[flab]] = cnt.get(h[flab], 0) + 1
        return cnt
    moved = {}
    for _ in range(3):
        for lab in (1, 2, 0):
            comps = sorted(face_components([f for f in bm.faces if f[flab] == lab]), key=len, reverse=True)
            for k, comp in enumerate(comps):
                nb = neighbours(comp)
                new = None
                if len(comp) < small and nb:
                    new = max(nb, key=nb.get)
                elif lab == 1 and k > 0:
                    new = 2
                elif pockets and lab == 2 and 0 not in nb and 1 in nb:
                    new = 1
                if new is not None and new != lab:
                    for f in comp:
                        f[flab] = new
                    moved[f'{lab}->{new}'] = moved.get(f'{lab}->{new}', 0) + len(comp)
    return moved


def bisect(bm, c, verts_filter=None):
    for k in ('Pb', 'Pz', 'Ph', 'Pj'):
        pl = c[k]
        geom = [f for f in bm.faces] + [e for e in bm.edges] + [v for v in bm.verts]
        if verts_filter is not None:
            ok = {v for v in bm.verts if verts_filter(np.array(v.co[:]))}
            geom = [f for f in bm.faces if all(v in ok for v in f.verts)]
            geom = geom + list({e for f in geom for e in f.edges}) + list({v for f in geom for v in f.verts})
        bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-6, plane_co=Vector(pl['point']), plane_no=Vector(pl['normal']))


def roi(c):
    lo = np.array([-0.2, -0.40, c['leg_z'] - 0.03]); hi = np.array([0.2, -0.02, 0.40])
    return lambda p: bool(np.all(p > lo) and np.all(p < hi))


def face_centres(bm):
    return np.array([f.calc_center_median()[:] for f in bm.faces])


def cut(a):
    bpy.ops.wm.open_mainfile(filepath=a.src)
    rest = bpy.data.objects['emma_rest']
    work = Path(a.work); work.mkdir(parents=True, exist_ok=True)
    c = neck_planes(json.loads(Path(a.planes).read_text()) if a.planes else None)
    me = rest.data
    n_old = len(me.vertices)
    bm = bmesh.new(); bm.from_mesh(me)
    idl = bm.verts.layers.int.new('old_index')
    for v in bm.verts:
        v[idl] = v.index
    orig = np.array([v.co[:] for v in bm.verts])
    bisect(bm, c, roi(c))
    for v in bm.verts:                     # vertices the cuts made have no source vertex
        if v[idl] < 0 or v[idl] >= len(orig) or np.abs(np.array(v.co[:]) - orig[v[idl]]).max() > 1e-9:
            v[idl] = -1
    bm.faces.ensure_lookup_table()
    lab = classify(face_centres(bm), c)
    flab = bm.faces.layers.int.new('neck_label')
    for f, l in zip(bm.faces, lab):
        f[flab] = int(l)
    moved = relabel(bm, flab, pockets=not a.no_pockets)
    print('RELABEL', moved)
    bm.to_mesh(me); bm.free(); me.update()
    bpy.ops.wm.save_as_mainfile(filepath=str(work / 'cut.blend'))
    V = bl.verts(rest); F = bl.tris(rest)
    me.calc_loop_triangles()
    tl = np.array([me.attributes['neck_label'].data[t.polygon_index].value for t in me.loop_triangles])
    # rim points: vertices shared by J and B / J and H faces
    fl = np.array([me.attributes['neck_label'].data[i].value for i in range(len(me.polygons))])
    vb, vh, vj = (np.zeros(len(V), bool) for _ in range(3))
    for p in me.polygons:
        tgt = (vb, vh, vj)[[0, 1, 2].index(fl[p.index])]
        tgt[list(p.vertices)] = True
    np.savez(work / 'cut.npz', V=V, F=F, tri_label=tl, rim_b=np.flatnonzero(vb & vj), rim_h=np.flatnonzero(vh & vj),
             n_old=n_old)
    (work / 'neck_planes.json').write_text(json.dumps(c, indent=1))
    print('CUT', json.dumps(dict(faces={k: int((fl == i).sum()) for i, k in enumerate('BHJ')},
                                 rim_b=int((vb & vj).sum()), rim_h=int((vh & vj).sum()))))


# ---------------------------------------------------------------------------------------------------------- stitch

def load_ply(path):
    bpy.ops.wm.ply_import(filepath=str(path))
    return bpy.context.selected_objects[0]


def sample_colour(src, P):
    """Linear RGB of src's EmmaAlbedo texture (tile chosen by floor(u)) at the closest point of each P."""
    from mathutils.bvhtree import BVHTree
    from mathutils.interpolate import poly_3d_calc
    from emma3d.asset import albedo
    sm = src.data
    sV = [v.co.copy() for v in sm.vertices]
    tree = BVHTree.FromPolygons(sV, [tuple(p.vertices) for p in sm.polygons])
    uv = np.empty(len(sm.loops) * 2); sm.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    imgs = {}
    for t, nm in enumerate(albedo.TILES):
        node = next(n for n in bpy.data.node_groups[albedo.NAME].nodes if n.type == 'TEX_IMAGE' and n.name.endswith(nm)) \
            if any(n.type == 'TEX_IMAGE' and n.name.endswith(nm) for n in bpy.data.node_groups[albedo.NAME].nodes) else None
        img = node.image if node else None
        if img is None:
            continue
        W_, H_ = img.size
        px = np.empty(W_ * H_ * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(H_, W_, 4)[..., :3]
        imgs[t] = (W_, H_, px if img.colorspace_settings.name != 'sRGB' else np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4))
    col = np.ones((len(P), 3), np.float32) * 0.8
    for i, p in enumerate(P):
        loc, _, fi, _ = tree.find_nearest(Vector(p))
        poly = sm.polygons[fi]
        w = poly_3d_calc([sV[v] for v in poly.vertices], loc)
        u = sum(wj * uv[poly.loop_start + j] for j, wj in enumerate(w))
        t = int(math.floor(uv[poly.loop_start:poly.loop_start + poly.loop_total, 0].mean()))
        if t in imgs:
            W_, H_, px = imgs[t]
            x, y = int(np.clip((u[0] - t) * W_, 0, W_ - 1)), int(np.clip(u[1] * H_, 0, H_ - 1))
            col[i] = px[y, x]
    return col


def bilaplace_fair(bm, c, pb_m, ph_m, pj_m=0.0):
    """Thin-plate fairing (uniform bilaplacian, boundary held) of two bands: |distance to Pb| < pb_m above the leg
    plane (the shoulder seam, where the column meets the body: removes the cross ridge), and |distance to Ph| < ph_m
    near the head (the ring where the column meets the head). Positions only: UVs, attributes and colours ride along."""
    from scipy import sparse
    from scipy.sparse.linalg import spsolve
    bm.verts.index_update(); bm.verts.ensure_lookup_table()
    X = np.array([v.co[:] for v in bm.verts])
    E = np.array([[e.verts[0].index, e.verts[1].index] for e in bm.edges])
    n = len(X)
    A = sparse.coo_matrix((np.ones(2 * len(E)), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(n, n)).tocsr()
    deg = np.asarray(A.sum(1)).ravel()
    L = sparse.diags(1.0 / np.maximum(deg, 1)) @ A - sparse.eye(n)
    sb, sz, sh = side(X, c['Pb']), side(X, c['Pz']), side(X, c['Ph'])
    near = np.linalg.norm(X - np.array(c['head_centre']), axis=1) < c['head_radius'] * 1.2
    free = np.zeros(n, bool)
    if pb_m > 0:
        free |= (np.abs(sb) < pb_m) & (sz < -0.01)
    if ph_m > 0:
        free |= (np.abs(sh) < ph_m) & near & (side(X, c['Pj']) < 0.01)
    if pj_m > 0:                           # the seam under the jaw, where the throat meets the head
        free |= (np.abs(side(X, c['Pj'])) < pj_m) & near & (sh < 0.01)
    bnd = np.array([v.is_boundary for v in bm.verts])
    free &= ~bnd
    L2 = (L @ L).tocsr()
    fi, bi = np.flatnonzero(free), np.flatnonzero(~free)
    M = L2[fi][:, fi].tocsc(); rhs = -(L2[fi][:, bi] @ X[bi])
    Y = np.column_stack([spsolve(M, rhs[:, k]) for k in range(3)])
    moved = np.linalg.norm(Y - X[fi], axis=1)
    for i, y in zip(fi, Y):
        bm.verts[i].co = y
    return dict(free_verts=int(len(fi)), moved_mm_p50=float(np.median(moved) * 1e3), moved_mm_max=float(moved.max() * 1e3))


def stitch(a):
    work = Path(a.work)
    c = json.loads((work / 'neck_planes.json').read_text())
    bpy.ops.wm.open_mainfile(filepath=str(work / 'cut.blend'))
    rest = bpy.data.objects['emma_rest']
    me = rest.data
    src = rest.copy(); src.data = rest.data.copy(); src.name = 'neck_src'      # old surface: colours, attributes
    bpy.context.scene.collection.objects.link(src); src.hide_render = True
    n_old = int(np.load(work / 'cut.npz')['n_old'])
    # junction surface: clip by the same planes, keep J, largest piece, drop the ring touching the clip
    jn = load_ply(work / 'junction_raw.ply'); jn.name = 'junction'
    jb = bmesh.new(); jb.from_mesh(jn.data)
    bmesh.ops.remove_doubles(jb, verts=jb.verts, dist=1e-7)
    bisect(jb, c)
    jb.faces.ensure_lookup_table()
    JC = face_centres(jb)
    lab = classify(JC, c)
    # pockets the cut relabelled: where the new surface lies on the old one (< 5 mm), follow the old face's label
    from mathutils.bvhtree import BVHTree
    mV = [v.co.copy() for v in me.vertices]
    mtree = BVHTree.FromPolygons(mV, [tuple(p.vertices) for p in me.polygons])
    mlab = np.array([d.value for d in me.attributes['neck_label'].data])
    for i, p in enumerate(JC):
        if lab[i] == 2 and not a.no_pockets:
            loc, _, fi, d = mtree.find_nearest(Vector(p))
            if fi is not None and d < 0.005 and mlab[fi] != 2:
                lab[i] = mlab[fi]
    bmesh.ops.delete(jb, geom=[f for f, l in zip(jb.faces, lab) if l != 2], context='FACES')
    # largest connected piece
    jb.faces.ensure_lookup_table()
    seen, comps = set(), []
    for f in jb.faces:
        if f in seen:
            continue
        st, comp = [f], []
        seen.add(f)
        while st:
            g = st.pop(); comp.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h not in seen:
                        seen.add(h); st.append(h)
        comps.append(comp)
    keep = max(comps, key=len)
    ks = set(keep)
    bmesh.ops.delete(jb, geom=[f for f in jb.faces if f not in ks], context='FACES')
    for _ in range(a.drop_rings):
        bnd = {v for v in jb.verts if v.is_boundary}
        bmesh.ops.delete(jb, geom=list({f for v in bnd for f in v.link_faces}), context='FACES')
    bmesh.ops.delete(jb, geom=[v for v in jb.verts if not v.link_faces], context='VERTS')
    bmesh.ops.dissolve_degenerate(jb, edges=jb.edges[:], dist=1e-5)
    # main mesh: drop J
    bm = bmesh.new(); bm.from_mesh(me)
    flab = bm.faces.layers.int.get('neck_label')
    play = bm.faces.layers.int.get('part')
    oil = bm.verts.layers.int.get('old_index')
    idl = bm.verts.layers.int.new('cut_index')
    for v in bm.verts:
        v[idl] = v.index
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f[flab] == 2], context='FACES_ONLY')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    rims = boundary_loops(bm)
    vmap = {}
    for v in jb.verts:
        nv = bm.verts.new(v.co); nv[idl] = -2; vmap[v] = nv
    jfaces = []
    for f in jb.faces:
        nf = bm.faces.new([vmap[v] for v in f.verts]); nf[play] = HEADPART; nf[flab] = 2; jfaces.append(nf)
    jl = [[vmap[v] for v in L] for L in boundary_loops(jb)]
    jb.free()
    info = dict(rims=[len(r) for r in rims], junction_loops=[len(r) for r in jl])
    print('LOOPS', [(len(r), np.round(np.mean([v.co[:] for v in r], 0), 3).tolist()) for r in rims],
          [(len(r), np.round(np.mean([v.co[:] for v in r], 0), 3).tolist()) for r in jl])
    cen = lambda L: np.mean([v.co[:] for v in L], 0)
    free = list(range(len(jl)))
    zips, band = [], set()
    pairs = []
    from scipy.spatial import cKDTree
    def gap(r, L):
        return float(np.median(cKDTree(np.array([v.co[:] for v in r])).query(np.array([v.co[:] for v in L]))[0]))
    for r in sorted(rims, key=len, reverse=True):
        j = min(free, key=lambda j: gap(r, jl[j]))
        if gap(r, jl[j]) > 0.006:
            bm.to_mesh(me); me.update()
            bpy.ops.wm.save_as_mainfile(filepath=str(work / 'stitch_debug.blend'))
            raise AssertionError(f'no junction loop for the rim of {len(r)} at {cen(r).round(3)}')
        free.remove(j); pairs.append((r, j))
    for j in free:                                          # junction holes with no rim: cap them
        assert len(jl[j]) < 80, f'unpaired junction loop of {len(jl[j])}'
        bmesh.ops.holes_fill(bm, edges=list({e for v in jl[j] for e in v.link_edges if e.is_boundary}), sides=0)
    info['capped_loops'] = [len(jl[j]) for j in free]
    for r, j in pairs:
        faces, sv, inf = sleeve(bm, r, jl[j], step=1e9)
        for f in faces:
            f[play] = HEADPART; f[flab] = 3
        zips.append(inf)
        band |= set(jl[j]) | set(r)
    info['zips'] = zips
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    jv = {v for f in bm.faces if f[flab] in (2, 3) for v in f.verts}
    # relax the junction and the first rings of B / H next to it (the rims themselves move with them)
    grow = set(jv)
    for _ in range(a.blend_rings):
        grow |= {e.other_vert(v) for v in list(grow) for e in v.link_edges}
    taubin(list(grow), a.smooth)
    # the body just behind the shoulder rim rises in a lip (and the generated base's withers bump): fair it out
    if a.body_fair_mm > 0:
        from mathutils.kdtree import KDTree as _KD
        rimv = [v for v in grow if v[idl] >= 0]
        kd = _KD(len(rimv))
        for i, v in enumerate(rimv):
            kd.insert(v.co, i)
        kd.balance()
        headv = {v for f in bm.faces if f[flab] == 1 for v in f.verts} if a.body_fair_skip_head else set()
        fair = [v for v in bm.verts if v not in grow and v not in headv and v.co.y > -0.10
                and kd.find(v.co)[2] < a.body_fair_mm * 1e-3]
        taubin(fair + list(grow), a.body_fair_iter)
        info['body_faired_verts'] = len(fair)
    if a.fair_pb_mm > 0 or a.fair_ph_mm > 0 or a.fair_pj_mm > 0:
        info['bilaplace'] = bilaplace_fair(bm, c, a.fair_pb_mm * 1e-3, a.fair_ph_mm * 1e-3, a.fair_pj_mm * 1e-3)
    loose = [v for v in bm.verts if not v.link_faces]
    info['loose_verts_removed'] = len(loose)
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    old = sorted([v for v in bm.verts if v[idl] >= 0], key=lambda v: v[idl])
    newv = [v for v in bm.verts if v[idl] < 0]
    for i, v in enumerate(old + newv):
        v.index = i
    bm.verts.sort()
    cut_to_new = np.full(len(me.vertices), -1, np.int64)
    for v in bm.verts:
        if v[idl] >= 0:
            cut_to_new[v[idl]] = v.index
    # the cut file's own old_index layer (from cut()) maps back to the source mesh
    src_index = np.array([v[oil] if v[idl] >= 0 else -1 for v in bm.verts])
    bm.verts.layers.int.remove(idl)
    bm.to_mesh(me); bm.free(); me.update()
    old_to_new = np.full(n_old, -1, np.int64)
    ok = (src_index >= 0) & (src_index < n_old)
    old_to_new[src_index[ok]] = np.flatnonzero(ok)
    np.savez(work / 'vertex_map.npz', old_to_new=old_to_new)
    info.update(verts=len(me.vertices), faces=len(me.polygons), junction_faces=int(sum(1 for p in me.polygons
                if me.attributes['neck_label'].data[p.index].value >= 2)))
    info['uv'] = unwrap_neck(rest, c)
    info['colour'] = colour_neck(rest, src, work, a.res)
    info['transfer'] = transfer(rest, src, src_index < 0)
    info['manifold'] = bl.manifold_report(rest)
    bpy.data.objects.remove(src)
    bpy.data.objects.remove(bpy.data.objects['junction'])
    for nm in ('neck_label', 'old_index'):
        if nm in me.attributes:
            me.attributes.remove(me.attributes[nm])
    out = Path(a.out); out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out))
    (work / 'stitch.json').write_text(json.dumps(info, indent=1, default=float))
    print('STITCH', json.dumps(info, default=float))


def unwrap_neck(rest, c):
    """The junction + zip faces -> one island in the neck tile (u in [2, 3]): a seam along the throat midline from the
    head rim to the body rim, angle-based unwrap, minimise stretch, fitted into the tile. Other faces keep their UVs."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    me = rest.data
    lab = np.array([me.attributes['neck_label'].data[i].value for i in range(len(me.polygons))])
    uv0 = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv0); uv0 = uv0.reshape(-1, 2)
    ftile = np.array([math.floor(uv0[p.loop_start:p.loop_start + p.loop_total, 0].mean()) for p in me.polygons])
    sel = (lab >= 2) | (ftile == 2)            # old neck-tile faces that survived go into the new island too
    V = bl.verts(rest)
    jv = np.zeros(len(V), bool)
    for p in me.polygons:
        if sel[p.index]:
            jv[list(p.vertices)] = True
    # endpoints: lowest junction vertex on the head side (near the jaw) and on the body side, near the midline
    xm = float(np.array(c['head_centre'])[0]) * 0.5
    dh = np.abs(side(V, c['Ph'])) + np.abs(np.minimum(side(V, c['Pj']), 0))
    cand = np.flatnonzero(jv)
    hcand = cand[np.argsort(dh[cand])[:400]]
    start = int(hcand[np.argmin(V[hcand, 2] + 2 * np.abs(V[hcand, 0] - xm))])
    bcand = cand[np.argsort(np.abs(side(V[cand], c['Pb'])))[:400]]
    bcand = bcand[V[bcand, 2] > c['leg_z'] + 0.01]
    end = int(bcand[np.argmin(V[bcand, 2] + 2 * np.abs(V[bcand, 0] - xm))])
    E = np.array([e.vertices[:] for e in me.edges])
    ok = jv[E[:, 0]] & jv[E[:, 1]]
    E = E[ok]
    w = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1) * (1 + (np.abs((V[E[:, 0], 0] + V[E[:, 1], 0]) / 2 - xm) / 0.01) ** 2)
    G = coo_matrix((np.r_[w, w], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), (len(V), len(V))).tocsr()
    _, pred = dijkstra(G, indices=start, return_predecessors=True)
    path = [end]
    while path[-1] != start and pred[path[-1]] >= 0:
        path.append(pred[path[-1]])
    seam = {tuple(sorted(e)) for e in zip(path[:-1], path[1:])}
    for e in me.edges:
        k = tuple(sorted(e.vertices))
        if jv[k[0]] or jv[k[1]]:
            e.use_seam = k in seam
    # boundary of the selection is a seam too (Blender treats it so)
    bl.activate(rest)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_mode(type='FACE'); bpy.ops.mesh.select_all(action='DESELECT')
    bpy.ops.object.mode_set(mode='OBJECT')
    for p in me.polygons:
        p.select = bool(sel[p.index])
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.unwrap(method='ANGLE_BASED', fill_holes=True, margin=0.0)
    bpy.ops.uv.minimize_stretch(fill_holes=True, blend=0.0, iterations=200)
    bpy.ops.object.mode_set(mode='OBJECT')
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lsel = np.repeat(sel, [p.loop_total for p in me.polygons])
    q = uv[lsel]
    cq = q.mean(0); _, _, vt = np.linalg.svd(q - cq, full_matrices=False)
    if np.linalg.det(vt) < 0:                      # a reflection would mirror the whole chart
        vt[1] *= -1
    q = (q - cq) @ vt.T
    q -= q.min(0)
    s = 0.98 / q.max()
    uv[lsel] = q * s + [2.01, 0.01]
    uv[~lsel] = uv0[~lsel]
    me.uv_layers['UVMap'].data.foreach_set('uv', uv.ravel())
    # stats: texel density (px/cm at 4096) and flipped UV faces
    dens, flips = [], 0
    for p in me.polygons:
        if not sel[p.index]:
            continue
        t = uv[p.loop_start:p.loop_start + p.loop_total]
        a2 = 0.5 * sum(t[i, 0] * t[(i + 1) % len(t), 1] - t[i, 1] * t[(i + 1) % len(t), 0] for i in range(len(t)))
        flips += a2 < 0
        dens.append(math.sqrt(abs(a2) / max(p.area, 1e-12)) * 4096 / 100)
    other2 = int(sum(1 for p in me.polygons if not sel[p.index] and math.floor(uv[p.loop_start:p.loop_start + p.loop_total, 0].mean()) == 2))
    return dict(seam_edges=len(seam), px_per_cm_median=round(float(np.median(dens)), 1),
                px_per_cm_p10=round(float(np.percentile(dens, 10)), 1), px_per_cm_p90=round(float(np.percentile(dens, 90)), 1),
                uv_flipped_faces=int(flips), other_faces_in_neck_tile=other2)


def colour_neck(rest, src, work, res):
    """Neck tile image: bake the old surface's colour (EmmaAlbedo, selected to active, rays up to 4 cm) onto the new
    junction; texels the rays miss take the colour of the old surface's closest point (vertex colours)."""
    from emma3d.asset.graft_head import bake_image, fill_nearest, tile_copy
    from scipy import ndimage
    me = rest.data
    col = sample_colour(src, bl.verts(rest))
    if 'neckcol' in me.attributes:
        me.attributes.remove(me.attributes['neckcol'])
    me.attributes.new('neckcol', 'FLOAT_COLOR', 'POINT').data.foreach_set(
        'color', np.concatenate([col, np.ones((len(col), 1), np.float32)], 1).ravel())
    tgt = tile_copy(rest, 2)
    src.hide_render = False
    Cb, hb = bake_image(tgt, [src], res, reach=(0.01, 0.04))
    Cv, hv = bake_image(tgt, [], res, attr='neckcol', color=True)
    mask = ndimage.binary_closing(hv, iterations=2)
    Cv = fill_nearest(Cv, hv, mask)
    C = np.where(hb[..., None], Cb, Cv)[..., :3]
    _, (iy, ix) = ndimage.distance_transform_edt(~mask, return_indices=True)
    rim = ndimage.binary_dilation(mask, iterations=12) & ~mask
    C[rim] = C[iy[rim], ix[rim]]
    out = work / 'albedo_neck_paint_4k.png'
    o = bpy.data.images.new(out.stem, res, res, float_buffer=True)
    o.pixels.foreach_set(np.concatenate([C, np.ones(C.shape[:2] + (1,), np.float32)], -1).astype(np.float32).ravel())
    o.file_format = 'PNG'; o.filepath_raw = str(out)
    o.save_render(str(out))
    bpy.data.objects.remove(tgt)
    me.attributes.remove(me.attributes['neckcol'])
    return dict(image=str(out), bake_hits=round(float((hb & mask).sum() / max(mask.sum(), 1)), 3))


def transfer(rest, src, isnew):
    """Point attributes (FUR's fur_* and the rest) and vertex groups onto the new vertices from the old surface's
    nearest vertex; old vertices keep theirs (already carried by the mesh)."""
    from mathutils.kdtree import KDTree
    me, sm = rest.data, src.data
    n_src = len(sm.vertices)
    kd = KDTree(n_src)
    for v in sm.vertices:
        kd.insert(v.co, v.index)
    kd.balance()
    newv = np.flatnonzero(isnew).tolist()
    near = np.array([kd.find(me.vertices[i].co)[1] for i in newv])
    done = []
    for at in sm.attributes:
        if at.domain != 'POINT' or at.name.startswith('.') or at.name in ('position', 'old_index'):
            continue
        if at.name not in me.attributes:
            continue
        dst = me.attributes[at.name]
        key = 'color' if at.data_type in ('FLOAT_COLOR', 'BYTE_COLOR') else ('vector' if at.data_type == 'FLOAT_VECTOR' else 'value')
        width = {'color': 4, 'vector': 3}.get(key, 1)
        dt = np.int32 if at.data_type in ('INT', 'BOOLEAN') else np.float32
        sv = np.empty(n_src * width, dt if at.data_type != 'BOOLEAN' else bool); at.data.foreach_get(key, sv)
        sv = sv.reshape(n_src, width)
        dv = np.empty(len(me.vertices) * width, sv.dtype); dst.data.foreach_get(key, dv); dv = dv.reshape(-1, width)
        dv[newv] = sv[near]
        dst.data.foreach_set(key, dv.ravel()); done.append(at.name)
    # vertex groups by nearest old vertex
    sw = {}
    for v in sm.vertices:
        sw[v.index] = [(src.vertex_groups[g.group].name, g.weight) for g in v.groups]
    for g in list(rest.vertex_groups):
        g.remove(newv)
    for i, j in zip(newv, near):
        for name, w in sw[int(j)]:
            rest.vertex_groups[name].add([i], w, 'REPLACE')
    return dict(new_verts=len(newv), attributes=done, groups=len(rest.vertex_groups))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('step', choices=['cut', 'stitch'])
    ap.add_argument('--src', required=True)
    ap.add_argument('--work', required=True)
    ap.add_argument('--planes', default=None)
    ap.add_argument('--out', default=None)
    ap.add_argument('--drop-rings', type=int, default=1)
    ap.add_argument('--smooth', type=int, default=16)
    ap.add_argument('--blend-rings', type=int, default=3)
    ap.add_argument('--body-fair-mm', type=float, default=35.0)
    ap.add_argument('--body-fair-iter', type=int, default=40)
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--fair-pb-mm', type=float, default=0.0, help='thin-plate fair this band about the shoulder plane')
    ap.add_argument('--fair-ph-mm', type=float, default=0.0, help='thin-plate fair this band about the head plane')
    ap.add_argument('--fair-pj-mm', type=float, default=0.0, help='thin-plate fair this band about the jaw plane')
    ap.add_argument('--no-pockets', action='store_true', help='cut: J pieces touching only H stay J (a separate head)')
    ap.add_argument('--body-fair-skip-head', action='store_true', help='stitch: the body fair leaves head faces alone')
    a = ap.parse_args(bl.args())
    cut(a) if a.step == 'cut' else stitch(a)


if __name__ == '__main__':
    main()
