"""Write the v4.9d files (Blender): the re-lofted tail tip (tail_tip_v49d NEW.npz, V = every vertex) into copies of the
v4.9 rest blend, the v4.9 rig blend and the v4.9c poses blend; vertex coordinates only (the poses are v4.9c's, unchanged).
The poses file is also exported as GLB (as poses_v4 does) with a JSON note.

  env/blender emma3d/asset/tail_apply_v49d.py -- NEW.npz  REST_IN REST_OUT  RIG_IN RIG_OUT  POSES_IN POSES_OUT.glb
"""
import json
import sys
from pathlib import Path

import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:]
N = np.load(argv[0]); V = N['V'].astype(np.float32); reg = N['region']
keep = np.setdiff1d(np.arange(len(V)), reg)
for src, dst in ((argv[1], argv[2]), (argv[3], argv[4]), (argv[5], argv[6])):
    bpy.ops.wm.open_mainfile(filepath=src)
    body = bpy.data.objects['emma_rest']; me = body.data
    old = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get('co', old); old = old.reshape(-1, 3)
    assert len(old) == len(V), (src, len(old))
    assert np.abs(old[keep] - V[keep]).max() < 1e-6, f'{src}: vertices outside the tail tip differ from the dump'
    me.vertices.foreach_set('co', V.ravel()); me.update()
    out = Path(dst)
    if out.suffix == '.glb':
        bpy.ops.wm.save_as_mainfile(filepath=str(out.with_suffix('.blend')))
        arm = bpy.data.objects['Emma_skin']
        if arm.animation_data:
            arm.animation_data.action = None
        bpy.ops.object.select_all(action='DESELECT')
        body.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
        bpy.ops.export_scene.gltf(filepath=str(out), use_selection=True, export_format='GLB', export_yup=True,
                                  export_apply=False, export_skins=True, export_animations=True,
                                  export_animation_mode='ACTIONS', export_materials='NONE')
        prev = Path(src).with_suffix('.json')
        rep = json.loads(prev.read_text()) if prev.exists() else {}
        rep['v49d'] = dict(note='v4.9c poses unchanged; mesh: tail tip re-lofted (tail_tip_v49d)', moved_vertices=int(len(reg)),
                           max_move_mm=round(float(np.linalg.norm(V - old, axis=1).max() * 1000), 1))
        out.with_suffix('.json').write_text(json.dumps(rep, indent=1))
    else:
        bpy.ops.wm.save_as_mainfile(filepath=str(out))
    print('WROTE', dst, flush=True)
