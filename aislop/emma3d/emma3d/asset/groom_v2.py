"""Groom inputs for the grafted (v2) rest mesh (Blender): repaint the new head island in FUR's UV region map
(emma3d.fur.body's rules expect the old bowed head and call most of the new head 'chest'), and write groom parameters
with the eye / nose UVs of the new head.

  env/blender emma3d/asset/groom_v2.py -- WORK      (WORK = the graft_head work dir: placement.json)
Rules on the head (in front of the neck cut plane): ear = above the ear bases and off the midline; face = in front of
the eyes' plane (muzzle, cheeks, brow); head = the rest. Writes data/out/fur/groom/groom_regions.png (patched in place)
and data/out/asset/groom_v2.json (emma3d/fur/groom.json + features_uv, bare_eye for the eye spheres, v2 albedo).
"""
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from emma3d.asset import bl, frame

REG = ['back', 'head', 'face', 'chest', 'belly', 'britches', 'tail', 'leg', 'paw', 'ear']
ROOT = frame.ROOT
work = Path(bl.args()[0])
P = json.loads((work / 'placement.json').read_text())
lm = P['landmarks_canonical_m']
p0, n = np.array(P['cut_point']), np.array(P['cut_normal_toward_body'])
bpy.ops.wm.open_mainfile(filepath=str(frame.ASSET / 'emma_rest.blend'))
ob = bpy.data.objects['emma_rest']; me = ob.data
part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
eyes = [np.array(P['eyes'][k]['xyz'] if k in P.get('eyes', {}) else lm[k]['xyz']) for k in ('eye_left', 'eye_right')]
eye_r = max(P.get('eyes', {}).get('eye_left', {}).get('radius', 0.008), 0.006)
mid_x = (eyes[0][0] + eyes[1][0]) / 2
ear_z = (lm['ear_base_left']['xyz'][2] + lm['ear_base_right']['xyz'][2]) / 2
eye_y = (eyes[0][1] + eyes[1][1]) / 2
mp = Path(ROOT / 'data/out/fur/groom/groom_regions.png')
img = bpy.data.images.load(str(mp)); W, H = img.size
px = np.empty(W * H * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(H, W, 4)
counts = {}
for p in me.polygons:
    if part[p.index] != 1:
        continue
    c = np.array(p.center)
    if (c - p0) @ n >= 0:
        continue                                   # neck / chest sleeve: keep the body rules (ruff)
    if c[2] > ear_z - 0.004 and abs(c[0] - mid_x) > 0.012:
        r = 'ear'
    elif c[1] < eye_y + 0.012:
        r = 'face'
    else:
        r = 'head'
    counts[r] = counts.get(r, 0) + 1
    val = 20 * REG.index(r) / 255.0
    q = uv[p.loop_start:p.loop_start + p.loop_total] * [W, H]
    x0, y0 = np.maximum(np.floor(q.min(0)).astype(int) - 1, 0); x1, y1 = np.minimum(np.ceil(q.max(0)).astype(int) + 1, [W, H])
    px[y0:y1, x0:x1, :3] = val                     # box fill per face: faces are ~1 texel here, good enough for regions
img.pixels.foreach_set(px.ravel()); img.filepath_raw = str(mp); img.file_format = 'PNG'; img.save()
# eye / nose UVs: closest surface point to the eye centres and the nose tip
tree = BVHTree.FromObject(ob, bpy.context.evaluated_depsgraph_get())
def uv_at(pt):
    loc, _, fi, _ = tree.find_nearest(Vector(pt))
    poly = me.polygons[fi]
    from mathutils.interpolate import poly_3d_calc
    w = poly_3d_calc([me.vertices[v].co for v in poly.vertices], loc)
    return [float(sum(wj * uv[poly.loop_start + j][k] for j, wj in enumerate(w))) for k in range(2)]
G = json.loads((ROOT / 'emma3d/fur/groom.json').read_text())
G['mesh'] = 'data/out/asset/emma_rest.blend'
G['albedo'] = 'data/out/asset/albedo_paint_4k.png'
G['features_uv'] = {'eye_l': uv_at(eyes[0]), 'eye_r': uv_at(eyes[1]), 'nose': uv_at(lm['nose_tip']['xyz'])}
G['_features_doc'] = 'v2 (grafted head): UVs of the surface points nearest the eye-sphere centres and the nose-tip landmark'
G['bare_eye'] = round(1.3 * eye_r, 4)
(frame.ASSET / 'groom_v2.json').write_text(json.dumps(G, indent=1))
print('head regions', counts, 'features', G['features_uv'], 'bare_eye', G['bare_eye'])
