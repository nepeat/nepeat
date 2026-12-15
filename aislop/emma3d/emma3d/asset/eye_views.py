"""Blender: eye close-ups of a rig (v4.7 lid check): front, both 3/4s and both profiles about the eyes' midpoint, in
grey shading and (with --images) the flat albedo.

  env/blender emma3d/asset/eye_views.py -- --blend RIG_OR_POSES.blend --out DIR [--pose stand] [--images B H N] [--dist 0.14]
      [--cams head_cams_v45.json --only id,id --zoom 2.2]

With --cams: the photo-matched head cameras (rest pose), each zoomed --zoom times about the projected eye midpoint
(K' = zoom K about that pixel), written as eye_<id>_geo/flat.png plus eye_cams.json (per id: the eye midpoint pixel in
the head camera's 1000 px frame and the zoom) for eye_sheet.py to crop the photo the same way.
"""
import json
import argparse
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

from emma3d.asset import bl

VIEWS = {'front': 0, 'q3_left': 45, 'q3_right': -45, 'profile_left': 90, 'profile_right': -90}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--blend', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--pose', default=None); ap.add_argument('--images', nargs=3, default=None)
    ap.add_argument('--dist', type=float, default=0.14); ap.add_argument('--res', type=int, default=900)
    ap.add_argument('--el', type=float, default=5.0)
    ap.add_argument('--lit', action='store_true', help='also lit grey (Cycles CPU, one sun from upper left / upper right of the camera): _litL / _litR')
    ap.add_argument('--lit-only', action='store_true'); ap.add_argument('--samples', type=int, default=24)
    ap.add_argument('--cams', default=None); ap.add_argument('--only', default=None); ap.add_argument('--zoom', type=float, default=2.2)
    a = ap.parse_args(bl.args())
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    for m in body.modifiers:
        if m.type != 'ARMATURE':
            m.show_viewport = m.show_render = False
    for o in bpy.data.objects:
        if o.type == 'CURVES' or o.name == 'floor':
            o.hide_render = True
    ad = arm.animation_data or arm.animation_data_create()
    if a.pose:
        ad.action = bpy.data.actions[a.pose]
        if hasattr(ad, 'action_slot') and ad.action.slots:
            ad.action_slot = ad.action.slots[0]
    else:
        ad.action = None
        for pb in arm.pose.bones:
            pb.matrix_basis.identity()
    bpy.context.scene.frame_set(0); bpy.context.view_layer.update()
    eyes = [bpy.data.objects[n] for n in ('eye_L', 'eye_R')]
    em = sum((o.matrix_world.translation for o in eyes), Vector()) / 2
    # head forward: the head bone's rest forward (-y) carried by its pose
    hb = arm.pose.bones['head']
    Rh = (arm.matrix_world @ hb.matrix @ hb.bone.matrix_local.inverted()).to_3x3()
    fwd = Rh @ Vector((0, -1, 0)); fwd.z = 0; fwd.normalize()
    up = Vector((0, 0, 1)); side = fwd.cross(up)
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_WORKBENCH'; sh = sc.display.shading
    sh.light = 'STUDIO'; sh.show_cavity = True; sh.cavity_type = 'BOTH'; sh.show_specular_highlight = True
    sc.render.resolution_x = sc.render.resolution_y = a.res
    sc.view_settings.view_transform = 'Standard'
    cam = bpy.data.objects.get('cam') or bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    if cam.name not in sc.collection.all_objects:
        sc.collection.objects.link(cam)
    sc.camera = cam; cam.data.lens = 50; cam.data.clip_start = 0.005
    if a.images:
        from emma3d.asset import albedo
        albedo.set_images(*a.images)
    grey = None

    def lit(stem):
        # lit grey: one sun (key) from the camera's upper left or upper right and a little in front, a dim even world for
        # fill, every object one matte grey; Cycles on the CPU (small, no GPU lock needed)
        nonlocal grey
        if grey is None:
            grey = bpy.data.materials.new('lit_grey'); grey.use_nodes = True
            bsdf = grey.node_tree.nodes.get('Principled BSDF')
            bsdf.inputs['Base Color'].default_value = (0.42, 0.40, 0.38, 1); bsdf.inputs['Roughness'].default_value = 0.7
            sun = bpy.data.objects.new('key_sun', bpy.data.lights.new('key_sun', 'SUN')); sc.collection.objects.link(sun)
            sun.data.energy = 2.2; sun.data.angle = math.radians(2)
            w = sc.world or bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
            w.node_tree.nodes['Background'].inputs['Color'].default_value = (0.18, 0.18, 0.18, 1)
            w.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.35
        sun = bpy.data.objects['key_sun']
        Rc = cam.matrix_world.to_3x3(); right, upv, back = Rc.col[0], Rc.col[1], Rc.col[2]
        eng = sc.render.engine; sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = a.samples
        sc.cycles.use_denoising = True; bpy.context.view_layer.material_override = grey
        sc.view_settings.view_transform = 'Standard'
        for side, sx in (('L', -1.0), ('R', 1.0)):
            to_light = (right * sx * 0.62 + upv * 0.62 + back * 0.48).normalized()
            sun.rotation_euler = (-to_light).to_track_quat('-Z', 'Y').to_euler()
            sc.render.filepath = str(out / f'{stem}_lit{side}.png'); bpy.ops.render.render(write_still=True)
        bpy.context.view_layer.material_override = None; sc.render.engine = eng

    def shoot(stem):
        if a.lit or a.lit_only:
            lit(stem)
        if a.lit_only:
            return
        sh.light = 'STUDIO'; sh.color_type = 'SINGLE'; sh.single_color = (0.72, 0.70, 0.68); sh.show_cavity = True
        sc.render.filepath = str(out / f'{stem}_geo.png'); bpy.ops.render.render(write_still=True)
        if a.images:
            from emma3d.asset import albedo
            sh.light = 'FLAT'; sh.color_type = 'TEXTURE'; sh.show_cavity = False
            with albedo.gltf_materials(body):
                sc.render.filepath = str(out / f'{stem}_flat.png'); bpy.ops.render.render(write_still=True)
    if a.cams:
        from emma3d.fur import groom_render as gr
        meta = {}
        for c in json.load(open(a.cams)):
            if a.only and c['id'] not in a.only.split(','):
                continue
            M = np.asarray(c['camera_from_canon'], float); K = np.asarray(c['K'], float)
            p = M[:3, :3] @ np.array(em) + M[:3, 3]; e = (K @ (p / p[2]))[:2]
            Kz = K.copy(); Kz[0, 0] *= a.zoom; Kz[1, 1] *= a.zoom
            Kz[0, 2] = (K[0, 2] - e[0]) * a.zoom + c['W'] / 2; Kz[1, 2] = (K[1, 2] - e[1]) * a.zoom + c['H'] / 2
            gr.opencv_camera(cam, M.tolist(), Kz.tolist(), c['W'], c['H'])
            cam.data.clip_start = 0.005
            shoot(f"eye_{c['id']}")
            meta[c['id']] = dict(eye_px=e.tolist(), zoom=a.zoom, W=c['W'], H=c['H'])
        json.dump(meta, open(out / 'eye_cams.json', 'w'), indent=1)
        print('EYES', out)
        return
    for v, az in VIEWS.items():
        ar, er = math.radians(az), math.radians(a.el)
        d = (fwd * math.cos(ar) + side * math.sin(ar)) * math.cos(er) + up * math.sin(er)
        tgt = em.copy()
        if 'profile' in v or 'q3' in v:      # aim at the near eye
            near = max(eyes, key=lambda o: (o.matrix_world.translation - em).dot(d))
            tgt = near.matrix_world.translation.copy()
        cam.location = tgt + d * a.dist
        cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
        sh.light = 'STUDIO'; sh.color_type = 'SINGLE'; sh.single_color = (0.72, 0.70, 0.68); sh.show_cavity = True
        sc.render.filepath = str(out / f'eye_{v}_geo.png'); bpy.ops.render.render(write_still=True)
        if a.images:
            from emma3d.asset import albedo
            sh.light = 'FLAT'; sh.color_type = 'TEXTURE'; sh.show_cavity = False
            with albedo.gltf_materials(body):
                sc.render.filepath = str(out / f'eye_{v}_flat.png'); bpy.ops.render.render(write_still=True)
    print('EYES', out)


if __name__ == '__main__':
    main()
