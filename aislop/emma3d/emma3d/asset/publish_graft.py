"""Publish a head graft (graft_head.py --work DIR) as the current rest mesh:
  env/blender emma3d/asset/publish_graft.py -- DIR [--keep v2]
The files being replaced are kept beside as *_<keep>.* (only if that copy does not exist yet). Writes emma_rest.{blend,glb,
obj}, emma_rest_asset.glb, emma_eyes.glb, the albedo tiles (body / head / neck, painted and generated), vertex_map.npz,
rest_mesh_report.json. Textures: see emma3d/asset/albedo.py (EmmaAlbedo node group, three UV tiles).
"""
import argparse
import json
import shutil
from pathlib import Path

import bpy

from emma3d.asset import albedo, bl, frame

ap = argparse.ArgumentParser()
ap.add_argument('work')
ap.add_argument('--keep', default='v2')
a = ap.parse_args(bl.args())
work = Path(a.work)
out = frame.ASSET
for n in ('emma_rest.blend', 'emma_rest.glb', 'emma_rest.obj', 'emma_rest.mtl', 'emma_rest_asset.glb', 'emma_eyes.glb',
          'albedo_generated_4k.png', 'albedo_paint_4k.png', 'vertex_map.npz', 'rest_mesh_report.json'):
    p = out / n
    old = out / (p.stem + f'_{a.keep}' + p.suffix)
    if p.exists() and not old.exists():
        shutil.copy2(p, old)
files = {}
for tag in ('paint', 'generated'):
    for t in ('body', 'head', 'neck'):
        src = work / f'albedo_{t}_{tag}_4k.png'
        dst = out / (f'albedo_{tag}_4k.png' if t == 'body' else f'albedo_{t}_{tag}_4k.png')
        if src.exists():
            shutil.copy2(src, dst); files[f'{t}_{tag}'] = dst.name
shutil.copy2(work / 'vertex_map.npz', out / 'vertex_map.npz')
bpy.ops.wm.open_mainfile(filepath=str(work / 'emma_rest_grafted.blend'))
rest = bpy.data.objects['emma_rest']
for o in list(bpy.data.objects):
    if o.type == 'MESH' and o is not rest and not o.name.startswith(('eye_', 'cornea_', 'emma_src')):
        bpy.data.objects.remove(o)
bpy.context.view_layer.update()
albedo.set_images(out / 'albedo_paint_4k.png', out / 'albedo_head_paint_4k.png', out / 'albedo_neck_paint_4k.png')
eyes = [o for o in bpy.data.objects if o.name.startswith(('eye_', 'cornea_'))]
c = bpy.data.collections.get('eyes') or bpy.data.collections.new('eyes')
if c.name not in bpy.context.scene.collection.children:
    bpy.context.scene.collection.children.link(c)
for o in eyes:
    for u in list(o.users_collection):
        u.objects.unlink(o)
    c.objects.link(o)
bl.activate(rest)
bpy.ops.object.shade_smooth()
bpy.ops.wm.save_as_mainfile(filepath=str(out / 'emma_rest.blend'))
bpy.ops.file.make_paths_relative(); bpy.ops.wm.save_mainfile()
kw = dict(use_selection=True, export_format='GLB', export_yup=True, export_apply=True, export_attributes=True)
with albedo.gltf_materials(rest):
    bl.activate(rest)
    bpy.ops.export_scene.gltf(filepath=str(out / 'emma_rest.glb'), **kw)
    bpy.ops.wm.obj_export(filepath=str(out / 'emma_rest.obj'), export_selected_objects=True, forward_axis='Y', up_axis='Z',
                          export_materials=True, path_mode='RELATIVE', export_uv=True, export_normals=True)
    tmp = rest.copy(); tmp.data = rest.data.copy(); tmp.name = 'emma_rest_asset'
    bpy.context.scene.collection.objects.link(tmp)
    tmp.data.transform(bl.mat(frame.RAW_FROM_CANON))
    bl.activate(tmp)
    bpy.ops.export_scene.gltf(filepath=str(out / 'emma_rest_asset.glb'), **kw)
    bpy.data.objects.remove(tmp)
bpy.ops.object.select_all(action='DESELECT')
for o in eyes:
    o.select_set(True)
bpy.context.view_layer.objects.active = eyes[0]
bpy.ops.export_scene.gltf(filepath=str(out / 'emma_eyes.glb'), **kw)
g = json.loads((work / 'graft.json').read_text())
P = json.loads((work / 'placement.json').read_text())
rep = dict(version=a.keep[:-1] + str(int(a.keep[-1]) + 1), graft=g, files=files,
           placement={k: P[k] for k in ('mesh', 'scale_mult', 'pitch_deg', 'offset', 'eyes', 'neck')},
           rest=bl.manifold_report(rest), vertex_map='vertex_map.npz: old_to_new[v1 index] -> new index, -1 = removed')
(out / 'rest_mesh_report.json').write_text(json.dumps(rep, indent=1, default=float))
print('published', rep['version'], rep['rest'])
