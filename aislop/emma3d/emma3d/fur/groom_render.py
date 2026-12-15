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
    # OptiX builds the curve BVH on the GPU (CUDA builds a BVH2 on the host: ~10 GB for 3 M strands)
    kind = 'OPTIX'
    try:
        p.compute_device_type = kind
    except TypeError:
        kind = 'CUDA'; p.compute_device_type = kind
    p.get_devices()
    for d in p.devices:
        d.use = d.type == kind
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


NEUTRAL_TONE = dict(ambient=2.3, key=0.15, ceiling=0.0, floor=0.45, exposure=-0.25)   # tone49/ne3: darks within 1-2 L   # neutral judging light: lit side ~1.1x, shade ~0.7x a furnace


def soft_indoor(target, size, strength=1.0, neutral=False, floor=None, tone=None):
    """Soft indoor light like her photos: a bright grey ambient (walls / ceiling bounce), one big soft window-like
    area light from the front-side above, a faint warm-neutral floor bounce. Low contrast, no hard rims.
    neutral: equal-RGB ambient and a grey floor (the colour check: renders compared with white-balanced photos).
    floor: optional 4x4 canon_from_floorplane (posed renders whose floor is not Z = 0); the floor bounces light but is
    not seen by the camera."""
    sc = bpy.context.scene
    w = sc.world or bpy.data.worlds.new('w'); sc.world = w
    w.use_nodes = True
    for o in bpy.data.objects:          # an assembled file's own studio lights would double up
        if o.type == 'LIGHT':
            o.hide_render = True
    tn = dict(ambient=1.0, key=1.0, ceiling=1.0, floor=None, exposure=None, key_size=5.0)
    tn.update(NEUTRAL_TONE if neutral else {}); tn.update(tone or {})
    bg = w.node_tree.nodes['Background']; bg.inputs['Strength'].default_value = 0.9 * strength * tn['ambient']
    bg.inputs['Color'].default_value = (0.55, 0.55, 0.55, 1) if neutral else (0.55, 0.53, 0.5, 1)
    mat = bpy.data.materials.new('floor_soft'); mat.use_nodes = True
    fa = tn['floor'] if tn['floor'] is not None else 0.25
    mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (fa, fa, fa, 1) if neutral else (0.25, 0.22, 0.19, 1)
    mat.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.8
    up = Vector((0, 0, 1))
    if floor is not None:
        F = Matrix(np.asarray(floor, float).tolist())
        bpy.ops.mesh.primitive_plane_add(size=size * 14)
        fl = bpy.context.object; fl.name = 'backdrop'; fl.matrix_world = F; fl.data.materials.append(mat)
        fl.visible_camera = False
        up = (F.to_3x3() @ Vector((0, 0, 1))).normalized()
    elif bpy.data.objects.get('floor') is not None:     # assembled file: its floor sits under the posed paws
        fl = bpy.data.objects['floor']; fl.data.materials.clear(); fl.data.materials.append(mat)
    else:
        bpy.ops.mesh.primitive_plane_add(size=size * 14, location=(target[0], target[1], 0))
        fl = bpy.context.object; fl.name = 'backdrop'; fl.data.materials.append(mat)
        fl.visible_camera = not bpy.context.scene.render.film_transparent    # transparent renders: bounce only
    r = size * 3.5
    lights = []
    # light positions in a frame whose z is the floor normal (canon when the floor is Z = 0)
    Rf = up.to_track_quat('Z', 'Y').to_matrix() if floor is not None else Matrix.Identity(3)
    for name, off, e, sz in (('window', (-r * 0.6, -r * 0.7, r * 0.9), 140, size * tn['key_size']), ('ceiling', (0, 0, r), 60, size * 6)):
        loc = Vector(target) + Rf @ Vector(off)
        L = bpy.data.lights.new(name, 'AREA'); L.energy = e * strength * size ** 2 / 0.25 * tn['key' if name == 'window' else 'ceiling']; L.size = sz
        o = bpy.data.objects.new(name, L); sc.collection.objects.link(o); o.location = loc
        o.rotation_euler = (Vector(target) - loc).to_track_quat('-Z', 'Y').to_euler()
        lights.append(o)
    catchlight(lights, Vector(target) + Rf @ Vector((-r * 0.6, -r * 0.7, r * 0.9)), strength)
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    if tn['exposure'] is not None:
        sc.view_settings.exposure = tn['exposure']


def catchlight(lights, loc, strength=1.0):
    """The big soft lamps are mirrored whole in the glassy corneas (a glare over the eye): light-link them away from
    the corneas and give the corneas a small lamp of their own at the window, so each eye shows one small highlight."""
    corneas = [o for o in bpy.data.objects if o.name.startswith('cornea_')]
    if not corneas:
        return
    ex = bpy.data.collections.get('cornea_exclude') or bpy.data.collections.new('cornea_exclude')
    inc = bpy.data.collections.get('cornea_only') or bpy.data.collections.new('cornea_only')
    for c in corneas:
        for col in (ex, inc):
            if c.name not in col.objects:
                col.objects.link(c)
    for o in lights:
        o.light_linking.receiver_collection = ex
        for co in ex.collection_objects:
            co.light_linking.link_state = 'EXCLUDE'
    L = bpy.data.lights.new('catchlight', 'POINT'); L.energy = 60.0 * strength; L.shadow_soft_size = 0.15
    o = bpy.data.objects.new('catchlight', L); bpy.context.scene.collection.objects.link(o); o.location = loc
    o.light_linking.receiver_collection = inc
    for co in inc.collection_objects:
        co.light_linking.link_state = 'INCLUDE'


def eye_shader(mat, img, iris_mm=9.6, mm_per_uv=8.55 / 0.42, pupil=0.64, pupil_aspect=1.12, rim=(0.61, 0.58, 0.26),
               rim_mix=0.45, ring=(0.33, 0.31, 0.22), ring_width=0.04, sclera_k=0.55, body=(0.62, 0.62, 0.36), body_mix=0.0,
               top_shade=0.0, top_z=(-0.1, 0.6), inner=(0.72, 0.55, 0.15), inner_mix=0.0, inner_r=(0.5, 0.7), rim_r=(0.8, 0.98)):
    """A cat's eye on the ball's front UVs (orthographic along the gaze, mm_per_uv mm per UV unit off the centre):
    the iris runs to iris_mm off the axis (out under the lid margin all round, no sclera ring), PAINT's iris texture
    supplies the radial colour and streaks (its iris band resampled onto the visible annulus), a procedural pupil disc
    of radius pupil x iris, pupil_aspect taller than wide, soft-edged, a thin mid-dark limbal ring, a pale
    yellow-green outer rim, and the ball beyond the iris an iris-rim tone (never near-black)."""
    nt = mat.node_tree; N = nt.nodes; L = nt.links
    for n in [n for n in N if n.type not in ('OUTPUT_MATERIAL', 'BSDF_PRINCIPLED')]:
        N.remove(n)
    bs = next(n for n in N if n.type == 'BSDF_PRINCIPLED')

    def node(t, **kw):
        n = N.new(t)
        for k, v in kw.items():
            setattr(n, k, v)
        return n

    def vm(op, a, b=None, scale=None):
        n = node('ShaderNodeVectorMath', operation=op)
        for i, x in ((0, a), (1, b)):
            if x is None:
                continue
            if isinstance(x, tuple):
                n.inputs[i].default_value = x
            else:
                L.new(x, n.inputs[i])
        if scale is not None:
            L.new(scale, n.inputs['Scale']) if not isinstance(scale, float) else setattr(n.inputs['Scale'], 'default_value', scale)
        return n

    def mr(val, f0, f1, t0, t1, smooth=True):
        n = node('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP' if smooth else 'LINEAR', clamp=True)
        L.new(val, n.inputs['Value'])
        for k, v in (('From Min', f0), ('From Max', f1), ('To Min', t0), ('To Max', t1)):
            n.inputs[k].default_value = v
        return n.outputs['Result']

    def mix(fac, a, b, blend='MIX'):
        n = node('ShaderNodeMix', data_type='RGBA', blend_type=blend, clamp_result=True)
        fi = n.inputs[0]
        L.new(fac, fi) if not isinstance(fac, float) else setattr(fi, 'default_value', fac)
        ia = next(i for i in n.inputs if i.name == 'A' and i.type == 'RGBA'); ib = next(i for i in n.inputs if i.name == 'B' and i.type == 'RGBA')
        for s, x in ((ia, a), (ib, b)):
            L.new(x, s) if not isinstance(x, tuple) else setattr(s, 'default_value', (*x, 1.0))
        return next(o for o in n.outputs if o.name == 'Result' and o.type == 'RGBA')
    s = mm_per_uv / iris_mm                     # UV units -> iris radii
    uv = node('ShaderNodeUVMap'); uv.uv_map = mat.get('uv_map', '') if False else ''
    d = vm('SUBTRACT', uv.outputs['UV'], (0.5, 0.5, 0.0))
    rho = vm('LENGTH', vm('SCALE', d.outputs[0], scale=s).outputs[0]).outputs['Value']
    rp = vm('LENGTH', vm('MULTIPLY', d.outputs[0], (s / pupil, s / (pupil * pupil_aspect), 0.0)).outputs[0]).outputs['Value']
    # texture: its iris band (0.225-0.385 UV off the centre) resampled onto rho 0.6-1.0
    rs = mr(rho, 0.55, 1.0, 0.245, 0.38, smooth=False)
    suv = vm('ADD', vm('SCALE', vm('NORMALIZE', d.outputs[0]).outputs[0], scale=rs).outputs[0], (0.5, 0.5, 0.0))
    tx = node('ShaderNodeTexImage', image=img, extension='EXTEND'); L.new(suv.outputs[0], tx.inputs['Vector'])
    c = mix(body_mix, tx.outputs['Color'], tuple(body)) if body_mix else tx.outputs['Color']
    if inner_mix:     # lighter by the pupil
        c = mix(mr(rho, inner_r[0], inner_r[1], inner_mix, 0.0), c, tuple(inner))
    c = mix(mr(rho, rim_r[0], rim_r[1], 0.0, rim_mix), c, tuple(rim))
    c = mix(mr(rho, 1.0, 1.06, 0.0, 1.0), c, tuple(x * sclera_k for x in rim))
    dr = node('ShaderNodeMath', operation='SUBTRACT'); L.new(rho, dr.inputs[0]); dr.inputs[1].default_value = 1.0
    ab = node('ShaderNodeMath', operation='ABSOLUTE'); L.new(dr.outputs[0], ab.inputs[0])
    c = mix(mr(ab.outputs[0], 0.0, ring_width, 1.0, 0.0), c, tuple(ring), blend='MULTIPLY')
    c = mix(mr(rp, 0.9, 1.06, 1.0, 0.0), c, (0.008, 0.008, 0.008))
    if top_shade:     # set into the face: lids and brow shade the upper part of the eye (world normal z, any pose)
        geo = node('ShaderNodeNewGeometry'); sz = node('ShaderNodeSeparateXYZ'); L.new(geo.outputs['Normal'], sz.inputs[0])
        c = mix(mr(sz.outputs['Z'], top_z[0], top_z[1], 0.0, top_shade), c, (0.0, 0.0, 0.0))
    L.new(c, bs.inputs['Base Color'])
    bs.inputs['Specular IOR Level'].default_value = 0.0   # the cornea gives the one reflection; a glossy ball under it
    bs.inputs['Roughness'].default_value = 0.6            # spread the bright room over the pupil as a grey haze
    return mat


def set_body_albedo(path):
    """Swap the body albedo (tile 1001) in every material: EmmaAlbedo group when present, else images named albedo*."""
    if 'EmmaAlbedo' in bpy.data.node_groups:
        from emma3d.asset import albedo
        albedo.set_images(body=path)
        return
    img = bpy.data.images.load(str(path), check_existing=True)
    for m in bpy.data.materials:
        for nd in (m.node_tree.nodes if m.node_tree else []):
            if nd.type == 'TEX_IMAGE' and nd.image and nd.image.name.lower().startswith('albedo') and 'head' not in nd.image.name.lower() and 'neck' not in nd.image.name.lower():
                nd.image = img


def set_precomp(spec):
    """Override the hair colour pre-compensation in every fur material: spec 'p0,p1,p2:g0,g1,g2' (power:gain)."""
    pw, gn = [[float(x) for x in s.split(',')] for s in spec.split(':')]
    n = 0
    for m in bpy.data.materials:
        if not m.node_tree or not any(nd.type == 'BSDF_HAIR_PRINCIPLED' for nd in m.node_tree.nodes):
            continue
        for sep in [nd for nd in m.node_tree.nodes if nd.type == 'SEPARATE_COLOR']:
            for ch, o in enumerate(sep.outputs[:3]):
                for l in o.links:
                    pnode = l.to_node
                    if pnode.type == 'MATH' and pnode.operation == 'POWER':
                        pnode.inputs[1].default_value = pw[ch]
                        for l2 in pnode.outputs[0].links:
                            if l2.to_node.type == 'MATH' and l2.to_node.operation == 'MULTIPLY':
                                l2.to_node.inputs[1].default_value = gn[ch]; n += 1
    print('precomp override', pw, gn, 'channels set', n)


HEAD_MATS = ('emma_fur_face', 'emma_fur_ruff', 'emma_fur_eartuft', 'emma_fur_fuzz')


def fur_materials(which='all'):
    """Fur materials: 'all', 'head' (the head layers) or 'body' (everything else)."""
    out = []
    for m in bpy.data.materials:
        if not m.node_tree or not any(nd.type == 'BSDF_HAIR_PRINCIPLED' for nd in m.node_tree.nodes) or m.name.startswith('emma_whiskers'):
            continue
        head = m.name.split('.')[0] in HEAD_MATS
        if which == 'all' or (which in ('head', 'body') and (which == 'head') == head) or m.name.split('.')[0] in which.split(','):
            out.append(m)
    return out


def set_hair_saturation(s, which='all'):
    """Override the root saturation factor of the fur materials (head.material.saturation at build time)."""
    for m in fur_materials(which):
        for nd in m.node_tree.nodes:
            if nd.type == 'MATH' and nd.operation == 'MULTIPLY_ADD' and nd.outputs[0].links and nd.outputs[0].links[0].to_socket.name == 'Saturation':
                old = nd.inputs[2].default_value
                nd.inputs[2].default_value = s
                nd.inputs[1].default_value = nd.inputs[1].default_value * (s / old if old else 0)


def set_precomp_curve(path, which='all'):
    """Override: the curve pre-compensation (JSON {'curve': [[albedo, c], ...]}) in every fur material of 'which'
    (all / head / body), replacing a curve already there, with its power / gain nodes neutralised."""
    from emma3d.fur.groom import precomp_curve
    pts = json.loads(Path(path).read_text())['curve']
    n = 0
    for m in fur_materials(which):
        N, K = m.node_tree.nodes, m.node_tree.links
        for sep in [nd for nd in N if nd.type == 'SEPARATE_COLOR']:
            if not sep.inputs['Color'].links:
                continue
            src = sep.inputs['Color'].links[0].from_socket
            if src.node.type == 'CURVE_RGB':          # replace the build-time curve rather than stacking a second one
                old = src.node
                src = old.inputs['Color'].links[0].from_socket
                N.remove(old)
            K.new(precomp_curve(N, K, src, pts), sep.inputs['Color'])
            for o in sep.outputs[:3]:
                for l in o.links:
                    if l.to_node.type == 'MATH' and l.to_node.operation == 'POWER':
                        l.to_node.inputs[1].default_value = 1.0
                        for l2 in l.to_node.outputs[0].links:
                            if l2.to_node.type == 'MATH' and l2.to_node.operation == 'MULTIPLY':
                                l2.to_node.inputs[1].default_value = 1.0
            n += 1
    print('precomp curve override', len(pts), 'points in', n, 'materials')


def uniform_light(strength=1.0):
    """Colour calibration light: a white uniform world (a furnace), no lamps, no floor; a diffuse convex surface of
    albedo a renders as a (Standard view), so a furred render can be compared with the flat albedo directly."""
    sc = bpy.context.scene
    w = sc.world or bpy.data.worlds.new('w'); sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (1, 1, 1, 1); bg.inputs['Strength'].default_value = strength
    for o in bpy.data.objects:
        if o.type == 'LIGHT' or o.name in ('floor', 'backdrop'):
            o.hide_render = True
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    sc.view_settings.exposure = 0.0; sc.view_settings.gamma = 1.0


def flat_pass(fur=False):
    """Flat albedo: every EmmaAlbedo surface emits its albedo (real images), everything else black; no fur. fur=True
    (root albedo): the strands stay and emit the albedo at their root, so each pixel shows the albedo of the strand seen
    there, the colour a perfect colour transform would render (whiskers emit black)."""
    ng = bpy.data.node_groups['EmmaAlbedo']
    for o in bpy.data.objects:
        if o.type == 'CURVES' and (not fur or o.name == 'fur_whiskers'):
            o.hide_render = True
    for m in bpy.data.materials:
        if not m.node_tree:
            continue
        N, K = m.node_tree.nodes, m.node_tree.links
        outs = [n for n in N if n.type == 'OUTPUT_MATERIAL']
        if not outs:
            continue
        g = next((n for n in N if n.type == 'GROUP' and n.node_tree is ng), None)
        em = N.new('ShaderNodeEmission'); em.inputs['Strength'].default_value = 1.0
        if g is not None:
            K.new(g.outputs[0], em.inputs['Color'])
        else:
            em.inputs['Color'].default_value = (0, 0, 0, 1)
        for o in outs:
            K.new(em.outputs[0], o.inputs['Surface'])
            for l in list(o.inputs['Displacement'].links) if 'Displacement' in o.inputs else []:
                K.remove(l)
    sc = bpy.context.scene
    sc.world.use_nodes = True
    sc.world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.0
    for o in bpy.data.objects:
        if o.type == 'LIGHT' or o.name in ('floor', 'backdrop'):
            o.hide_render = True
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    sc.cycles.max_bounces = 0


def constant_albedo(rgb):
    """Calibration: EmmaAlbedo reads one constant linear colour everywhere (the skin under the fur in calib passes)."""
    img = bpy.data.images.get('calib_const') or bpy.data.images.new('calib_const', 4, 4, float_buffer=True)
    img.colorspace_settings.name = 'Linear Rec.709'
    img.pixels[:] = [rgb[0], rgb[1], rgb[2], 1.0] * 16
    ng = bpy.data.node_groups.get('EmmaAlbedo')
    for nd in (ng.nodes if ng else []):
        if nd.type == 'TEX_IMAGE':
            nd.image = img


def bare_envelope(body):
    """--no-shrink: show the unsunk envelope (v4b grooms keep it ray-invisible beside the sunk skin emma_skin_sunk)."""
    for k in ('visible_camera', 'visible_diffuse', 'visible_glossy', 'visible_transmission', 'visible_volume_scatter', 'visible_shadow'):
        setattr(body, k, True)
    sk = bpy.data.objects.get('emma_skin_sunk')
    if sk is not None:
        sk.hide_render = True


def label_pass(path):
    """Every surface emits EmmaAlbedo at its (root) UV with the body image swapped for a class map (head / neck tiles
    black); anything without EmmaAlbedo (eyes, whiskers, floor) emits black. Rendered with --transparent 1, Standard view,
    a narrow pixel filter: per pixel the coat class of the strand (or skin) seen there."""
    from emma3d.asset import albedo
    blk = bpy.data.images.new('label_black', 8, 8); blk.pixels[:] = [0.0, 0.0, 0.0, 1.0] * 64
    ng = bpy.data.node_groups['EmmaAlbedo']
    ng.nodes['body'].image = bpy.data.images.load(str(path), check_existing=True)
    ng.nodes['body'].interpolation = 'Closest'
    ng.nodes['head'].image = blk; ng.nodes['neck'].image = blk
    for m in bpy.data.materials:
        if not m.node_tree:
            continue
        N, K = m.node_tree.nodes, m.node_tree.links
        outs = [n for n in N if n.type == 'OUTPUT_MATERIAL']
        if not outs:
            continue
        g = next((n for n in N if n.type == 'GROUP' and n.node_tree is ng), None)
        em = N.new('ShaderNodeEmission'); em.inputs['Strength'].default_value = 1.0
        if g is not None:
            K.new(g.outputs[0], em.inputs['Color'])
        else:
            em.inputs['Color'].default_value = (0, 0, 0, 1)
        for o in outs:
            K.new(em.outputs[0], o.inputs['Surface'])
            if 'Displacement' in o.inputs:
                for l in list(o.inputs['Displacement'].links):
                    K.remove(l)
    sc = bpy.context.scene
    sc.world.use_nodes = True
    sc.world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.0
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    sc.render.filter_size = 0.3
    sc.cycles.use_denoising = False
    sc.cycles.max_bounces = 0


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
    if 'strand_scale' in a:   # preview / memory probe: scale every groom's child density
        for ng in bpy.data.node_groups:
            if ng.name.startswith('groom_'):
                for n in ng.nodes:
                    if n.bl_idname == 'GeometryNodeGroup' and n.node_tree and n.node_tree.name.startswith('Interpolate Hair Curves'):
                        for s in n.inputs:
                            if s.name == 'Density':
                                s.default_value *= float(a['strand_scale'])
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
            if m.name.startswith('fur_shrink'):
                m.show_render = False
        bare_envelope(body)
    sc.render.use_persistent_data = True   # keep the evaluated groom between the many renders
    for n in a.get('hide', '').split(',') if a.get('hide') else []:
        if bpy.data.objects.get(n) is not None:
            bpy.data.objects[n].hide_render = True
    if 'precomp' in a:
        set_precomp(a['precomp'])
    for k, which in (('precomp_curve', 'all'), ('precomp_curve_body', 'body'), ('precomp_curve_head', 'head'),
                     ('precomp_curve_ruff', 'emma_fur_ruff')):
        if k in a:
            set_precomp_curve(str(ROOT / a[k]) if not a[k].startswith('/') else a[k], which)
    for k, which in (('hair_sat', 'all'), ('hair_sat_head', 'head')):
        if k in a:
            set_hair_saturation(float(a[k]), which)
    if 'albedo' in a:
        set_body_albedo(str((ROOT / a['albedo']) if not a['albedo'].startswith('/') else a['albedo']))
    for k in ('albedo_head', 'albedo_neck'):    # swap the head / neck tiles (EmmaAlbedo) without a rebuild
        if k in a and 'EmmaAlbedo' in bpy.data.node_groups:
            from emma3d.asset import albedo as alb
            alb.set_images(**{k.split('_')[1]: str(ROOT / a[k]) if not a[k].startswith('/') else a[k]})
    if 'exposure' in a:
        sc.view_settings.exposure = float(a['exposure'])
    for key, sock in (('hair_ior', 'IOR'), ('hair_rough', 'Roughness')):   # diagnostics: the specular share of the darks
        if key in a:
            for m in bpy.data.materials:
                for n in (m.node_tree.nodes if m.use_nodes else []):
                    if n.bl_idname == 'ShaderNodeBsdfHairPrincipled':
                        n.inputs[sock].default_value = float(a[key])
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
    elif a.get('light') == 'uniform':
        uniform_light(float(a.get('light_strength', 1.0)))
    elif a.get('light') in ('soft', 'neutral'):
        if 'tone' in a:
            NEUTRAL_TONE.update(json.loads(a['tone']))
        soft_indoor(target, size, float(a.get('light_strength', 1.0)), neutral=a.get('light') == 'neutral')
    else:
        studio(target, size, warm=a.get('light') == 'warm')
    for k in ('glossy_bounces', 'transmission_bounces', 'diffuse_bounces'):
        if k in a:
            setattr(sc.cycles, k, int(a[k]))
    if 'labels' in a:      # class-map pass (colour check): after the lights, which it switches off
        for o in bpy.data.objects:
            if o.type == 'LIGHT':
                o.hide_render = True
        label_pass(str((ROOT / a['labels']) if not a['labels'].startswith('/') else a['labels']))
    if a.get('transparent') == '1':
        sc.render.film_transparent = True
        if bpy.data.objects.get('backdrop'):
            bpy.data.objects['backdrop'].hide_render = True
    if 'calib' in what:   # hair colour response: every fur strand one constant colour per pass (precomp refit)
        hbs = [nd for m in bpy.data.materials if m.node_tree for nd in m.node_tree.nodes if nd.type == 'BSDF_HAIR_PRINCIPLED']
        for hb in hbs:
            for l in list(hb.inputs['Color'].links):
                hb.id_data.links.remove(l)
        if 'cams' in a:     # calibrated cameras; levels 'r/g/b' set one level per channel (the response is per channel)
            sc.render.film_transparent = True
            sc.cycles.use_denoising = False
            for lev in a.get('levels', '0.02/0.2/0.6,0.05/0.35/0.8,0.1/0.5/1.0').split(','):
                cv = [float(x) for x in lev.split('/')]
                cv = cv * 3 if len(cv) == 1 else cv
                for hb in hbs:
                    hb.inputs['Color'].default_value = (*cv, 1)
                constant_albedo(cv)
                for c in json.loads(Path(a['cams']).read_text()):
                    if a.get('only') and c['id'] not in a['only'].split(','):
                        continue
                    opencv_camera(cam, c['camera_from_canon'], c['K'], c['W'], c['H'])
                    render(out / f"calib_{lev.replace('/', '_')}__{c['id']}.png")
            return
        views = json.loads(Path(a['viewlist']).read_text())
        for cval in [float(x) for x in a.get('levels', '0.02,0.05,0.1,0.2,0.35,0.5,0.7,1.0').split(',')]:
            for hb in hbs:
                hb.inputs['Color'].default_value = (cval, cval, cval, 1)
            for v in views:
                orbit(cam, v['target'], v['dist'], v['az'], v['el'], lens=v.get('lens', 85))
                sc.render.resolution_x, sc.render.resolution_y = v.get('w', 1000), v.get('h', 1000)
                render(out / f"calib_{cval:.3f}_{v['name']}.png")
    if 'views' in what:   # explicit cameras: [{name, target, dist, az, el, lens, w, h}]
        for v in json.loads(Path(a['viewlist']).read_text()):
            orbit(cam, v['target'], v['dist'], v['az'], v['el'], lens=v.get('lens', 85))
            sc.render.resolution_x, sc.render.resolution_y = v.get('w', 1000), v.get('h', 1000)
            if 'roll' in v:
                cam.rotation_euler.rotate_axis('Z', math.radians(v['roll']))
            render(out / f"{a.get('prefix', 'v')}_{v['name']}.png")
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
    if 'flat' in what or 'rootflat' in what:   # flat albedo / root albedo of the visible strands (emission): references
        root = 'rootflat' in what
        flat_pass(fur=root)
        if not root:
            bare_envelope(body)
        sc.render.film_transparent = True
        for c in json.loads(Path(a['cams']).read_text()):
            if a.get('only') and c['id'] not in a['only'].split(','):
                continue
            opencv_camera(cam, c['camera_from_canon'], c['K'], c['W'], c['H'])
            render(out / f"{'rootflat' if root else 'flat'}_{c['id']}.png")
        return
    if 'keyframes' in what:   # transparent, no backdrop: composited over the real crop afterwards
        sc.render.film_transparent = True
        if bpy.data.objects.get('backdrop'):
            bpy.data.objects['backdrop'].hide_render = True
        for c in json.loads(Path(a['cams']).read_text()):
            if a.get('only') and c['id'] not in a['only'].split(','):
                continue
            opencv_camera(cam, c['camera_from_canon'], c['K'], c['W'], c['H'])
            render(out / f"{a.get('prefix', 'key')}_{c['id']}.png")


if __name__ == '__main__':
    main()
