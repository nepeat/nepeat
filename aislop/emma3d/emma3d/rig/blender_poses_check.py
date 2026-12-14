"""Import emma_rig_poses.glb in Blender, list the actions, and save a .blend with them (same name, .blend).

  env/blender emma3d/rig/blender_poses_check.py [-- data/out/rig/emma_rig_walk.glb]
"""
from pathlib import Path

import sys

import bpy
import numpy as np

root = Path(__file__).resolve().parents[2]
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
glb = Path(args[0]) if args else root / 'data/out/rig/emma_rig_poses.glb'
bpy.ops.wm.read_factory_settings(use_empty=True)
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
bpy.ops.import_scene.gltf(filepath=str(glb))
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
mesh = next(o for o in bpy.data.objects if o.type == 'MESH' and len(o.vertex_groups))
print('actions:', [a.name for a in bpy.data.actions])
rest = np.array([v.co[:] for v in mesh.data.vertices])
for act in bpy.data.actions:
    arm.animation_data_create()
    arm.animation_data.action = act
    if hasattr(arm.animation_data, 'action_slot') and act.slots:
        arm.animation_data.action_slot = act.slots[0]
    bpy.context.scene.frame_set(int(act.frame_range[0]))
    dg = bpy.context.evaluated_depsgraph_get()
    me = mesh.evaluated_get(dg).to_mesh()
    v = np.array([x.co[:] for x in me.vertices])
    vw = v @ np.array(mesh.matrix_world)[:3, :3].T + np.array(mesh.matrix_world)[:3, 3]
    print(f'  {act.name:40s} frames {tuple(int(f) for f in act.frame_range)}  max vertex move {np.linalg.norm(v - rest, axis=1).max():.3f}'
          f'  world min z {vw[:, 2].min():+.4f}')
out = glb.with_suffix('.blend')
bpy.ops.wm.save_as_mainfile(filepath=str(out))
print('saved', out)
