"""Blender I/O for vertex-move edits of a rest mesh (order and UVs untouched).

  env/blender emma3d/asset/rest_io.py -- dump --blend RIG_OR_POSES.blend --out M.npz [--pose stand]
      V (rest, canonical m), F (triangles), headw, skin weights W with group names, bone heads, and with --pose each
      bone's rest->pose rotation (world) for that action
  env/blender emma3d/asset/rest_io.py -- apply --blend REST.blend --disp D.npz --out OUT.blend
      adds D['D'] (V-shaped) to emma_rest's vertices and saves OUT; --eyes J also moves eye_L / eye_R by J["shift"] (lids_v47), or rebuilds them from J["balls"] (eyes_v48:
      centre, turn old gaze -> axis, radius, iris UV scale; cornea_* follow)
  env/blender emma3d/asset/rest_io.py -- weights --blend RIG.blend --w W.npz --out OUT.blend
      replaces emma_rest's skin weights with W['W'] (columns named by W['groups']; zero weights removed) and saves OUT
  env/blender emma3d/asset/rest_io.py -- export --blend RIG.blend --out RIG.glb
      the rig GLB (reskin_v4's export settings)
"""
import argparse
import json

import bpy
import numpy as np
from mathutils import Vector

from emma3d.asset import bl


def dump(a):
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    ob = bpy.data.objects['emma_rest']; me = ob.data
    V = bl.verts(ob)
    me.calc_loop_triangles()
    F = np.array([t.vertices[:] for t in me.loop_triangles])
    hw = np.zeros(len(V))
    if 'headw' in me.attributes:
        me.attributes['headw'].data.foreach_get('value', hw)
    names = [g.name for g in ob.vertex_groups]
    W = np.zeros((len(V), max(len(names), 1)), np.float32)
    for v in me.vertices:
        for g in v.groups:
            W[v.index, g.group] = g.weight
    arm = bpy.data.objects.get('Emma_skin')
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv)
    lv = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', lv)
    tile = np.zeros(len(V), int); np.maximum.at(tile, lv, np.floor(uv.reshape(-1, 2)[:, 0]).astype(int))
    out = dict(V=V, F=F, headw=hw, tile=tile, W=W, groups=np.array(names))
    if arm is not None:
        bn = [b.name for b in arm.data.bones]
        out['bone_names'] = np.array(bn)
        out['bone_head'] = np.array([np.array(arm.matrix_world @ b.head_local) for b in arm.data.bones])
        if a.pose:
            ad = arm.animation_data or arm.animation_data_create()
            ad.action = bpy.data.actions[a.pose]
            if hasattr(ad, 'action_slot') and ad.action.slots:
                ad.action_slot = ad.action.slots[0]
            bpy.context.scene.frame_set(0); bpy.context.view_layer.update()
            Mw = np.array(arm.matrix_world)
            Rs, Ts = [], []
            for b in bn:
                pb = arm.pose.bones[b]
                M = Mw @ np.array(pb.matrix @ pb.bone.matrix_local.inverted()) @ np.linalg.inv(Mw)
                Rs.append(M[:3, :3]); Ts.append(M[:3, 3])
            out['pose_R'] = np.array(Rs); out['pose_t'] = np.array(Ts)
            ad.action = None
    np.savez(a.out, **out)
    print('DUMP', len(V), len(F), len(names))


def apply(a):
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    ob = bpy.data.objects['emma_rest']
    V = bl.verts(ob); D = np.load(a.disp)['D']
    assert D.shape == V.shape, (D.shape, V.shape)
    ob.data.vertices.foreach_set('co', (V + D).astype(np.float32).ravel()); ob.data.update()
    if a.eyes and 'balls' in json.load(open(a.eyes)):   # eyes_v48 --eyes-out: rebuilt balls
        for nm, b in json.load(open(a.eyes))['balls'].items():
            Rm = np.array(b['rot']); k = b['radius'] / b['old_radius']
            for o in [bpy.data.objects.get(n) for n in (nm, nm.replace('eye_', 'cornea_'))]:
                if o is None:
                    continue
                me = o.data
                L = np.array([v.co[:] for v in me.vertices])          # object frames are world-aligned (no rotation)
                me.vertices.foreach_set('co', ((L @ Rm.T) * k).astype(np.float32).ravel())
                if o.name.startswith('eye_') and me.uv_layers:       # iris texture to the new iris size
                    uv = np.zeros(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv)
                    me.uv_layers['UVMap'].data.foreach_set('uv', (0.5 + (uv - 0.5) * b['uv_scale']).ravel())
                me.update()
                mw = o.matrix_world.copy(); mw.translation = Vector(b['centre']); o.matrix_world = mw
        bpy.context.view_layer.update()
    elif a.eyes:                                # ball moves from lids_v47 --eyes-out: world deltas per eye object
        for nm, dv in json.load(open(a.eyes))['shift'].items():
            for o in [bpy.data.objects.get(n) for n in (nm, nm.replace('eye_', 'cornea_'))]:
                if o is not None:
                    mw = o.matrix_world.copy(); mw.translation += Vector(dv)
                    o.matrix_world = mw
        bpy.context.view_layer.update()
    bpy.ops.wm.save_as_mainfile(filepath=a.out)
    print('APPLY', a.out, float(np.abs(D).max()))


def weights(a):
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    ob = bpy.data.objects['emma_rest']; d = np.load(a.w)
    W = d['W']; names = [str(n) for n in d['groups']]
    assert W.shape[0] == len(ob.data.vertices), (W.shape, len(ob.data.vertices))
    for j, n in enumerate(names):
        g = ob.vertex_groups.get(n) or ob.vertex_groups.new(name=n)
        nz = np.flatnonzero(W[:, j] > 1e-4); z = np.flatnonzero(W[:, j] <= 1e-4)
        if len(z):
            g.remove(z.tolist())
        for i in nz:
            g.add([int(i)], float(W[i, j]), 'REPLACE')
    bpy.ops.wm.save_as_mainfile(filepath=a.out)
    print('WEIGHTS', a.out, len(names))


def export(a):
    """the rig blend as the rig GLB (the same settings as reskin_v4)."""
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    bpy.ops.export_scene.gltf(filepath=a.out, export_format='GLB', export_yup=True, export_apply=False, export_skins=True,
                              export_animations=False, export_materials='NONE')
    print('EXPORT', a.out)


def main():
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest='cmd', required=True)
    d = sp.add_parser('dump'); d.add_argument('--blend', required=True); d.add_argument('--out', required=True); d.add_argument('--pose', default=None)
    p = sp.add_parser('apply'); p.add_argument('--blend', required=True); p.add_argument('--disp', required=True); p.add_argument('--out', required=True)
    p.add_argument('--eyes', default=None, help='also move the eye objects by this JSON\'s "shift" (world m)')
    w = sp.add_parser('weights'); w.add_argument('--blend', required=True); w.add_argument('--w', required=True); w.add_argument('--out', required=True)
    x = sp.add_parser('export'); x.add_argument('--blend', required=True); x.add_argument('--out', required=True)
    a = ap.parse_args(bl.args())
    dict(dump=dump, apply=apply, weights=weights, export=export)[a.cmd](a)


if __name__ == '__main__':
    main()
