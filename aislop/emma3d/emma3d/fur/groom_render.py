"""Renders of the groom (run inside Blender): studio turntable, close-ups, real-keyframe cameras, silhouettes.

  env/blender emma3d/fur/groom_render.py -- --blend data/out/fur/groom/emma_fur.blend --out data/out/fur/groom/renders
      [--what turntable,closeups,keyframes,silhouettes] [--res 768] [--spp 64] [--no-fur 1] [--cams cams.json] [--light warm]
Neutral soft studio: grey backdrop (sweep), large soft key + fill + rim area lights, filmic-free 'Standard' view so the
albedo whites stay readable. Silhouettes: holdout-free alpha renders from given cameras (OpenCV K and camera_from_canon)
for the mask comparison (fur_check.py).
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]


def args():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {}
    for k in range(0, len(a) - 1, 2):
        out[a[k].lstrip('-')] = a[k + 1]
    return out


def gpu():
    p = bpy.context.preferences.addons['cycles'].preferences
    p.compute_device_type = 'CUDA'
    p.get_devices()
    for d in p.devices:
        d.use = d.type == 'CUDA'
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'GPU'


WARM = (1.0, 0.70, 0.42)   # ~2700-3000 K lamp, roughly the food camera's evening light


def studio(target, size, warm=False):
    sc = bpy.context.scene
    w = sc.world or bpy.data.worlds.new('w'); sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']; bg.inputs['Strength'].default_value = 0.35
    bg.inputs['Color'].default_value = (0.5 * WARM[0], 0.5 * WARM[1], 0.5 * WARM[2], 1) if warm else (0.5, 0.5, 0.5, 1)
    # backdrop sweep: a big plane below + one behind, mid grey
    mat = bpy.data.materials.new('backdrop'); mat.use_nodes = True
    mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.32, 0.32, 0.32, 1)
    mat.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.9
    bpy.ops.mesh.primitive_plane_add(size=size * 12, location=(target[0], target[1], 0))
    floor = bpy.context.object; floor.name = 'backdrop'; floor.data.materials.append(mat)
    def area(name, loc, energy, sz):
        L = bpy.data.lights.new(name, 'AREA'); L.energy = energy; L.size = sz
        if warm:
            L.color = WARM
        o = bpy.data.objects.new(name, L); sc.collection.objects.link(o); o.location = loc
        d = Vector(target) - Vector(loc); o.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
        return o
    r = size * 3
    area('key', (target[0] - r, target[1] - r * 0.6, target[2] + r * 0.9), 60 * size ** 2 / 0.25, size * 2.5)
    area('fill', (target[0] + r, target[1] - r * 0.2, target[2] + r * 0.5), 25 * size ** 2 / 0.25, size * 3)
    area('rim', (target[0] + r * 0.3, target[1] + r, target[2] + r * 0.8), 30 * size ** 2 / 0.25, size * 2)
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'


def camera(name='cam'):
    c = bpy.data.cameras.new(name); o = bpy.data.objects.new(name, c)
    bpy.context.scene.collection.objects.link(o); bpy.context.scene.camera = o
    return o


def orbit(cam, target, dist, az_deg, el_deg, lens=85):
    az, el = math.radians(az_deg), math.radians(el_deg)
    # az 0 = in front of her nose (-Y), counter-clockwise seen from above
    loc = Vector(target) + dist * Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    cam.location = loc
    cam.rotation_euler = (Vector(target) - loc).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens


def opencv_camera(cam, M, K, W, H):
    """M: camera_from_canon (OpenCV axes), K pixels -> Blender camera."""
    M = np.asarray(M, float)
    sc_ = np.cbrt(np.linalg.det(M[:3, :3]))          # camera_from_canon may carry the metres -> tiles scale
    R, t = M[:3, :3] / sc_, M[:3, 3] / sc_
    C = -R.T @ t
    Rbl = R.T @ np.diag([1, -1, -1])   # columns: camera x, y(up), z(back) in world
    m = np.eye(4); m[:3, :3] = Rbl; m[:3, 3] = C
    cam.matrix_world = Matrix(m.tolist())
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = W, H
    cam.data.sensor_fit = 'HORIZONTAL'; cam.data.sensor_width = 36.0
    cam.data.lens = K[0][0] / W * 36.0
    cam.data.shift_x = -(K[0][2] - W / 2) / W
    cam.data.shift_y = (K[1][2] - H / 2) / W
    cam.data.clip_start = 0.01


def render(path, res=None, spp=None):
    sc = bpy.context.scene
    if res:
        sc.render.resolution_x = sc.render.resolution_y = res
    if spp:
        sc.cycles.samples = spp
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def main():
    a = args()
    bpy.ops.wm.open_mainfile(filepath=a['blend'])
    gpu()
    sc = bpy.context.scene
    sc.cycles.samples = int(a.get('spp', 64)); sc.cycles.use_denoising = True
    sc.render.film_transparent = False
    sc.cycles.max_bounces = int(a.get('bounces', 8)); sc.cycles.transparent_max_bounces = 16
    out = Path(a['out']); out.mkdir(parents=True, exist_ok=True)
    body = bpy.data.objects[a.get('mesh', 'emma_rest')]
    if a.get('no-fur') == '1':
        for o in bpy.data.objects:
            if o.type == 'CURVES':
                o.hide_render = True
    ref = bpy.data.objects.get('emma_src')
    if ref:
        ref.hide_render = True
    bb = np.array([body.matrix_world @ Vector(c) for c in body.bound_box])
    lo, hi = bb.min(0), bb.max(0)
    target = ((lo + hi) / 2).tolist(); size = float((hi - lo).max())
    what = a.get('what', 'turntable').split(',')
    res = int(a.get('res', 768))
    cam = camera()
    if a.get('no-shrink') == '1':
        for m in body.modifiers:
            if m.name == 'fur_shrink':
                m.show_render = False
    sc.render.use_persistent_data = True   # keep the evaluated groom between the many renders
    if 'exposure' in a:
        sc.view_settings.exposure = float(a['exposure'])
    if 'view' in a:
        sc.view_settings.view_transform = a['view']; sc.view_settings.look = 'None'
    if 'action' in a:                      # display pose of the assembled rig (e.g. stand, alert)
        arm = next((o for o in bpy.data.objects if o.type == 'ARMATURE'), None)
        if arm is not None and a['action'] in bpy.data.actions:
            arm.animation_data_create(); arm.animation_data.action = bpy.data.actions[a['action']]
            arm.data.pose_position = 'POSE'; sc.frame_set(int(bpy.data.actions[a['action']].frame_range[0]))
    if a.get('head-only') == '1':   # head outline: only the head part of the skin and the head's own hair
        for o in bpy.data.objects:
            if o.type == 'CURVES' and o.name in ('fur_coat', 'fur_guard', 'fur_whiskers'):
                o.hide_render = True
        me = body.data
        if 'part' in me.attributes:
            tm = bpy.data.materials.new('holdout_body'); tm.use_nodes = True
            nt = tm.node_tree; nt.nodes.clear()
            o_ = nt.nodes.new('ShaderNodeOutputMaterial'); tr = nt.nodes.new('ShaderNodeBsdfTransparent')
            nt.links.new(tr.outputs[0], o_.inputs['Surface'])
            me.materials.append(tm); idx = len(me.materials) - 1
            pp = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', pp)
            mi = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get('material_index', mi)
            hide = pp != 1
            if 'fur_head_zone' in me.attributes:   # only the head itself (in front of the neck cut), not the neck sleeve
                hz = np.empty(len(me.vertices), np.int32); me.attributes['fur_head_zone'].data.foreach_get('value', hz)
                ls = np.empty(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', ls)
                st = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get('loop_start', st)
                hide |= np.minimum.reduceat(hz[ls], st) < 0
            mi[hide] = idx; me.polygons.foreach_set('material_index', mi)
    if 'silhouettes' in what:
        sc.render.film_transparent = True
        sc.cycles.samples = int(a.get('spp', 16)); sc.cycles.use_denoising = False
        for c in json.loads(Path(a['cams']).read_text()):
            opencv_camera(cam, c['camera_from_canon'], c['K'], c['W'], c['H'])
            render(out / f"sil_{c['id']}.png")
        return
    if a.get('rest-pose') == '1':      # assembled file: show the rest pose the cameras were composed for
        for o in bpy.data.objects:
            if o.type == 'ARMATURE':
                o.data.pose_position = 'REST'
    if a.get('file-lights') == '1':    # use the file's own studio (assembled emma.blend); warm = tint its lights
        for o in bpy.data.objects:
            if o.type == 'LIGHT' and a.get('light') == 'warm':
                o.data.color = WARM
        if a.get('light') == 'warm' and sc.world and sc.world.use_nodes and 'Background' in sc.world.node_tree.nodes:
            bgn = sc.world.node_tree.nodes['Background']; c0 = bgn.inputs['Color'].default_value
            bgn.inputs['Color'].default_value = (c0[0] * WARM[0], c0[1] * WARM[1], c0[2] * WARM[2], 1)
        fl = bpy.data.objects.get('floor')
        if fl is not None and 'keyframes' in what:
            fl.hide_render = True
    else:
        studio(target, size, warm=a.get('light') == 'warm')
    if 'turntable' in what:
        n = int(a.get('frames', 8))
        for k in range(n):
            orbit(cam, target, size * float(a.get('dist', 2.4)), 360 * k / n, float(a.get('el', 20)))
            render(out / f'{a.get("prefix", "tt")}_{k:03d}.png', res)
    if 'closeups' in what:
        spots = {'head': ((0, -0.17, 0.16), 0.16, 60, 15), 'ruff': ((0, -0.13, 0.11), 0.2, 35, 10),
                 'flank': ((0, 0.0, 0.15), 0.3, 90, 15), 'tail': ((0, 0.19, 0.10), 0.3, 140, 15)}
        for k, (t, d, az, el) in spots.items():
            orbit(cam, t, d * 1.6, az, el, lens=60)
            render(out / f'close_{k}.png', res)
    if 'head' in what:   # head close-ups: front, three-quarter, profile, aimed at the eyes' midpoint
        eyes = [bpy.data.objects.get(n) for n in ('eye_L', 'eye_R')]
        if all(eyes):
            t = np.mean([np.mean([np.array(o.matrix_world @ Vector(c)) for c in o.bound_box], 0) for o in eyes], 0)
            t = (t + np.array([0, 0.012, -0.01])).tolist()
        else:
            t = [0.0, -0.18, 0.2]
        for name, az, el in (('front', 0, 6), ('threequarter', 35, 8), ('profile', 90, 5), ('threequarter_r', -35, 8)):
            orbit(cam, t, float(a.get('head_dist', 0.24)), az, el, lens=85)
            render(out / f"{a.get('prefix', 'head')}_{name}.png", int(a.get('res', 1024)))
    if 'keyframes' in what:   # transparent, no backdrop: composited over the real crop afterwards
        sc.render.film_transparent = True
        if bpy.data.objects.get('backdrop'):
            bpy.data.objects['backdrop'].hide_render = True
        for c in json.loads(Path(a['cams']).read_text()):
            opencv_camera(cam, c['camera_from_canon'], c['K'], c['W'], c['H'])
            render(out / f"{a.get('prefix', 'key')}_{c['id']}.png")


if __name__ == '__main__':
    main()
