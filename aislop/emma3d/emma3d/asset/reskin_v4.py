"""Re-skin the v4 rest mesh (Blender): RIG's armature with the neck and head joints moved to where a cat's are (head =
the skull base, at the centre of the head rim on the skull-base plane; neck = the base of the neck, at the centre of the
shoulder rim above the neck floor), RIG's weights everywhere outside the neck, and new weights on the neck column that
hand a head lift over from the chest to the neck to the head along the column, then relaxed on the mesh.

  env/blender emma3d/asset/reskin_v4.py -- --mesh data/out/asset_v4/emma_rest_v4n.blend --planes WORK/neck_planes.json
      [--rig data/out/rig/emma_rig_canonical.glb] --out data/out/asset_v4/emma_rig_v4.glb
Writes OUT (.glb: armature Emma_skin + the skinned rest mesh, the format assemble.py --rig takes) and OUT.blend, and
OUT.json (joint moves, weight checks).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

from emma3d.asset import bl
from emma3d.asset.neck_v4 import classify, side

HEADFAM = ('head', 'jaw', 'ear.L', 'ear.R')


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', required=True)
    ap.add_argument('--planes', required=True)
    ap.add_argument('--rig', default=str(bl_root() / 'data/out/rig/emma_rig_canonical.glb'))
    ap.add_argument('--out', required=True)
    ap.add_argument('--head-start', type=float, default=0.4, help='harmonic coordinate (0 body, 1 head) where the head weight starts')
    ap.add_argument('--chest-end', type=float, default=0.6, help='... where the chest weight has gone')
    ap.add_argument('--relax', type=int, default=40)
    ap.add_argument('--band-rings', type=int, default=6)
    ap.add_argument('--head-joint', type=float, nargs=3, default=None)
    ap.add_argument('--neck-joint', type=float, nargs=3, default=None)
    ap.add_argument('--joints', default=None, help='JSON {bone: new head (canonical m)}: bodies moved by body_v4.py; bone tails move with their heads')
    ap.add_argument('--displace', default=None, help='NPZ V0, D (body_v4.py): RIG mesh vertices moved by their nearest V0 move before the weight lookup')
    ap.add_argument('--foreleg-web', type=float, default=0.0, help='v4.6: share of forearm weight moved off the chest skin to the shoulder (0 = off)')
    ap.add_argument('--leg-clean', action='store_true', help='v4.6: leg-dominated vertices drop neck / head / other-leg weight')
    ap.add_argument('--web-u', type=float, default=0.3)
    ap.add_argument('--web-r0', type=float, default=0.022)
    ap.add_argument('--web-r1', type=float, default=0.034)
    ap.add_argument('--web-relax', type=int, default=8)
    ap.add_argument('--rigid-head', action='store_true', help='the whole head on the head bone (RIG jaw / ear weights were fitted to another head)')
    a = ap.parse_args(bl.args())
    c = json.loads(Path(a.planes).read_text())
    bl.reset()
    with bpy.data.libraries.load(a.mesh, link=False) as (s, d):
        d.objects = [n for n in s.objects if n == 'emma_rest' or n.startswith('eye_')]
    for o in d.objects:
        bpy.context.scene.collection.objects.link(o)
    body = bpy.data.objects['emma_rest']
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=a.rig)
    new = [o for o in bpy.data.objects if o not in before]
    arm = next(o for o in new if o.type == 'ARMATURE')
    rigmesh = max((o for o in new if o.type == 'MESH' and o.vertex_groups), key=lambda o: len(o.data.vertices))
    bpy.context.view_layer.update()
    names = [g.name for g in rigmesh.vertex_groups]
    RV = np.array([(rigmesh.matrix_world @ v.co)[:] for v in rigmesh.data.vertices])
    RW = np.zeros((len(RV), len(names)))
    for v in rigmesh.data.vertices:
        for g in v.groups:
            RW[v.index, g.group] = g.weight
    if a.displace:
        from scipy.spatial import cKDTree as _KD
        Z = np.load(a.displace)
        RV = RV + Z['D'][_KD(Z['V0']).query(RV)[1]]
    V = bl.verts(body)
    me = body.data
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', lv)
    tile = np.zeros(len(V), int); np.maximum.at(tile, lv, np.floor(uv[:, 0]).astype(int))
    from scipy.spatial import cKDTree
    d, j = cKDTree(RV).query(V)
    W = RW[j].copy()
    ix = {n: i for i, n in enumerate(names)}
    # joints
    rim_h = V[(np.abs(side(V, c['Ph'])) < 0.0015) & (tile >= 1)]
    rim_b = V[(np.abs(side(V, c['Pb'])) < 0.0015) & (side(V, c['neck_floor']) < 0) & (side(V, c['Pz']) < -0.01)]
    Hj = np.array(a.head_joint) if a.head_joint else rim_h.mean(0)
    Nj = np.array(a.neck_joint) if a.neck_joint else rim_b.mean(0)
    rep = dict(head_joint=Hj.round(4).tolist(), neck_joint=Nj.round(4).tolist(), rim_h=len(rim_h), rim_b=len(rim_b),
               rest_match_max_mm=float(d[tile == 0].max() * 1e3))
    bl.activate(arm)
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones
    mwi = arm.matrix_world.inverted()
    for name, p in (list(json.loads(Path(a.joints).read_text()).items()) if a.joints else []):
        b = eb[name]
        off = b.tail - b.head
        b.head = mwi @ Vector(p); b.tail = b.head + off
    rep['joints_moved'] = sorted(json.loads(Path(a.joints).read_text())) if a.joints else []
    for name, p in (('neck', Nj), ('head', Hj)):
        b = eb[name]
        old = (arm.matrix_world @ b.head).copy()
        off = b.tail - b.head
        b.head = mwi @ Vector(p.tolist()); b.tail = b.head + off
        rep[f'{name}_moved_mm'] = float((Vector(p.tolist()) - old).length * 1e3)
    bpy.ops.object.mode_set(mode='OBJECT')
    # rebuilt-neck weights. h = harmonic function on the mesh, 1 on the head, 0 on the body tile, solved over
    # everything in between (the column, the throat and chest it was cut from, the leg tops), so a head lift spreads
    # evenly over the whole junction. Chest-side weights (RIG's without the neck / head family) fade out over
    # h in [0, chest_end], the head bone fades in over [head_start, 1], the neck bone takes what is left.
    hd = (tile == 1) & (classify(V, c) == 1)      # v3.2's head tile also covers the right foreleg top, below the jaw plane
    body0 = tile == 0
    free = np.flatnonzero(~hd & ~body0)
    E = np.array([e.vertices[:] for e in me.edges])
    import scipy.sparse as sp
    from scipy.sparse.linalg import spsolve
    n = len(V)
    Adj = sp.coo_matrix((np.ones(2 * len(E)), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(n, n)).tocsr()
    Lap = sp.diags(np.asarray(Adj.sum(1)).ravel()) - Adj
    hval = hd.astype(float)
    fixed = np.flatnonzero(~np.isin(np.arange(n), free))
    rhs = -Lap[free][:, fixed] @ hval[fixed]
    hval[free] = spsolve(Lap[free][:, free].tocsc(), rhs)
    h = np.clip(hval[free], 0, 1)
    low = [nm for nm in names if nm not in HEADFAM + ('neck',)]
    li = [ix[nm] for nm in low]
    C = W[free][:, li]
    bidx = np.flatnonzero(body0)
    weak = C.sum(1) < 0.2               # RIG's nearest vertex there was neck / head (the old chin flap): the body's
    _, nb = cKDTree(V[bidx]).query(V[free[weak]])
    C[weak] = W[bidx[nb]][:, li]
    C /= np.maximum(C.sum(1, keepdims=True), 1e-9)
    wc = 1 - smoothstep(0.0, a.chest_end, h)
    wh = smoothstep(a.head_start, 1.0, h)
    wn = np.clip(1 - wc - wh, 0, 1)
    Wf = np.zeros((len(free), len(names)))
    Wf[:, li] = C * wc[:, None]
    Wf[:, ix['neck']] = wn
    Wf[:, ix['head']] += wh
    W[free] = Wf
    # head: everything that is not the head family goes to the head
    hf = [ix[nm] for nm in HEADFAM]
    rest_ = W[hd].sum(1) - W[hd][:, hf].sum(1)
    W[np.ix_(hd, [ix[nm] for nm in names if nm not in HEADFAM])] = 0
    W[hd, ix['head']] += rest_
    if a.rigid_head:
        W[hd] = 0; W[hd, ix['head']] = 1.0
    colm = np.zeros(n, bool); colm[free] = True
    # relax all weights over the junction and a band of the body next to it (RIG's nearest-vertex weights flip
    # between the legs on the chest floor, and RIG's own neck weights on the body meet the new ones at the rim)
    band = colm.copy()
    for _ in range(a.band_rings):
        band[E[:, 0][band[E[:, 1]]]] = True; band[E[:, 1][band[E[:, 0]]]] = True
    band &= ~hd
    nbrs = [[] for _ in range(n)]
    for p, q in E:
        nbrs[p].append(q); nbrs[q].append(p)
    rel = np.flatnonzero(band)
    for _ in range(a.relax):
        W[rel] = 0.5 * W[rel] + 0.5 * np.array([W[nbrs[i]].mean(0) for i in rel])
    rep['relaxed_verts'] = int(len(rel))
    rep['h_quantiles'] = np.quantile(h, [0.1, 0.5, 0.9]).round(3).tolist()
    W /= np.maximum(W.sum(1, keepdims=True), 1e-9)
    if a.foreleg_web > 0 or a.leg_clean:
        # v4.6: chest skin that RIG weighted to a forearm webs out to the leg when the leg moves (stand's raised
        # foreleg). Forearm-family weight on skin above the elbow (u < web_u along elbow->wrist) or far off the forearm
        # line goes to the shoulder bone, then the change is relaxed.
        touched = np.zeros(n, bool)
        for s in 'LR':
            A_ = np.array(arm.matrix_world @ arm.data.bones[f'elbow.{s}'].head_local)
            B_ = np.array(arm.matrix_world @ arm.data.bones[f'wrist.{s}'].head_local)
            L_ = np.linalg.norm(B_ - A_); ax_ = (B_ - A_) / L_
            u = (V - A_) @ ax_ / L_; r = np.linalg.norm(V - A_ - np.outer(u * L_, ax_), axis=1)
            fore = [ix[f'elbow.{s}'], ix[f'wrist.{s}'], ix[f'front_paw.{s}']]
            phi = np.maximum(smoothstep(a.web_u, 0.0, u), smoothstep(a.web_r0, a.web_r1, r) * smoothstep(1.0, 0.8, u)) * a.foreleg_web
            phi[hd] = 0
            mv = W[:, fore] * phi[:, None]
            W[:, fore] -= mv; W[:, ix[f'shoulder.{s}']] += mv.sum(1)
            touched |= mv.sum(1) > 1e-3
            rep[f'web_{s}_verts'] = int((mv.sum(1) > 1e-3).sum()); rep[f'web_{s}_weight'] = float(mv.sum())
        # leg skin carries other bones' weight: the neck (the harmonic junction ran over the right foreleg's top,
        # which reaches under the chin in rest) and the other foreleg (the forearms cross in rest). Leg-dominated
        # vertices drop both.
        fam = {s: [ix[f'{b}.{s}'] for b in ('shoulder', 'elbow', 'wrist', 'front_paw')] for s in 'LR'}
        nk = [ix[nm] for nm in ('neck',) + tuple(HEADFAM) if nm in ix]
        for s, o in ((('L', 'R'), ('R', 'L')) if a.leg_clean else ()):
            ls = W[:, fam[s]].sum(1)
            k = smoothstep(0.25, 0.55, ls); k[hd] = 0
            drop = W[:, nk + fam[o]] * k[:, None]
            W[:, nk + fam[o]] -= drop
            W[:, fam[s]] *= (1 + drop.sum(1) / np.maximum(ls, 1e-9))[:, None]
            touched |= drop.sum(1) > 1e-3
            rep[f'leg_{s}_cleaned'] = int((drop.sum(1) > 1e-3).sum())
        rel2 = touched.copy()
        for _ in range(3):
            rel2[E[:, 0][rel2[E[:, 1]]]] = True; rel2[E[:, 1][rel2[E[:, 0]]]] = True
        rel2 &= ~hd; rel2 = np.flatnonzero(rel2)
        Avg = sp.diags(1 / np.maximum(np.asarray(Adj.sum(1)).ravel(), 1)) @ Adj
        for _ in range(a.web_relax):
            W[rel2] = 0.5 * W[rel2] + 0.5 * (Avg @ W)[rel2]
        W /= np.maximum(W.sum(1, keepdims=True), 1e-9)
    # write groups
    for g in list(body.vertex_groups):
        if g.name in names:
            body.vertex_groups.remove(g)
    for n in names:
        g = body.vertex_groups.new(name=n)
        col = W[:, ix[n]]
        for val in np.unique(np.round(col[col > 1e-4], 4)):
            pass
        nz = np.flatnonzero(col > 1e-4)
        for i in nz:
            g.add([int(i)], float(col[i]), 'REPLACE')
    for m in [m for m in body.modifiers if m.type == 'ARMATURE']:
        body.modifiers.remove(m)
    mod = body.modifiers.new('armature', 'ARMATURE'); mod.object = arm
    body.modifiers.move(len(body.modifiers) - 1, 0)
    for o in new:
        if o is not arm:
            bpy.data.objects.remove(o)
    arm.name = arm.data.name = 'Emma_skin'
    mw = body.matrix_world.copy(); body.parent = arm; body.matrix_world = mw
    for o in [o for o in bpy.data.objects if o.name.startswith('eye_')]:
        mw = o.matrix_world.copy(); o.parent = arm; o.parent_type = 'BONE'; o.parent_bone = 'head'; o.matrix_world = mw
    rep['column_verts'] = int(colm.sum())
    rep['max_influences'] = int((W > 1e-4).sum(1).max())
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out.with_suffix('.blend')))
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
    bpy.ops.export_scene.gltf(filepath=str(out), use_selection=True, export_format='GLB', export_yup=True,
                              export_apply=False, export_skins=True, export_animations=False, export_materials='NONE')
    out.with_suffix('.json').write_text(json.dumps(rep, indent=1))
    print('RESKIN', json.dumps(rep))


def bl_root():
    from emma3d.asset import frame
    return frame.ROOT


if __name__ == '__main__':
    main()
