"""UV-unwrap a head mesh for painting (Blender smart project), keeping vertices and faces as they are.

  env/blender emma3d/paint/mv_uv.py -- IN.glb OUT.glb [angle_deg] [margin]
"""
import math
import sys

import bpy

argv = sys.argv[sys.argv.index('--') + 1:]
src, dst = argv[0], argv[1]
angle = float(argv[2]) if len(argv) > 2 else 60.0
margin = float(argv[3]) if len(argv) > 3 else 0.004
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
ob = [o for o in bpy.context.scene.objects if o.type == 'MESH'][0]
bpy.context.view_layer.objects.active = ob; ob.select_set(True)
me = ob.data
for l in list(me.uv_layers):
    me.uv_layers.remove(l)
me.uv_layers.new(name='UVMap')
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin, area_weight=0.0, scale_to_bounds=False)
bpy.ops.uv.pack_islands(margin=margin, rotate=True)
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', use_selection=True, export_normals=False,
                          export_materials='PLACEHOLDER', export_yup=True)
print('uv done', len(me.vertices), len(me.polygons), len(me.uv_layers))
