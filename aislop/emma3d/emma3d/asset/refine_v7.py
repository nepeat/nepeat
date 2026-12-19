"""Fit Emma to the gallery and Front Entry walk. Build the Blender asset and render locally."""

import argparse

import bpy
import numpy as np
from mathutils import Vector

from emma3d.asset import bl, gait_v7, shape_v7
from emma3d.asset.stand_v7 import OUT, open_stand
from emma3d.fur import groom_render as gr

FILE = OUT / 'final/emma_v7.blend'


def aim(cam, arm, view):
    head = arm.pose.bones['head']
    mid = head.matrix @ head.bone.matrix_local.inverted() @ Vector((0, -0.210, 0.26))
    if view in ('face', 'portrait', 'profile'):
        gr.orbit(cam, mid, 0.64, {'face': -37, 'portrait': -1, 'profile': 57}[view], 4, 113)
    else:
        gr.orbit(
            cam,
            (0, 0.015, 0.155),
            1.66,
            {'side': 90, 'right': -90, 'hero': -53, 'left': 34, 'front': 0}[view],
            7 if view in ('side', 'right') else 11,
            77 if view in ('side', 'right') else 79,
        )
    cam.data.clip_start = 0.01


def save(arm):
    sc = bpy.context.scene
    gait_v7.set_action(arm, bpy.data.actions['idle'])
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = True
    for name, view in [('cam_front', 'face'), ('cam_34', 'hero'), ('cam_side', 'right')]:
        aim(bpy.data.objects[name], arm, view)
    sc.camera = bpy.data.objects['cam_34']
    sc.render.resolution_x = sc.render.resolution_y = 1000
    sc.cycles.samples = 96
    sc.frame_start, sc.frame_end = 0, 149
    bpy.context.preferences.filepaths.save_version = 0
    bpy.data.orphans_purge(do_recursive=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(FILE), compress=True)


def clean_groom(arm):
    """Detect roots on ambiguous UV seams by translating the rig through a full crossing."""
    gait_v7.set_action(arm, bpy.data.actions['crossing'])
    bpy.context.scene.frame_set(54)
    dropped = 0
    for ob in bpy.data.objects:
        if ob.type != 'CURVES' or not ob.modifiers:
            continue
        mod = ob.modifiers[0]
        cuts = [n for n in mod.node_group.nodes if n.type == 'DELETE_GEOMETRY']
        for n in cuts:
            n.mute = True
        mod.show_viewport = True
        d = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        assert len(d.curves) == len(ob.data.curves)
        co = np.empty((len(d.curves), len(d.points) // len(d.curves), 3), 'f')
        d.attributes['position'].data.foreach_get('vector', co.ravel())
        assert np.isfinite(co).all()
        bad = np.flatnonzero(co[:, 0, 1] > -0.32)
        mod.show_viewport = False
        for n in cuts:
            n.mute = False
        if len(bad):
            dropped += len(bad)
            print('removing unmatched roots', ob.name, len(bad), flush=True)
            ob.data.remove_curves(indices=bad.tolist())
    gait_v7.set_action(arm, bpy.data.actions['idle'])

    return dropped


def check_seams(arm):
    # The order in which Blender resolves nearly coincident faces on UV
    # boundaries varies across evaluations. Exercise multiple full evaluations.
    clear = 0
    for _ in range(12):
        clear = clear + 1 if clean_groom(arm) == 0 else 0
        if clear == 4:
            break
    # If a root misses the deformer in a later evaluation it stays *exactly*
    # in its rest position. Exclude those strands on the animated head/torso,
    # leaving all of them present in the neutral stand.
    for name in ('fur_coat', 'fur_face', 'fur_ruff', 'fur_undercoat'):
        nt = bpy.data.objects[name].modifiers[0].node_group
        nodes = nt.nodes
        link = nt.links.new
        deformation = next(n for n in nodes if n.type == 'DEFORM_CURVES_ON_SURFACE')
        incoming = deformation.inputs[0].links[0].from_socket
        output = deformation.outputs[0].links[0].to_socket
        before = nodes.new('GeometryNodeCaptureAttribute')
        before.domain = 'CURVE'
        before.capture_items.new('VECTOR', 'Centre')
        position = nodes.new('GeometryNodeInputPosition')
        link(incoming, before.inputs[0])
        link(position.outputs[0], before.inputs[1])
        link(before.outputs[0], deformation.inputs[0])
        delta = nodes.new('ShaderNodeVectorMath')
        delta.operation = 'DISTANCE'
        link(before.outputs[1], delta.inputs[0])
        link(position.outputs[0], delta.inputs[1])
        stuck = nodes.new('ShaderNodeMath')
        stuck.operation = 'LESS_THAN'
        link(delta.outputs['Value'], stuck.inputs[0])
        stuck.inputs[1].default_value = 1e-7
        nose = nodes.new('GeometryNodeObjectInfo')
        nose.transform_space = 'RELATIVE'
        nose.inputs['Object'].default_value = bpy.data.objects['nose']
        movement = nodes.new('ShaderNodeVectorMath')
        movement.operation = 'DISTANCE'
        link(nose.outputs['Location'], movement.inputs[0])
        movement.inputs[1].default_value = shape_v7.HEAD_SHIFT * 0.001
        posed = nodes.new('ShaderNodeMath')
        posed.operation = 'GREATER_THAN'
        link(movement.outputs['Value'], posed.inputs[0])
        posed.inputs[1].default_value = 0.0001
        both = nodes.new('FunctionNodeBooleanMath')
        both.operation = 'AND'
        link(stuck.outputs[0], both.inputs[0])
        link(posed.outputs[0], both.inputs[1])
        delete = nodes.new('GeometryNodeDeleteGeometry')
        delete.domain = 'CURVE'
        link(deformation.outputs[0], delete.inputs[0])
        link(both.outputs[0], delete.inputs['Selection'])
        link(delete.outputs[0], output)


def boards():
    """A fixed floor with visible seams, periodic across two full strides."""
    nt = bpy.data.materials['slate'].node_tree
    bs = nt.nodes['Principled BSDF']
    bs.inputs['Emission Strength'].default_value = 0.095
    coord = nt.nodes.new('ShaderNodeNewGeometry')
    split = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(coord.outputs['Position'], split.inputs[0])

    def math_node(kind, a, b):
        m = nt.nodes.new('ShaderNodeMath')
        m.operation = kind
        nt.links.new(a, m.inputs[0])
        m.inputs[1].default_value = b
        return m.outputs[0]

    def seam(socket, spacing, width):
        v = math_node('DIVIDE', socket, spacing)
        v = math_node('FRACT', v, 0)
        v = math_node('SUBTRACT', v, 0.5)
        v = math_node('ABSOLUTE', v, 0)
        return math_node('LESS_THAN', v, width / spacing)

    join = nt.nodes.new('ShaderNodeMath')
    join.operation = 'MAXIMUM'
    nt.links.new(seam(split.outputs[0], 0.139, 0.0008), join.inputs[0])
    nt.links.new(seam(split.outputs[1], gait_v7.STRIDE * 0.001, 0.00085), join.inputs[1])
    mix = nt.nodes.new('ShaderNodeMixRGB')
    floor = math_node('LESS_THAN', split.outputs[2], 0.001)
    limit = nt.nodes.new('ShaderNodeMath')
    limit.operation = 'MULTIPLY'
    nt.links.new(floor, limit.inputs[0])
    nt.links.new(join.outputs[0], limit.inputs[1])
    nt.links.new(limit.outputs[0], mix.inputs[0])
    mix.inputs[1].default_value = (0.255, 0.20, 0.157, 1)
    mix.inputs[2].default_value = (0.101, 0.071, 0.05, 1)
    nt.links.new(mix.outputs[0], bs.inputs['Base Color'])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--build', action='store_true')
    ap.add_argument('--save', action='store_true')
    ap.add_argument('--views', nargs='+', default=[])
    ap.add_argument('--entry', action='store_true')
    ap.add_argument('--frames', nargs='+', type=int, default=[])
    ap.add_argument('--width', type=int, default=704)
    ap.add_argument('--spp', type=int, default=12)
    a = ap.parse_args(bl.args())
    for name in ['renders', 'walk', 'final']:
        (OUT / name).mkdir(exist_ok=True)
    if a.build:
        arm, body = open_stand()
        shape_v7.rebase(arm, body)
        gait_v7.bake(arm)
        boards()
        check_seams(arm)
        if a.save:
            save(arm)
    else:
        bpy.ops.wm.open_mainfile(filepath=str(FILE))
        arm = bpy.data.objects['Emma_skin']
        assert all(im.packed_file for im in bpy.data.images if im.source == 'FILE' and im.users)
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = False
    if not (a.frames or a.views):
        return
    sc = bpy.context.scene
    gr.gpu()
    sc.cycles.samples = a.spp
    sc.render.resolution_x = a.width
    gait_v7.set_action(arm, bpy.data.actions['idle'])
    for view in a.views:
        aim(sc.camera, arm, view)
        sc.render.resolution_y = int(a.width * 0.67) // 2 * 2 if view in ('side', 'right') else a.width
        gr.render(OUT / 'renders' / f'emma_v7_{view}.png')
    gait_v7.set_action(arm, bpy.data.actions['crossing'])
    lights = {o: o.location.copy() for o in bpy.data.objects if o.type == 'LIGHT'}
    for i in a.frames:
        sc.frame_set(i)
        y = -i * gait_v7.STRIDE * 0.001 / gait_v7.PERIOD
        for ob, pos in lights.items():
            ob.location = pos + Vector((0, y, 0))
        if a.entry:
            # Approximate the high view of the rug, for a separate pose comparison.
            (OUT / 'entry').mkdir(exist_ok=True)
            gr.orbit(sc.camera, (0, y + 0.020, 0.145), 1.78, -75, 46, 76)
        else:
            gr.orbit(sc.camera, (0, y + 0.008, 0.151), 1.73, -78, 8, 78)
        sc.render.resolution_y = int(a.width * 0.625) // 2 * 2
        gr.render(OUT / ('entry' if a.entry else 'walk') / f'{i:03d}.png')


if __name__ == '__main__':
    main()
