"""Blender: the bare envelope (no fur, eyes kept) of each named pose, level orthographic side view from her right, on a
fixed frame so renders of different poses / versions line up pixel for pixel: image column = W/2 + (YC - y) * k,
row = floor row - (z - floor) * k, with k = px per m and the floor at the posed mesh's lowest point. Writes RGBA PNGs
and a JSON with the frame and per-pose joint positions (hip / shoulder y) for the sheet.

  env/blender emma3d/asset/side_bare.py -- POSES.blend OUT_PREFIX PX_PER_MM pose[,pose...]
"""
import json
import math
import sys

import bpy
import numpy as np
from mathutils import Vector

YC, Y_HALF, Z_TOP, Z_BOT = 0.02, 0.40, 0.42, 0.03

argv = sys.argv[sys.argv.index('--') + 1:]
blend, prefix, ppmm = argv[0], argv[1], float(argv[2]); poses = argv[3].split(',')
bpy.ops.wm.open_mainfile(filepath=blend)
arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
for o in bpy.data.objects:
    if o.type in ('CURVES', 'LIGHT') or o.name.startswith('fur_') or o.name == 'floor':
        o.hide_render = True
sc = bpy.context.scene
sc.render.engine = 'BLENDER_WORKBENCH'; sh = sc.display.shading
sh.light = 'STUDIO'; sh.color_type = 'SINGLE'; sh.single_color = (0.8, 0.78, 0.75)
sc.render.film_transparent = True; sc.view_settings.view_transform = 'Standard'
cam = bpy.data.objects.new('side_cam', bpy.data.cameras.new('side_cam')); sc.collection.objects.link(cam); sc.camera = cam
cam.data.type = 'ORTHO'; cam.data.clip_end = 10
k = ppmm * 1000
W, H = int(2 * Y_HALF * k), int((Z_TOP + Z_BOT) * k)
sc.render.resolution_x, sc.render.resolution_y = W, H
cam.data.ortho_scale = max(W, H) / k
ad = arm.animation_data or arm.animation_data_create()
info = {'k_px_per_m': k, 'W': W, 'H': H, 'YC': YC, 'floor_row': Z_TOP * k, 'poses': {}}
for p in poses:
    ad.action = bpy.data.actions[p]
    if hasattr(ad, 'action_slot') and ad.action.slots:
        ad.action_slot = ad.action.slots[0]
    sc.frame_set(0); bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get(); ob = body.evaluated_get(dg); me = ob.to_mesh()
    P = np.array([v.co[:] for v in me.vertices]); ob.to_mesh_clear()
    M = np.array(body.matrix_world); P = P @ M[:3, :3].T + M[:3, 3]
    fl = float(P[:, 2].min())
    zc = fl + (Z_TOP - Z_BOT) / 2
    cam.location = Vector((P[:, 0].min() - 1.0, YC, zc))
    cam.rotation_euler = (math.radians(90), 0, math.radians(-90))
    sc.render.filepath = f'{prefix}_{p}.png'; bpy.ops.render.render(write_still=True)
    J = lambda n: arm.matrix_world @ arm.pose.bones[n].head
    info['poses'][p] = {'floor_z': fl, 'hip_y': float((J('hip.L').y + J('hip.R').y) / 2),
                        'shoulder_y': float((J('shoulder.L').y + J('shoulder.R').y) / 2)}
    print('SIDE', p)
open(f'{prefix}.json', 'w').write(json.dumps(info, indent=1))
