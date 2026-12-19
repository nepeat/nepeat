"""Build v5 or v6 locally from the packaged v4 and the v4.9 lid indices (Blender 5)."""

import argparse
import json

import bpy
import numpy as np
from mathutils import Vector

from emma3d.asset import bl, face_v5, frame, gait_v5, legs_v5
from emma3d.fur import fill_v6, locks_v5
from emma3d.fur import groom_render as gr

OUT = frame.ROOT / 'data/out/asset_v5'
BASE = frame.ROOT / 'data/out/asset_v4/final/emma_v4.blend'


def sculpt(body, v6=False):
    d = body.data
    p = np.empty((len(d.vertices), 3), 'f')
    d.vertices.foreach_get('co', p.ravel())
    p *= 1000
    legs_v5.weights(body, p, v6)
    legs_v5.body_warp(p, v6)
    face_v5.soften(p)
    d.vertices.foreach_set('co', (p * 0.001).ravel())
    d.update()


def bind(ob, arm):
    mw = ob.matrix_world.copy()
    ob.parent = arm
    ob.parent_type = 'BONE'
    ob.parent_bone = 'head'
    ob.matrix_world = mw


def stage(sc):
    sc.render.film_transparent = False
    sc.render.image_settings.file_format = 'PNG'
    sc.render.resolution_percentage = 100
    sc.cycles.use_denoising = True
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.015
    sc.cycles.max_bounces = 28
    sc.cycles.glossy_bounces = sc.cycles.transmission_bounces = 24
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'AgX - Medium High Contrast'
    sc.view_settings.exposure = -0.84
    sc.render.fps = 30
    sc.world = bpy.data.worlds.new('studio')
    sc.world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.36, 0.38, 0.43, 1)
    sc.world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.78
    lights = []
    for n, pos, power, size, col in [
        ('v4_key', (-0.58, -0.75, 0.82), 22, 0.75, (1, 0.96, 0.90)),
        ('v4_fill', (0.63, -0.45, 0.46), 9, 0.8, (0.87, 0.92, 1)),
        ('v4_rim', (0.14, 0.63, 0.77), 32, 0.58, (1, 0.96, 0.89)),
    ]:
        ob = bpy.data.objects[n]
        ob.location = pos
        ob.rotation_euler = (Vector((0, -0.08, 0.17)) - ob.location).to_track_quat('-Z', 'Y').to_euler()
        ob.data.energy, ob.data.size, ob.data.color = power, size, col
        lights.append(ob)
    gr.catchlight(lights, Vector((-0.62, -1.2, 0.80)), 0.65)
    bpy.data.lights['catchlight'].shadow_soft_size = 0.235
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=3, depth=6, location=(0, 0, 2.999))
    floor = bpy.context.object
    floor.name = 'studio floor'
    bevel = floor.modifiers.new('cove', 'BEVEL')
    bevel.width, bevel.segments = 1.0, 32
    slate = face_v5.material('slate', (0.155, 0.19, 0.23), 1)
    bs = slate.node_tree.nodes['Principled BSDF']
    bs.inputs['Emission Color'].default_value = (0.23, 0.29, 0.35, 1)
    bs.inputs['Emission Strength'].default_value = 0.145
    floor.data.materials.append(slate)


def aim(cam, arm, view):
    head = arm.pose.bones['head']
    mid = head.matrix @ head.bone.matrix_local.inverted() @ Vector((0.0196, -0.185, 0.234))
    if view in ('face', 'portrait', 'profile'):
        gr.orbit(cam, mid + Vector((0, 0, -0.009)), 0.71, {'face': 6, 'portrait': -26, 'profile': 78}[view], 5, 111)
    else:
        gr.orbit(
            cam,
            (0, 0.022, 0.157),
            1.6,
            {'hero': -38, 'side': 90, 'back': 146, 'left': 43, 'right': -90}[view],
            6 if view in ('side', 'right') else 13,
            69 if view in ('side', 'right') else 84,
        )
    cam.data.clip_start = 0.01


def save(sc, arm, out, version):
    # Keep a lightweight subset in the viewport, the full groom when rendering.
    for ob in bpy.data.objects:
        if ob.type != 'CURVES' or not ob.modifiers:
            continue
        mod = ob.modifiers[0]
        if len(ob.data.curves) > 10000:
            nt = mod.node_group
            inp = next(n for n in nt.nodes if n.type == 'GROUP_INPUT')
            to = inp.outputs[0].links[0].to_socket
            cut = nt.nodes.new('GeometryNodeDeleteGeometry')
            cut.domain = 'CURVE'
            mode = nt.nodes.new('GeometryNodeIsViewport')
            chance = nt.nodes.new('FunctionNodeRandomValue')
            chance.data_type = 'BOOLEAN'
            chance.inputs['Probability'].default_value = 0.974
            both = nt.nodes.new('FunctionNodeBooleanMath')
            both.operation = 'AND'
            nt.links.new(mode.outputs[0], both.inputs[0])
            nt.links.new(next(o for o in chance.outputs if o.type == 'BOOLEAN'), both.inputs[1])
            nt.links.new(both.outputs[0], cut.inputs['Selection'])
            nt.links.new(inp.outputs[0], cut.inputs[0])
            nt.links.new(cut.outputs[0], to)
        mod.show_viewport = True
    for cam, v in [('cam_front', 'face'), ('cam_34', 'hero'), ('cam_side', 'right')]:
        aim(bpy.data.objects[cam], arm, v)
    sc.camera = bpy.data.objects['cam_34']
    sc.render.resolution_x = sc.render.resolution_y = 1000
    sc.cycles.samples = 128
    sc.render.filepath = '//../renders/preview_'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.data.orphans_purge(do_recursive=True)
    for im in bpy.data.images:
        if im.source == 'FILE' and im.users and not im.packed_file:
            print('packing', im.name, bpy.path.abspath(im.filepath), flush=True)
            im.pack()
    for area in bpy.context.screen.areas:
        if area.type == 'VIEW_3D':
            space = area.spaces.active
            space.region_3d.view_perspective = 'CAMERA'
            space.overlay.show_overlays = False
            space.shading.color_type = 'TEXTURE'
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = arm
    bpy.ops.wm.save_as_mainfile(filepath=str(out / f'final/emma_{version}.blend'), compress=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--views', nargs='*', default=[])
    ap.add_argument('--spp', type=int, default=16)
    ap.add_argument('--res', type=int, default=640)
    ap.add_argument('--prefix', default='draft')
    ap.add_argument('--face-only', action='store_true')
    ap.add_argument('--save', action='store_true')
    ap.add_argument('--pose', default='idle')
    ap.add_argument('--frame', type=int, default=0)
    ap.add_argument('--v6', action='store_true')
    a = ap.parse_args(bl.args())
    version = 'v6' if a.v6 else 'v5'
    out = OUT.parent / f'asset_{version}'
    for sub in ['renders', 'final', 'textures']:
        (out / sub).mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(BASE))
    sc = bpy.context.scene
    arm, body = (bpy.data.objects[n] for n in ['Emma_skin', 'emma_rest'])
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = False
            if a.face_only and ob.name in ('fur_coat', 'fur_legs', 'fur_tail'):
                ob.hide_render = True
    arm.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    sculpt(body, a.v6)
    extras = face_v5.details(body, out / 'textures', False)
    for ob in extras:
        bind(ob, arm)
    arm.data.pose_position = 'POSE'
    bpy.context.view_layer.update()
    base = gait_v5.author(arm, a.v6)

    legs = legs_v5.build(arm, base, not a.face_only, a.v6)
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = False
    checks = gait_v5.validate(arm, legs)
    (out / 'contacts.json').write_text(json.dumps(checks, indent=1))
    locks_v5.style(a.face_only, a.v6)
    if a.v6 and not a.face_only:
        fill_v6.grow(body)
    gait_v5.set_action(arm, bpy.data.actions[a.pose])
    sc.frame_set(a.frame)
    stage(sc)
    if a.views:
        gr.gpu()
    sc.cycles.denoiser = 'OPTIX'
    if a.save:
        assert not a.face_only
        save(sc, arm, out, version)
    for view in a.views:
        aim(sc.camera, arm, view)
        gr.render(out / 'renders' / f'{a.prefix}_{view}.png', a.res, a.spp)


if __name__ == '__main__':
    main()
