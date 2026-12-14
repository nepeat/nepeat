"""Publish head_refine.py's result as the current rest mesh (vertices moved only: same topology, order and UVs).
  env/blender emma3d/asset/publish_refined.py -- DIR [--keep v3] [--version v3.1]
Keeps the files being replaced as *_<keep>.*; writes emma_rest.{blend,glb,obj}, emma_rest_asset.glb, emma_eyes.glb and
updates rest_mesh_report.json (head_fit.json from DIR is copied beside it)."""
import argparse
import json
import shutil
from pathlib import Path

import bpy

from emma3d.asset import albedo, bl, frame

ap = argparse.ArgumentParser()
ap.add_argument('work'); ap.add_argument('--keep', default='v3'); ap.add_argument('--version', default='v3.1')
ap.add_argument('--keep-images', action='store_true', help='leave the published head images alone (no lid repaint)')
a = ap.parse_args(bl.args())
work, out = Path(a.work), frame.ASSET
for n in ('emma_rest.blend', 'emma_rest.glb', 'emma_rest.obj', 'emma_rest.mtl', 'emma_rest_asset.glb', 'emma_eyes.glb',
          'rest_mesh_report.json'):
    p = out / n
    k = out / (p.stem + f'_{a.keep}' + p.suffix)
    if p.exists() and not k.exists():
        shutil.copy2(p, k)
for n in ('head_fit.json', 'head_fit.md', 'head_placement.json'):
    if (work / n).exists():
        if n == 'head_placement.json' and (out / n).exists() and not (out / f'head_placement_{a.keep}.json').exists():
            shutil.copy2(out / n, out / f'head_placement_{a.keep}.json')
        shutil.copy2(work / n, out / n)
bpy.ops.wm.open_mainfile(filepath=str(work / 'emma_rest_refined.blend'))
rest = bpy.data.objects['emma_rest']
albedo.set_images(out / 'albedo_paint_4k.png', out / 'albedo_head_paint_4k.png', out / 'albedo_neck_paint_4k.png')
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
bpy.context.view_layer.update()
eyes = [o for o in bpy.data.objects if o.name.startswith(('eye_', 'cornea_'))]
bpy.ops.object.select_all(action='DESELECT')
for o in eyes:
    o.select_set(True)
bpy.context.view_layer.objects.active = eyes[0]
bpy.ops.export_scene.gltf(filepath=str(out / 'emma_eyes.glb'), **kw)
rep = json.loads((out / 'rest_mesh_report.json').read_text())
rep['version'] = a.version
rep.setdefault('refines', {})[a.version] = {k: v for k, v in json.loads((work / 'head_fit.json').read_text()).items()
                                             if k in ('eyes', 'warps', 'flap_verts_relaxed', 'lid_paint', 'crown_op', 'crown_before', 'crown_final')}
rep['rest'] = bl.manifold_report(rest)
(out / 'rest_mesh_report.json').write_text(json.dumps(rep, indent=1, default=float))
print('published', a.version, rep['rest'])
