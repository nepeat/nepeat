"""Neck review (Blender): close renders of the bare skinned mesh (no fur, no skin shrink) around the neck and shoulders
from five directions in several poses, grey geometry and an edge-stretch heat map, plus numbers per pose: worst edge
stretch in the neck region, faces flipped against their bone-rotated rest normal, self-intersecting face pairs.

  env/blender emma3d/asset/neck_review.py -- --blend data/out/asset/emma.blend --out DIR [--poses rest,stand,alert]
      [--extra 'up30[@base]:neck=-15,0,0;head=-15,0,0' ...]  # test poses: bone=x,y,z deg, world-axis rotvec at the joint
Writes DIR/<pose>_<view>_{geo,heat}.png and DIR/review.json.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector, Euler
from mathutils.bvhtree import BVHTree

from emma3d.asset import bl

VIEWS = {'front': (0, 8), 'left': (90, 8), 'right': (270, 8), 'below': (20, -70), 'above': (200, 72), 'q3': (35, 15),
         'q3r': (325, 15), 'rear': (180, 40), 'top': (0, 86)}
NECKY = ('neck', 'head', 'chest', 'jaw', 'ear.L', 'ear.R', 'shoulder.L', 'shoulder.R', 'spine_04')


def rest_pose(arm):
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0); pb.rotation_euler = (0, 0, 0); pb.scale = (1, 1, 1)


def set_pose(arm, name, extra):
    ad = arm.animation_data_create()
    if name in extra:
        ad.action = None
        rest_pose(arm)
        base, deltas = extra[name]
        if base:
            act = bpy.data.actions[base]
            ad.action = act
            if hasattr(ad, 'action_slot') and act.slots:
                ad.action_slot = act.slots[0]
            bpy.context.scene.frame_set(int(act.frame_range[0]))
            snap = {pb.name: pb.rotation_quaternion.copy() for pb in arm.pose.bones}
            locs = {pb.name: pb.location.copy() for pb in arm.pose.bones}
            ad.action = None
            for pb in arm.pose.bones:
                pb.rotation_mode = 'QUATERNION'; pb.rotation_quaternion = snap[pb.name]; pb.location = locs[pb.name]
        for b, v in deltas.items():     # world-axis rotation vector (deg) about the bone's joint: +x = nose down, +z = to her left
            bpy.context.view_layer.update()
            pb = arm.pose.bones[b]; pb.rotation_mode = 'QUATERNION'
            r = Vector([math.radians(x) for x in v])
            if r.length == 0:
                continue
            Rw = Matrix.Rotation(r.length, 4, r.normalized())
            h = pb.matrix.translation.copy()
            pb.matrix = Matrix.Translation(h) @ Rw @ Matrix.Translation(-h) @ pb.matrix
    elif name == 'rest':
        ad.action = None; rest_pose(arm)
    else:
        act = bpy.data.actions[name]; ad.action = act
        if hasattr(ad, 'action_slot') and act.slots:
            ad.action_slot = act.slots[0]
        bpy.context.scene.frame_set(int(act.frame_range[0]))
    bpy.context.view_layer.update()


def evaluated(body):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(dg); me = ev.to_mesh()
    P = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', P)
    mw = np.array(ev.matrix_world)
    P = P.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
    ev.to_mesh_clear()
    return P


def region(body, arm):
    names = [g.name for g in body.vertex_groups]
    W = np.zeros((len(body.data.vertices), len(names)))
    for v in body.data.vertices:
        for ge in v.groups:
            W[v.index, ge.group] = ge.weight
    bones = [i for i, n in enumerate(names) if n in arm.data.bones]
    own = np.array(bones)[W[:, bones].argmax(1)]
    ownname = np.array(names)[own]
    neck = np.isin(ownname, [n for n in NECKY if n not in ('ear.L', 'ear.R')])
    return W, names, ownname, neck


def stats(body, arm, P0, P, edges, tris, ownname, neck):
    L0 = np.linalg.norm(P0[edges[:, 0]] - P0[edges[:, 1]], axis=1)
    L = np.linalg.norm(P[edges[:, 0]] - P[edges[:, 1]], axis=1)
    r = L / np.maximum(L0, 1e-9)
    s = np.maximum(r, 1 / np.maximum(r, 1e-9))
    en = neck[edges[:, 0]] | neck[edges[:, 1]]
    vs = np.zeros(len(P)); np.maximum.at(vs, edges[:, 0], s); np.maximum.at(vs, edges[:, 1], s)
    # flipped faces: posed normal against the rest normal turned by the owning bone of the face's first vertex
    def nrm(X):
        n = np.cross(X[tris[:, 1]] - X[tris[:, 0]], X[tris[:, 2]] - X[tris[:, 0]])
        return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    n0, n1 = nrm(P0), nrm(P)
    Rb = {pb.name: (arm.matrix_world @ pb.matrix @ pb.bone.matrix_local.inverted() @ arm.matrix_world.inverted()).to_3x3()
          for pb in arm.pose.bones}
    flip = np.zeros(len(tris), bool)
    for b, R in Rb.items():
        sel = ownname[tris[:, 0]] == b
        if sel.any():
            flip[sel] = (n0[sel] @ np.array(R).T * n1[sel]).sum(1) < 0
    # self-intersections
    bvh = BVHTree.FromPolygons([tuple(p) for p in P], [tuple(t) for t in tris], all_triangles=True)
    pairs = np.array(bvh.overlap(bvh), int).reshape(-1, 2)
    if len(pairs):
        share = np.array([len(set(tris[a]) & set(tris[b])) > 0 for a, b in pairs])
        pairs = pairs[~share]
    tn = neck[tris].any(1)
    e1 = en & (L0 >= 1e-3)          # edges of 1 mm or more (the zips and bisect cuts leave sub-mm slivers)
    return dict(stretch_max_neck_1mm=float(r[e1].max()), squash_max_neck_1mm=float((1 / np.maximum(r[e1], 1e-9)).max()),
                strain_p99_neck_1mm=float(np.percentile(s[e1], 99)),
                edge_stretch_max_neck=float(s[en].max()), edge_stretch_p99_neck=float(np.percentile(s[en], 99)),
                edge_stretch_max_all=float(s.max()), worst_edge_bone=str(ownname[edges[en][s[en].argmax(), 0]]),
                n_edges_over_2x_neck=int((s[en] > 2).sum()), flipped_faces_neck=int((flip & tn).sum()),
                flipped_faces_all=int(flip.sum()), self_intersections_neck=int(tn[pairs].any(1).sum()) if len(pairs) else 0,
                self_intersections_all=int(len(pairs))), vs, flip, pairs


def nape_bib(P0, tris, arm):
    """Rest-mesh face masks: the nape (dorsal neck, from 3 cm behind the chest joint to 2 cm in front of the head joint,
    above the chest->head joint line) and the bib (the same span below it)."""
    mw = arm.matrix_world
    c0 = np.array(mw @ arm.data.bones['chest'].head_local); c1 = np.array(mw @ arm.data.bones['head'].head_local)
    C = P0[tris].mean(1)
    s = np.clip((C[:, 1] - c0[1]) / (c1[1] - c0[1]), -0.5, 1.5)
    L = c0 + s[:, None] * (c1 - c0)
    span = (C[:, 1] < c0[1] + 0.03) & (C[:, 1] > c1[1] - 0.02)
    return span & (C[:, 2] > L[:, 2]), span & (C[:, 2] <= L[:, 2])


def worst_views(a, out, p, body, P, tris, flip, cam, sc, sh, masks=None):
    """Flipped faces: how many are exposed (a ray out along the surrounding skin's normal meets nothing within 5 cm,
    i.e. the fold faces the outside) vs tucked in a fold, and close renders of the densest clusters, flipped faces red."""
    C = P[tris].mean(1)
    nr = np.cross(P[tris[:, 1]] - P[tris[:, 0]], P[tris[:, 2]] - P[tris[:, 0]])
    nr /= np.maximum(np.linalg.norm(nr, axis=1, keepdims=True), 1e-12)
    fi = np.flatnonzero(flip)
    if not len(fi):
        return dict(flipped_exposed=0)
    from scipy.spatial import cKDTree
    kt = cKDTree(C)
    good = ~flip
    nout = np.zeros((len(fi), 3))
    for j, t in enumerate(fi):
        nb = [i for i in kt.query_ball_point(C[t], 0.008) if good[i]]
        v = nr[nb].sum(0) if nb else -nr[t]
        nout[j] = v / max(np.linalg.norm(v), 1e-12)
    bvh = BVHTree.FromPolygons([tuple(x) for x in P], [tuple(t) for t in tris], all_triangles=True)
    exposed = np.zeros(len(fi), bool)
    for j, t in enumerate(fi):
        o = Vector((C[t] + nout[j] * 3e-4).tolist())
        hit = bvh.ray_cast(o, Vector(nout[j].tolist()), 0.05)
        exposed[j] = hit[0] is None
    # clusters: greedy, densest first (12 mm)
    kf = cKDTree(C[fi]); left = np.ones(len(fi), bool); clusters = []
    cnt = np.array([len(kf.query_ball_point(C[t], 0.012)) for t in fi])
    for j in np.argsort(-cnt):
        if not left[j]:
            continue
        mem = [k for k in kf.query_ball_point(C[fi[j]], 0.012) if left[k]]
        left[mem] = False
        clusters.append(mem)
        if len(clusters) >= a.worst:
            break
    me = body.data
    ca = me.attributes.get('flip_col') or me.attributes.new('flip_col', 'FLOAT_COLOR', 'POINT')
    col = np.tile([0.72, 0.70, 0.68, 1.0], (len(P), 1)); col[tris[fi].ravel()] = [0.9, 0.1, 0.1, 1.0]
    ca.data.foreach_set('color', col.ravel())
    rep = dict(flipped_exposed=int(exposed.sum()), flipped_tucked=int((~exposed).sum()), worst=[])
    if masks is not None:
        for nm, m in zip(('nape', 'bib'), masks):
            rep[f'flipped_{nm}'] = int(m[fi].sum()); rep[f'flipped_{nm}_exposed'] = int((m[fi] & exposed).sum())
    for k, mem in enumerate(clusters):
        cen = C[fi[mem]].mean(0); nv = nout[mem].sum(0); nv /= max(np.linalg.norm(nv), 1e-12)
        tgt = Vector(cen.tolist())
        cam.location = tgt + Vector((nv * 0.13).tolist()) + Vector((0, 0, 0.02))
        cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
        for kind in ('geo', 'flip'):
            if kind == 'flip':
                me.color_attributes.active_color = ca; sh.color_type = 'VERTEX'
            else:
                sh.color_type = 'SINGLE'; sh.single_color = (0.72, 0.70, 0.68)
            sc.render.filepath = str(out / f'{p}_worst{k}_{kind}.png'); bpy.ops.render.render(write_still=True)
        rep['worst'].append(dict(n=len(mem), exposed=int(exposed[mem].sum()), centre=cen.round(4).tolist(), outward=nv.round(3).tolist()))
    return rep


def heat_attr(body, vs):
    me = body.data
    a = me.attributes.get('review_heat') or me.attributes.new('review_heat', 'FLOAT_COLOR', 'POINT')
    t = np.clip((vs - 1.0) / 1.5, 0, 1)            # 1.0 -> grey, 2.5x and more -> red
    col = np.stack([0.55 + 0.45 * t, 0.55 * (1 - t), 0.55 * (1 - t), np.ones_like(t)], 1)
    a.data.foreach_set('color', col.ravel())
    me.color_attributes.active_color = a


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--blend', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--poses', default='rest,stand,alert')
    ap.add_argument('--extra', action='append', default=[])
    ap.add_argument('--views', default=','.join(VIEWS))
    ap.add_argument('--res', type=int, default=900)
    ap.add_argument('--no-render', action='store_true')
    ap.add_argument('--dist', type=float, default=0.42)
    ap.add_argument('--flat', action='store_true', help='also a flat-textured render per view (albedo tiles, no shading)')
    ap.add_argument('--no-heat', action='store_true')
    ap.add_argument('--images', nargs=3, default=None, help='albedo images body head neck for --flat')
    ap.add_argument('--worst', type=int, default=0, help='also render the N densest clusters of flipped faces per pose, close, from outside')
    ap.add_argument('--frame', default='chest', choices=['chest', 'headneck', 'forelegs'], help='framing: eyes..chest joint, or eyes..neck joint')
    a = ap.parse_args(bl.args())
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    if a.images:
        from emma3d.asset import albedo
        albedo.set_images(*a.images)
    for m in body.modifiers:
        if m.type != 'ARMATURE':
            m.show_viewport = m.show_render = False
    for o in bpy.data.objects:
        if o.type == 'CURVES' or o.name == 'floor':
            o.hide_render = True
    extra = {}
    for e in a.extra:   # name[@base]:bone=x,y,z;bone=x,y,z
        k, spec = e.split(':', 1)
        base = None
        if '@' in k:
            k, base = k.split('@')
        extra[k] = (base, {b: [float(x) for x in v.split(',')] for b, v in (p.split('=') for p in spec.split(';') if p)})
    poses = [p for p in a.poses.split(',') if p] + list(extra)
    me = body.data
    edges = np.array([e.vertices[:] for e in me.edges])
    me.calc_loop_triangles()
    tris = np.array([t.vertices[:] for t in me.loop_triangles])
    W, names, ownname, neck = region(body, arm)
    set_pose(arm, 'rest', extra); P0 = evaluated(body)
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_WORKBENCH'
    sh = sc.display.shading
    sh.light = 'STUDIO'; sh.show_cavity = True; sh.cavity_type = 'BOTH'; sh.show_object_outline = False
    sh.show_specular_highlight = True
    sc.render.film_transparent = False
    sc.world = sc.world or bpy.data.worlds.new('w')
    sc.render.resolution_x = sc.render.resolution_y = a.res
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.exposure = 0
    cam = bpy.data.objects.get('cam') or bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    if cam.name not in sc.collection.all_objects:
        sc.collection.objects.link(cam)
    sc.camera = cam; cam.data.lens = 50; cam.data.clip_start = 0.01
    rep = {}
    for p in poses:
        set_pose(arm, p, extra)
        P = evaluated(body)
        st, vs, flip, pairs = stats(body, arm, P0, P, edges, tris, ownname, neck)
        hb = arm.pose.bones['head']; nb = arm.pose.bones['neck']; cb = arm.pose.bones['chest']
        hj = arm.matrix_world @ hb.head; nj = arm.matrix_world @ nb.head; cj = arm.matrix_world @ cb.head
        st['joints'] = dict(chest=list(cj), neck=list(nj), head=list(hj))
        rep[p] = st
        print('REVIEW', p, json.dumps({k: v for k, v in st.items() if k != 'joints'}))
        if a.worst:
            st.update(worst_views(a, out, p, body, P, tris, flip, cam, sc, sh, masks=nape_bib(P0, tris, arm)))
            print('WORST', p, json.dumps({k: v for k, v in st.items() if k.startswith('flip')}))
        if a.no_render:
            continue
        eyes = [o.matrix_world.translation for o in bpy.data.objects if o.name.startswith('eye_')]
        em = sum(eyes, Vector()) / len(eyes) if eyes else hj
        tgt = em * 0.5 + cj * 0.5 + Vector((0, 0, -0.01))       # same framing rule for every rig version
        if a.frame == 'headneck':
            tgt = em * 0.6 + nj * 0.4
        elif a.frame == 'forelegs':
            ew = [arm.matrix_world @ arm.pose.bones[n].head for n in ('elbow.L', 'elbow.R', 'wrist.L', 'wrist.R')]
            tgt = sum(ew, Vector()) / 4
        for v in a.views.split(','):
            az, el = VIEWS[v]
            ar, er = math.radians(az), math.radians(el)
            cam.location = tgt + Vector((a.dist * math.sin(ar) * math.cos(er), -a.dist * math.cos(ar) * math.cos(er),
                                         a.dist * math.sin(er)))
            cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
            sh.color_type = 'SINGLE'; sh.single_color = (0.72, 0.70, 0.68)
            sc.render.filepath = str(out / f'{p}_{v}_geo.png'); bpy.ops.render.render(write_still=True)
            if a.flat:
                from emma3d.asset import albedo
                sh.light = 'FLAT'; sh.color_type = 'TEXTURE'; sh.show_cavity = False; sh.show_specular_highlight = False
                with albedo.gltf_materials(body):
                    sc.render.filepath = str(out / f'{p}_{v}_flat.png'); bpy.ops.render.render(write_still=True)
                sh.light = 'STUDIO'; sh.show_cavity = True; sh.show_specular_highlight = True
            if not a.no_heat:
                heat_attr(body, vs); sh.color_type = 'VERTEX'
                sc.render.filepath = str(out / f'{p}_{v}_heat.png'); bpy.ops.render.render(write_still=True)
    (out / 'review.json').write_text(json.dumps(rep, indent=1))


if __name__ == '__main__':
    main()
