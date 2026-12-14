"""Hand-over check: append the groom into a fresh .blend, bind the mesh to the rig's armature, pose it, and verify
that the strands are evaluated and stay rooted on the posed skin (run inside Blender).

  env/blender emma3d/fur/groom_append_check.py -- --blend data/out/fur/groom/emma_fur.blend --rig <rig .blend or .glb>
Prints, per hair object: evaluated strand count, and the distance from each strand root to the posed (evaluated)
surface (median / max, mm). Roots that follow the armature stay at ~0 mm; roots left at rest would be centimetres off.
"""
from __future__ import annotations

import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from emma3d.fur import groom_render as gr  # noqa: E402
from emma3d.fur.groom_pose import bind_rig  # noqa: E402


def main():
    a = gr.args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with bpy.data.libraries.load(a['blend'], link=False) as (src, dst):
        dst.objects = [n for n in src.objects if n == 'emma_rest' or n.startswith('fur_')]
    for o in dst.objects:
        bpy.context.scene.collection.objects.link(o)
    body = bpy.data.objects['emma_rest']
    arm = bind_rig(body, a['rig'])
    # a strong pose: head lifted and turned, tail swung
    pb = arm.pose.bones
    for name, rot in (('neck', (-0.35, 0, 0.3)), ('head', (-0.3, 0, 0.35)), ('tail_01', (0, 0, 0.5))):
        if name in pb:
            pb[name].rotation_mode = 'XYZ'; pb[name].rotation_euler = Euler(rot)
    dg = bpy.context.evaluated_depsgraph_get(); dg.update()
    from mathutils.bvhtree import BVHTree
    surf = BVHTree.FromObject(body, dg)
    me = body.evaluated_get(dg).to_mesh()
    Vp = np.array([v.co[:] for v in me.vertices]); V0 = np.array([v.co[:] for v in body.data.vertices])
    body.evaluated_get(dg).to_mesh_clear()
    print('bones posed:', [n for n, _ in (('neck', 0), ('head', 0), ('tail_01', 0)) if n in pb], 'of', len(pb),
          '| skin moved by the pose: max', round(1000 * np.linalg.norm(Vp - V0, axis=1).max(), 1), 'mm')
    for o in [o for o in bpy.data.objects if o.type == 'CURVES']:
        ev = o.evaluated_get(dg)
        cv = ev.data
        n = len(cv.curves)
        first = np.array([c.first_point_index for c in cv.curves][:: max(1, n // 4000)])
        P = np.empty(len(cv.points) * 3, np.float32); cv.attributes['position'].data.foreach_get('vector', P); P = P.reshape(-1, 3)
        d = np.array([surf.find_nearest(o.matrix_world @ __import__('mathutils').Vector(P[i]))[3] for i in first])
        print(f'{o.name}: {n} evaluated strands; root-to-posed-skin distance median {1000 * np.median(d):.2f} mm, '
              f'p99 {1000 * np.percentile(d, 99):.2f} mm, max {1000 * d.max():.2f} mm')
    bpy.ops.wm.save_as_mainfile(filepath=a.get('out', '/tmp/append_check.blend'))


if __name__ == '__main__':
    main()
