"""Groom Emma's coat as strand fur on the rest mesh (run inside Blender: env/blender emma3d/fur/groom.py -- ...).

  env/blender emma3d/fur/groom.py -- [--params emma3d/fur/groom.json] [--out data/out/fur/groom/emma_fur.blend]

Works on any mesh with the rest mesh's UV layout (emma_rest): the regions come from a UV-space map
(groom_maps.py bakes it from emma3d.fur.body; repaint it to move borders), lengths / lift / density / shrink per region
from the JSON; eyes and nose leather are placed from the painted texture (features_uv). What it builds:
  * vertex groups fur_<region> and float attributes fur_length, fur_density, fur_shrink on the mesh (painted maps)
  * per layer ('coat' body fur, 'guard' sparse guard hairs, 'face' short dense facial and ear fur) a hair-curves object
    of GUIDE strands, attached
    to the mesh (surface + surface_uv_coordinate), combed along the flow field of emma3d.fur.grow (nose -> tail on the
    body, down the flanks and belly, forward-down ruff, back-down britches, outward-back tail plume, down the legs)
  * on each guides object one geometry-nodes modifier: Blender's own hair assets (Interpolate Hair Curves to render
    density, Clump, Frizz, Set Hair Curve Profile) followed by Deform Curves on Surface, so the strands follow the mesh
    when an armature (or the shrink Displace) deforms it
  * a Displace modifier on the mesh: the skin sinks by fur_shrink under long fur (groomer's trick, sized by the
    silhouette check)
  * a Principled Hair material (direct colouring) whose colour is the albedo texture looked up at each strand's root UV
    (repainting the texture recolours the fur), lightened / desaturated a little toward the tips
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
HAIR_ASSETS = Path(bpy.utils.system_resource('DATAFILES')) / 'assets/nodes/procedural_hair_node_assets.blend'
NOSE = np.array([0., -1., 0.])   # canonical frame: nose toward -Y, Z up
UP = np.array([0., 0., 1.])


def args():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'params': str(ROOT / 'emma3d/fur/groom.json'), 'out': str(ROOT / 'data/out/fur/groom/emma_fur.blend')}
    for k in range(0, len(a) - 1, 2):
        out[a[k].lstrip('-')] = a[k + 1]
    return out


def rp(p):
    return str(p if Path(p).is_absolute() else ROOT / p)


# ----------------------------------------------------------------------------------------------------------- surface
def mesh_arrays(ob, uv_map):
    me = ob.data
    me.calc_loop_triangles()
    n = len(me.vertices)
    V = np.empty(n * 3); me.vertices.foreach_get('co', V); V = V.reshape(-1, 3)
    N = np.empty(n * 3); me.vertices.foreach_get('normal', N); N = N.reshape(-1, 3)
    T = np.empty(len(me.loop_triangles) * 3, np.int64); me.loop_triangles.foreach_get('vertices', T); T = T.reshape(-1, 3)
    L = np.empty(len(me.loop_triangles) * 3, np.int64); me.loop_triangles.foreach_get('loops', L); L = L.reshape(-1, 3)
    uv = np.empty(len(me.loops) * 2); me.uv_layers[uv_map].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(me.loops), np.int64); me.loops.foreach_get('vertex_index', lv)
    vuv = np.zeros((n, 2)); vuv[lv] = uv
    return V, N, T, uv[L], vuv


def read_map(path):
    img = bpy.data.images.load(path, check_existing=True)
    w, h = img.size
    px = np.empty(w * h * img.channels, np.float32); img.pixels.foreach_get(px)
    return px.reshape(h, w, img.channels)[..., 0], img   # rows bottom-up, like UV v


def lookup(m, uv):
    h, w = m.shape
    x = np.clip((uv[:, 0] * w).astype(int), 0, w - 1); y = np.clip((uv[:, 1] * h).astype(int), 0, h - 1)
    return m[y, x]


def region_of(m, uv, names):
    v = np.rint(lookup(m, uv) * 255 / 20).astype(int)
    return np.where(v < len(names), v, 0)


def sample_surface(V, N, T, TUV, weight, n, rng):
    """Area x weight sampling of n points: position, normal, uv, triangle index."""
    a = 0.5 * np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
    p = a * weight; p /= p.sum()
    t = rng.choice(len(T), n, p=p)
    r1, r2 = rng.random(n), rng.random(n)
    s = np.sqrt(r1)
    b = np.stack([1 - s, s * (1 - r2), s * r2], 1)
    P = np.einsum('nk,nkd->nd', b, V[T[t]])
    Nn = np.einsum('nk,nkd->nd', b, N[T[t]]); Nn /= np.linalg.norm(Nn, axis=1, keepdims=True)
    UV = np.einsum('nk,nkd->nd', b, TUV[t])
    return P, Nn, UV, t, a.sum()


def tail_axis(P_all, reg_all, tail_id):
    """Per tail vertex: local principal axis pointing away from the tail root (canonical frame)."""
    from scipy.spatial import cKDTree
    ti = np.nonzero(reg_all == tail_id)[0]
    if len(ti) < 20:
        return None, None
    Q = P_all[ti]
    body = P_all[reg_all == 0].mean(0)
    root = Q[np.argmin(np.linalg.norm(Q - body, axis=1))]
    tree = cKDTree(Q)
    _, nb = tree.query(Q, k=min(40, len(Q)))
    X = Q[nb] - Q[nb].mean(1, keepdims=True)
    ax = np.linalg.eigh(np.einsum('nki,nkj->nij', X, X))[1][..., -1]
    ax *= np.sign(((Q - root) * ax).sum(1, keepdims=True) + 1e-9)
    return cKDTree(Q), ax


# ----------------------------------------------------------------------------------------------------------- combing
def flow(P, Nn, reg, names, tail, nose):
    """Unit flow direction per root (tangent to the surface)."""
    R = {k: i for i, k in enumerate(names)}
    g = -NOSE[None] - 0.6 * np.abs(Nn[:, :1]) * UP[None]               # body: to the tail and down the flanks
    sel = lambda k: (reg == R[k])[:, None]
    g = np.where(sel('head'), -NOSE[None] - 0.3 * UP[None], g)
    away = (P - nose[None]) / np.maximum(np.linalg.norm(P - nose[None], axis=1, keepdims=True), 1e-9)
    g = np.where(sel('face'), away, g)                                  # face: radiates from the nose over muzzle and brow
    if 'ear' in R:
        g = np.where(sel('ear'), UP[None] + 0 * g, g)                   # ears: toward the tip
    g = np.where(sel('chest'), 0.35 * NOSE[None] - UP[None], g)
    g = np.where(sel('belly'), -0.3 * NOSE[None] - UP[None], g)
    g = np.where(sel('britches'), -NOSE[None] - 0.8 * UP[None], g)
    g = np.where(sel('leg') | sel('paw'), -UP[None] + 0 * g, g)
    if tail[0] is not None:
        _, j = tail[0].query(P)
        g = np.where(sel('tail'), tail[1][j], g)
    g = g - (g * Nn).sum(1, keepdims=True) * Nn
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)


def comb(P, Nn, g, length, lift, bend, npts, rng):
    """Guide polylines (n, npts, 3): start along normal*lift + flow, bend into the flow and a little gravity."""
    d = Nn * lift[:, None] + g + 0.12 * rng.standard_normal(P.shape)
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    seg = (length / (npts - 1))[:, None]
    out = np.empty((len(P), npts, 3)); out[:, 0] = P
    for k in range(1, npts):
        out[:, k] = out[:, k - 1] + d * seg
        d = d + bend[:, None] * (g - 0.25 * UP[None])
        lo = (d * Nn).sum(1) < 0.05                                     # never comb into the skin
        d[lo] += Nn[lo] * (0.05 - (d[lo] * Nn[lo]).sum(1))[:, None]
        d /= np.linalg.norm(d, axis=1, keepdims=True)
    return out


# ----------------------------------------------------------------------------------------------------------- blender
def hair_object(name, curves, uv, mesh_ob, uv_map):
    cv = bpy.data.hair_curves.new(name)
    n, k, _ = curves.shape
    cv.add_curves([k] * n)
    cv.attributes['position'].data.foreach_set('vector', curves.astype(np.float32).ravel())
    a = cv.attributes.get('surface_uv_coordinate') or cv.attributes.new('surface_uv_coordinate', 'FLOAT2', 'CURVE')
    a.data.foreach_set('vector', uv.astype(np.float32).ravel())
    cv.surface = mesh_ob
    cv.surface_uv_map = uv_map
    ob = bpy.data.objects.new(name, cv)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def load_hair_assets():
    need = ['Interpolate Hair Curves', 'Clump Hair Curves', 'Frizz Hair Curves', 'Set Hair Curve Profile']
    missing = [n for n in need if n not in bpy.data.node_groups]
    if missing:
        with bpy.data.libraries.load(str(HAIR_ASSETS), link=False) as (src, dst):
            dst.node_groups = missing


def set_in(node, name, value):
    for s in node.inputs:
        if s.name == name:
            s.default_value = value
            return
    raise KeyError(f'{node.name}: no input {name}')


def groom_tree(name, L, density, seed, density_attr):
    """Interpolate -> trim (length variation) -> clump -> frizz -> profile -> deform on surface."""
    ng = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    N = ng.nodes; K = ng.links
    gi, go = N.new('NodeGroupInput'), N.new('NodeGroupOutput')
    grp = lambda g: (lambda n: (setattr(n, 'node_tree', bpy.data.node_groups[g]), n)[1])(N.new('GeometryNodeGroup'))
    interp = grp('Interpolate Hair Curves')
    set_in(interp, 'Resting Surface', True); set_in(interp, 'Follow Surface Normal', True)
    set_in(interp, 'Part by Mesh Islands', False); set_in(interp, 'Interpolation Guides', 4)
    set_in(interp, 'Density', float(density)); set_in(interp, 'Seed', seed)
    att = N.new('GeometryNodeInputNamedAttribute'); att.data_type = 'FLOAT'; att.inputs['Name'].default_value = density_attr
    K.new(att.outputs['Attribute'], [s for s in interp.inputs if s.name == 'Density Mask'][0])
    K.new(gi.outputs[0], interp.inputs[0])
    # length variation: trim each child to a random fraction of its length
    rnd = N.new('FunctionNodeRandomValue'); rnd.data_type = 'FLOAT'
    rnd.inputs['Min'].default_value = L['trim_min']; rnd.inputs['Max'].default_value = 1.0
    rnd.inputs['Seed'].default_value = seed + 7
    trim = N.new('GeometryNodeTrimCurve'); trim.mode = 'FACTOR'
    K.new(interp.outputs[0], trim.inputs['Curve'])
    K.new(rnd.outputs['Value'], trim.inputs['End'])
    clump = grp('Clump Hair Curves')
    set_in(clump, 'Factor', L['clump']); set_in(clump, 'Shape', L['clump_shape'])
    set_in(clump, 'Existing Guide Map', False); set_in(clump, 'Guide Distance', L['clump_distance'])
    set_in(clump, 'Preserve Length', True); set_in(clump, 'Seed', seed + 3)
    K.new(trim.outputs[0], clump.inputs[0])
    frizz = grp('Frizz Hair Curves')
    set_in(frizz, 'Distance', L['frizz']); set_in(frizz, 'Shape', 0.6); set_in(frizz, 'Seed', seed + 5)
    set_in(frizz, 'Preserve Length', True)
    K.new(clump.outputs[0], frizz.inputs[0])
    prof = grp('Set Hair Curve Profile')
    set_in(prof, 'Radius', L['radius_root']); set_in(prof, 'Shape', -0.3)
    set_in(prof, 'Factor Min', L['radius_tip'] / L['radius_root']); set_in(prof, 'Factor Max', 1.0)
    K.new(frizz.outputs[0], prof.inputs[0])
    deform = N.new('GeometryNodeDeformCurvesOnSurface')
    K.new(prof.outputs[0], deform.inputs[0])
    K.new(deform.outputs[0], go.inputs[0])
    return ng


def albedo_socket(N, K, uv_socket, albedo):
    """Base colour at a UV: the shared node group EmmaAlbedo (UV -> colour, whole cat, from the MESH builder) when the
    file has it, so skin and fur read the same texture(s); otherwise the albedo image."""
    grp = bpy.data.node_groups.get('EmmaAlbedo')
    if grp is not None:
        n = N.new('ShaderNodeGroup'); n.node_tree = grp
        K.new(uv_socket, n.inputs[0])
        return n.outputs[0]
    tex = N.new('ShaderNodeTexImage'); tex.image = bpy.data.images.load(albedo, check_existing=True)
    tex.interpolation = 'Linear'; tex.extension = 'EXTEND'
    K.new(uv_socket, tex.inputs['Vector'])
    return tex.outputs['Color']


def whisker_material(W):
    mat = bpy.data.materials.new('emma_whiskers')
    mat.use_nodes = True
    N = mat.node_tree.nodes; N.clear()
    out = N.new('ShaderNodeOutputMaterial'); hb = N.new('ShaderNodeBsdfHairPrincipled')
    hb.parametrization = 'COLOR'
    hb.inputs['Color'].default_value = (*W.get('color', [0.9, 0.9, 0.88]), 1.0)
    hb.inputs['Roughness'].default_value = 0.25; hb.inputs['Radial Roughness'].default_value = 0.3
    mat.node_tree.links.new(hb.outputs[0], out.inputs['Surface'])
    return mat


def deform_tree(name):
    ng = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    gi, go, d = ng.nodes.new('NodeGroupInput'), ng.nodes.new('NodeGroupOutput'), ng.nodes.new('GeometryNodeDeformCurvesOnSurface')
    ng.links.new(gi.outputs[0], d.inputs[0]); ng.links.new(d.outputs[0], go.inputs[0])
    return ng


def hair_material(albedo, M, uv_attr='surface_uv_coordinate', tint=None, name='emma_fur_strands'):
    """tint = [r, g, b, amount]: mix the root colour toward a fixed colour (pale inner-ear tufts)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree; N = nt.nodes; K = nt.links
    N.clear()
    out = N.new('ShaderNodeOutputMaterial')
    hb = N.new('ShaderNodeBsdfHairPrincipled')
    hb.model = M.get('model', 'CHIANG')
    hb.parametrization = 'COLOR'
    for k, v in (('Roughness', M['roughness']), ('Radial Roughness', M['radial_roughness']), ('Coat', M['coat']), ('IOR', M['ior']),
                 ('Reflection', M.get('reflection')), ('Transmission', M.get('transmission')),
                 ('Secondary Reflection', M.get('secondary_reflection'))):
        if v is not None and k in hb.inputs:
            hb.inputs[k].default_value = v
    att = N.new('ShaderNodeAttribute'); att.attribute_name = uv_attr; att.attribute_type = 'GEOMETRY'
    col_out = albedo_socket(N, K, att.outputs['Vector'], albedo)
    info = N.new('ShaderNodeHairInfo')
    # pre-compensation for the hair's multiple scattering (fitted by color_stages.fit so that the groom reproduces
    # the bare albedo under neutral light): per channel  c = clamp(gain * albedo^power), in linear light
    pc = M.get('precomp', {'power': [1.0] * 3, 'gain': [1.0, 1.0, 1.0]})
    pw = pc['power'] if isinstance(pc['power'], list) else [pc['power']] * 3
    sep = N.new('ShaderNodeSeparateColor'); comb = N.new('ShaderNodeCombineColor')
    if tint:
        mx = N.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.inputs['Factor'].default_value = tint[3]
        mx.inputs['B'].default_value = (*tint[:3], 1.0)
        K.new(col_out, mx.inputs['A']); col_out = mx.outputs['Result']
    K.new(col_out, sep.inputs['Color'])
    for ch, (p_, g_) in enumerate(zip(pw, pc['gain'])):
        pow_ = N.new('ShaderNodeMath'); pow_.operation = 'POWER'; pow_.inputs[1].default_value = p_
        K.new(sep.outputs[ch], pow_.inputs[0])
        m_ = N.new('ShaderNodeMath'); m_.operation = 'MULTIPLY'; m_.use_clamp = True; m_.inputs[1].default_value = g_
        K.new(pow_.outputs[0], m_.inputs[0])
        K.new(m_.outputs[0], comb.inputs[ch])
    mul = comb
    # root -> tip: optional lightening / desaturation; per strand a little brightness noise
    hsv = N.new('ShaderNodeHueSaturation')
    K.new(mul.outputs['Color'], hsv.inputs['Color'])
    sat = N.new('ShaderNodeMath'); sat.operation = 'MULTIPLY_ADD'
    K.new(info.outputs['Intercept'], sat.inputs[0]); sat.inputs[1].default_value = -M['tip_desaturate']; sat.inputs[2].default_value = 1.0
    K.new(sat.outputs[0], hsv.inputs['Saturation'])
    val = N.new('ShaderNodeMath'); val.operation = 'MULTIPLY_ADD'
    K.new(info.outputs['Intercept'], val.inputs[0]); val.inputs[1].default_value = M['tip_lighten']; val.inputs[2].default_value = M['color_gain']
    rnd = N.new('ShaderNodeMath'); rnd.operation = 'MULTIPLY_ADD'
    K.new(info.outputs['Random'], rnd.inputs[0]); rnd.inputs[1].default_value = 2 * M['strand_random']; rnd.inputs[2].default_value = -M['strand_random']
    v2 = N.new('ShaderNodeMath'); v2.operation = 'ADD'
    K.new(val.outputs[0], v2.inputs[0]); K.new(rnd.outputs[0], v2.inputs[1])
    K.new(v2.outputs[0], hsv.inputs['Value'])
    clampc = N.new('ShaderNodeMix'); clampc.data_type = 'RGBA'; clampc.clamp_result = True
    clampc.inputs['Factor'].default_value = 0.0
    K.new(hsv.outputs['Color'], clampc.inputs['A'])
    K.new(clampc.outputs['Result'], hb.inputs['Color'])
    K.new(hb.outputs[0], out.inputs['Surface'])
    return mat


def skin_matte(ob, M, albedo):
    """The skin under the fur: the same albedo as the strands, rough, with a soft sheen so sparse areas read as
    fur-coloured velvet rather than plastic."""
    if bpy.data.node_groups.get('EmmaAlbedo') is not None:
        # the mesh file's own skin material reads EmmaAlbedo (all UV tiles): keep its colour wiring, make the
        # response soft and fur-like (matte, sheen in the skin's own colour, no plastic highlight)
        for m in ob.data.materials:
            if not (m and m.node_tree):
                continue
            b = next((n for n in m.node_tree.nodes if n.bl_idname == 'ShaderNodeBsdfPrincipled'), None)
            grp = next((n for n in m.node_tree.nodes if n.bl_idname == 'ShaderNodeGroup' and n.node_tree
                        and n.node_tree.name == 'EmmaAlbedo'), None)
            if b is None:
                continue
            b.inputs['Roughness'].default_value = M.get('skin_roughness', 0.9)
            b.inputs['Specular IOR Level'].default_value = M.get('skin_specular', 0.1)
            b.inputs['Sheen Weight'].default_value = M.get('skin_sheen', 0.35)
            b.inputs['Sheen Roughness'].default_value = 0.6
            if grp is not None:
                m.node_tree.links.new(grp.outputs[0], b.inputs['Sheen Tint'])
        return
    img = bpy.data.images.load(albedo, check_existing=True)
    for m in ob.data.materials:
        if not (m and m.node_tree):
            continue
        for n in m.node_tree.nodes:
            if n.bl_idname == 'ShaderNodeTexImage':
                n.image = img
        b = m.node_tree.nodes.get('Principled BSDF')
        tex = next((n for n in m.node_tree.nodes if n.bl_idname == 'ShaderNodeTexImage'), None)
        if b and tex and M.get('skin_gain', 1.0) != 1.0:
            # the skin shows through where fur is thin: keep it no brighter than the fur over it (no glowing patches)
            mix = m.node_tree.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'
            mix.inputs['Factor'].default_value = 1.0; mix.inputs['B'].default_value = (M['skin_gain'],) * 3 + (1.0,)
            m.node_tree.links.new(tex.outputs['Color'], mix.inputs['A'])
            m.node_tree.links.new(mix.outputs['Result'], b.inputs['Base Color'])
        if b:
            b.inputs['Roughness'].default_value = M.get('skin_roughness', 0.9)
            b.inputs['Specular IOR Level'].default_value = M.get('skin_specular', 0.15)
            b.inputs['Sheen Weight'].default_value = M.get('skin_sheen', 0.6)
            b.inputs['Sheen Roughness'].default_value = 0.5
            tex = next((n for n in m.node_tree.nodes if n.bl_idname == 'ShaderNodeTexImage'), None)
            if tex:   # sheen in the fur's own colour, not white
                m.node_tree.links.new(tex.outputs['Color'], b.inputs['Sheen Tint'])


def surface_point(uv, T, TUV, V):
    """3D point on the mesh at a UV coordinate (first triangle containing it)."""
    a, b, c = TUV[:, 0], TUV[:, 1], TUV[:, 2]
    v0, v1, v2 = b - a, c - a, uv[None] - a
    d00 = (v0 * v0).sum(1); d01 = (v0 * v1).sum(1); d11 = (v1 * v1).sum(1)
    d20 = (v2 * v0).sum(1); d21 = (v2 * v1).sum(1)
    den = d00 * d11 - d01 ** 2
    den = np.where(np.abs(den) < 1e-20, 1e-20, den)
    w1 = (d11 * d20 - d01 * d21) / den; w2 = (d00 * d21 - d01 * d20) / den; w0 = 1 - w1 - w2
    k = np.nonzero((w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6))[0]
    if len(k) == 0:
        raise ValueError(f'uv {uv} is on no triangle')
    k = k[0]
    return w0[k] * V[T[k, 0]] + w1[k] * V[T[k, 1]] + w2[k] * V[T[k, 2]]


def features_from_uv(F, V, T, TUV, vreg, names):
    """Eyes from the painted texture's UV positions (groom.json features_uv); the nose on the midline of the face
    region, nose_from_eyes x the eye distance from the eyes' midpoint, the lowest such point (head is bowed) unless
    given as a UV too. Returns (eyes (2,3), nose (3,))."""
    eyes = np.array([surface_point(np.array(F[k]), T, TUV, V) for k in ('eye_l', 'eye_r')])
    if 'nose' in F:
        return eyes, surface_point(np.array(F['nose']), T, TUV, V)
    m = eyes.mean(0); e = np.linalg.norm(eyes[0] - eyes[1])
    f = np.nonzero(np.isin(vreg, [names.index('face'), names.index('head')]))[0]
    dA, dB = np.linalg.norm(V[f] - eyes[0], axis=1), np.linalg.norm(V[f] - eyes[1], axis=1)
    dm = np.linalg.norm(V[f] - m, axis=1)
    r = F.get('nose_from_eyes', 0.9) * e
    cand = f[(np.abs(dA - dB) < 0.15 * e) & (np.abs(dm - r) < 0.2 * e)]
    return eyes, V[cand[np.argmin(V[cand, 2])]]


def thickness(ob, V, N):
    """Distance from each vertex along -normal to the opposite wall (metres)."""
    from mathutils.bvhtree import BVHTree
    from mathutils import Vector
    tree = BVHTree.FromObject(ob, bpy.context.evaluated_depsgraph_get())
    out = np.full(len(V), 1.0)
    for i, (v, n) in enumerate(zip(V, N)):
        hit = tree.ray_cast(Vector(v - n * 1e-4), Vector(-n))
        if hit[0] is not None:
            out[i] = hit[3]
    return out


def smooth_vertex(ob, f, iters):
    """Average a per-vertex field over mesh edges (Jacobi), so region steps become ramps."""
    me = ob.data
    E = np.empty(len(me.edges) * 2, np.int64); me.edges.foreach_get('vertices', E); E = E.reshape(-1, 2)
    deg = np.bincount(E.ravel(), minlength=len(f)).astype(float)
    for _ in range(iters):
        s = np.bincount(E[:, 0], f[E[:, 1]], len(f)) + np.bincount(E[:, 1], f[E[:, 0]], len(f))
        f = 0.5 * f + 0.5 * s / np.maximum(deg, 1)
    return f


def vertex_part(ob):
    me = ob.data
    if 'part' not in me.attributes:
        return np.zeros(len(me.vertices), int)
    pp = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', pp)
    out = np.zeros(len(me.vertices), int)
    for p in me.polygons:
        if pp[p.index] == 1:
            out[list(p.vertices)] = 1
    return out


def sample_bary(V, T, w, n, rng):
    a = 0.5 * np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
    p = a * w; p /= p.sum()
    t = rng.choice(len(T), n, p=p)
    s = np.sqrt(rng.random(n)); r2 = rng.random(n)
    return t, np.stack([1 - s, s * (1 - r2), s * r2], 1), (a * (w > 0)).sum()


def build_head(P, ob, V, Nv, T, TUV, vuv, head, mat, rng):
    """Head layers (dense short face fur, cheek ruff / throat / ear tufts) and whiskers, all from the landmarks."""
    hd, lm, eye_r, cp, cn, fr_, is_head = head
    H = P['head']; ZZ = H['zones']
    zone = hd.zones(V, Nv, is_head, lm, eye_r, fr_, tuple(H.get('eye_bare', (hd.EYE_BARE, 0.0))))
    g = hd.flow(V, Nv, zone, lm, fr_)
    zv = lambda key: np.array([ZZ.get(z, {}).get(key, 0.0) for z in hd.ZONES], float)
    on = zone >= 0
    zi = np.where(on, zone, 0)
    length = np.where(on, zv('length')[zi], 0.0); lift = np.where(on, zv('lift')[zi], 0.0)
    bend = np.where(on, zv('bend')[zi], 0.3); dens = np.where(on, zv('density')[zi], 0.0)
    # ruff and throat grow longer toward the neck, where they meet the body's chest ruff
    toward = np.clip(1 + ((V - cp) @ cn) / (H.get('ruff_ramp', 0.9) * fr_[4]), H.get('ruff_min', 0.5), 1.0)
    grow = np.isin(zone, [hd.Z['ruff'], hd.Z['throat']])
    length = np.where(grow, length * toward, length)
    length = length * hd.length_scale(V, zone, lm, eye_r, fr_, ZZ)
    bare = np.isin(zone, [hd.Z['eye'], hd.Z['nose']])
    keep = on & ~bare
    for _ in range(H.get('smooth_iters', 6)):          # soften zone borders (length, lift, flow) inside the head
        length = np.where(keep, smooth_vertex(ob, length, 1), length)
        lift = np.where(keep, smooth_vertex(ob, lift, 1), lift)
        g = np.where(keep[:, None], np.stack([smooth_vertex(ob, g[:, c], 1) for c in range(3)], 1), g)
    g -= (g * Nv).sum(1, keepdims=True) * Nv
    g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    # the photograph carries the face: strands fade out over the photo region with a gradient (photo_smooth)
    nF = Nv @ fr_[2]
    pz = np.isin(zone, [hd.Z[z] for z in H.get('photo_zones', [])])
    pz |= (zone == hd.Z['chin']) & (nF > 0.3)                                   # chin front and lips
    qx = hd.local(V, fr_)[:, 0]
    pz |= (zone == hd.Z['crown']) & (nF > 0.45) & (np.abs(qx) < 0.45)          # forehead between the brow marks
    photo = pz.astype(float)
    if H.get('photo_smooth', 0):
        photo = np.where(on, smooth_vertex(ob, photo, H['photo_smooth']), 0.0)
        photo = np.clip((photo - 0.15) / 0.7, 0, 1) if H.get('photo_core', True) else photo
        photo = np.maximum(photo, pz.astype(float) * H.get('photo_floor', 0.0))
    length = length * (1 - H.get('photo_length_cut', 0.8) * photo)
    pa = ob.data.attributes.get('fur_photo') or ob.data.attributes.new('fur_photo', 'FLOAT', 'POINT')
    pa.data.foreach_set('value', photo.astype(np.float32))
    # no beard: throat fur short near the chin, growing toward the neck
    if 'throat_chin_ramp' in H:
        d0, d1, m0 = H['throat_chin_ramp']
        dc = np.linalg.norm(V - lm['chin'], axis=1) / fr_[4]
        tr = np.clip(m0 + (1 - m0) * (dc - d0) / (d1 - d0), m0, 1)
        length = np.where(zone == hd.Z['throat'], length * tr, length)
        lift = np.where(zone == hd.Z['throat'], lift * tr, lift)
    a = ob.data.attributes.get('fur_head_zone') or ob.data.attributes.new('fur_head_zone', 'INT', 'POINT')
    a.data.foreach_set('value', zone.astype(np.int32))
    print('head zones', {k: int((zone == i).sum()) for i, k in enumerate(hd.ZONES)})
    for lname, L in H['layers'].items():
        if not L.get('strands'):
            continue
        inl = np.isin(zone, [hd.Z[z] for z in L['zones']]) & keep
        m = dens * inl * (photo if L.get('mask') == 'photo' else (1 - photo) ** 2)
        wt = m[T].min(1) * (m[T].max(1) > 0)             # all three corners in the layer (nothing straddles a bare spot)
        t, b, area = sample_bary(V, T, wt, L['guides'], rng)
        bi = lambda f: np.einsum('nk,nk...->n...', b, f[T[t]])
        Pg = bi(V); Ng = bi(Nv); Ng /= np.linalg.norm(Ng, axis=1, keepdims=True)
        gg = bi(g); gg -= (gg * Ng).sum(1, keepdims=True) * Ng; gg /= np.maximum(np.linalg.norm(gg, axis=1, keepdims=True), 1e-9)
        Lg = bi(length) * rng.uniform(0.85, 1.15, len(t))
        curves = comb(Pg, Ng, gg, Lg, bi(lift), bi(bend), L.get('points', 5), rng)
        hob = hair_object(f'fur_{lname}', curves, np.einsum('nk,nkd->nd', b, TUV[t]), ob, P['uv_map'])
        if L.get('tint') or L.get('precomp'):   # own material: pale tufts, or a milder colour pre-compensation
            M_ = dict(P['material'], **({'precomp': L['precomp']} if L.get('precomp') else {}))
            hob.data.materials.append(hair_material(rp(P['albedo']), M_, tint=L.get('tint'), name=f'emma_fur_{lname}'))
        else:
            hob.data.materials.append(mat)
        attr = f'fur_mask_{lname}'
        aa = ob.data.attributes.get(attr) or ob.data.attributes.new(attr, 'FLOAT', 'POINT')
        aa.data.foreach_set('value', (m / max(m.max(), 1e-9)).astype(np.float32))
        tri = 0.5 * np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
        eff = (tri * wt / max(m.max(), 1e-9)).sum()
        mod = hob.modifiers.new('groom', 'NODES')
        mod.node_group = groom_tree(f'groom_{lname}', L, L['strands'] / max(eff, 1e-9), P['seed'], attr)
        print(f'head layer {lname}: {len(curves)} guides, target {L["strands"]} strands on {eff * 1e4:.0f} cm2')
    W = H.get('whiskers')
    if W:
        wc, roots = hd.whiskers(V, Nv, is_head, lm, fr_, W, rng)
        wob = hair_object('fur_whiskers', wc, vuv[roots], ob, P['uv_map'])
        n_, k_ = wc.shape[:2]
        rad = np.linspace(W['radius_root'], W['radius_tip'], k_)[None].repeat(n_, 0)
        ra = wob.data.attributes.get('radius') or wob.data.attributes.new('radius', 'FLOAT', 'POINT')
        ra.data.foreach_set('value', rad.astype(np.float32).ravel())
        wob.data.materials.append(whisker_material(W))
        wob.modifiers.new('groom', 'NODES').node_group = deform_tree('groom_whiskers')
        print(f'whiskers: {n_}')


def build(P):
    rng = np.random.default_rng(P['seed'])
    bpy.ops.wm.open_mainfile(filepath=rp(P['mesh']))
    ob = bpy.data.objects[P['mesh_object']]
    names = list(P['regions'])
    assert names[0] == 'back' and 'tail' in names
    rmap, _ = read_map(rp(P['region_map']))
    V, Nv, T, TUV, vuv = mesh_arrays(ob, P['uv_map'])
    vreg = region_of(rmap, vuv, names)
    R = P['regions']
    per = lambda key: np.array([R[k][key] for k in names], float)
    # painted maps on the mesh: vertex groups per region + float attributes
    for i, k in enumerate(names):
        vg = ob.vertex_groups.get(f'fur_{k}') or ob.vertex_groups.new(name=f'fur_{k}')
        idx = np.nonzero(vreg == i)[0].tolist()
        if idx:
            vg.add(idx, 1.0, 'REPLACE')
    for key in ('length', 'density', 'shrink'):
        a = ob.data.attributes.get(f'fur_{key}') or ob.data.attributes.new(f'fur_{key}', 'FLOAT', 'POINT')
        a.data.foreach_set('value', per(key)[vreg].astype(np.float32))
    # leg fur shortens toward the paw (canonical z: paws at 0)
    tail = tail_axis(V, vreg, names.index('tail'))
    from scipy.spatial import cKDTree
    head = None
    if 'head' in P:   # grafted head: everything on it from the landmarks (emma3d.fur.head), not from the UV map
        from emma3d.fur import head as hd
        lm, eye_r, cp, cn = hd.load_landmarks(rp(P['head']['landmarks']))
        for side, k in (('L', 'eye_left'), ('R', 'eye_right')):
            eo = bpy.data.objects.get(f'eye_{side}')
            if eo is not None:      # the eye spheres themselves, wherever the graft put them
                lm[k] = np.mean([np.array(eo.matrix_world @ __import__('mathutils').Vector(c)) for c in eo.bound_box], 0)
        fr_ = hd.frame(lm)
        is_head = vertex_part(ob) == 1
        is_head &= (V - cp) @ cn < 0
        vreg[is_head] = names.index('face')       # the body layers leave the head to the head layers
        sleeve = (vertex_part(ob) == 1) & ~is_head   # neck sleeve behind the cut plane: body fur (ruff below, back above)
        vreg[sleeve & (Nv[:, 2] > 0.25)] = names.index('back')
        vreg[sleeve & (Nv[:, 2] <= 0.25)] = names.index('chest')
        eyes, nose = np.array([lm['eye_left'], lm['eye_right']]), lm['nose_tip']
        rad = np.array([1.3 * eye_r, 1.3 * eye_r, 0.2 * fr_[4]])
        head = (hd, lm, eye_r, cp, cn, fr_, is_head)
        print('head: landmarks', P['head']['landmarks'], 'eye distance', round(fr_[4], 4), 'head verts', int(is_head.sum()))
    else:
        eyes, nose = features_from_uv(P['features_uv'], V, T, TUV, vreg, names)
        rad = np.array([P['bare_eye'], P['bare_eye'], P['bare_nose']])
    feats = np.concatenate([eyes, nose[None]])
    print('eyes', np.round(eyes, 4).tolist(), 'nose', np.round(nose, 4).tolist())
    fk = cKDTree(feats)
    def is_bare(X):
        d, j = fk.query(X)
        return d < rad[j]
    bare = cKDTree(np.concatenate([feats, V[vreg == names.index('paw')]]))
    clear = is_bare(V)                                               # eyes and nose leather stay bare
    skin_matte(ob, P['material'], rp(P['albedo']))
    ob.add_rest_position_attribute = True
    load_hair_assets()
    mat = hair_material(rp(P['albedo']), P['material'])
    for lname, L in P['layers'].items():
        key = L['length_key']
        if head is not None and lname in P['head']['layers']:
            continue
        lens = per(key) * np.isin(names, L.get('regions', names))           # this layer's regions only
        treg = region_of(rmap, TUV.mean(1), names) if head is None else vreg[T[:, 0]]   # head mode: per-vertex regions (UV tiles > 1)
        tclear = is_bare(V[T].mean(1))
        w = per('density')[treg] * (lens[treg] > 0) * ~tclear
        Pg, Ng, UVg, tg, area = sample_surface(V, Nv, T, TUV, w, L['guides'], rng)
        rg = region_of(rmap, UVg, names) if head is None else vreg[T[tg, 0]]
        length = lens[rg] * rng.uniform(0.85, 1.15, len(rg))
        legs = np.isin(rg, [names.index('leg'), names.index('paw')])
        length = np.where(rg == names.index('leg'), length * np.clip((Pg[:, 2] - 0.01) / 0.06, 0.5, 1.0), length)
        # keep eyes, nose, ears and paws clear: long fur fades out within P['clear_ramp'] of them
        dist, _ = bare.query(Pg)
        ramp = np.clip((dist - P['clear_radius']) / P['clear_ramp'], 0.15, 1.0)
        keep_short = np.isin(rg, [names.index(k) for k in ('paw', 'leg', 'face', 'ear')])
        length = np.where(keep_short, length, length * ramp)
        lift = per('lift')[rg]
        g = flow(Pg, Ng, rg, names, tail, nose)
        # cheek ruff: the sides of the head below the eyes grow longer fur that sweeps back and down
        cheek = np.isin(rg, [names.index('head'), names.index('face')]) & (np.abs(Ng[:, 0]) > 0.55) & (Pg[:, 2] < eyes[:, 2].mean())
        length = np.where(cheek, length * P['cheek_mult'], length)
        g = np.where(cheek[:, None], g + 0.8 * (-NOSE[None] - 0.5 * UP[None]), g)
        # ears: short on the back, tufts inside (normal facing forward), standing up and out
        ear_in = (rg == names.index('ear')) & ((Ng @ NOSE) > 0.2)
        length = np.where(ear_in, length * P['ear_tuft_mult'], length); lift = np.where(ear_in, 0.6, lift)
        g = g - (g * Ng).sum(1, keepdims=True) * Ng
        g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
        curves = comb(Pg, Ng, g, length, lift, per('bend')[rg], L.get('points', P['points_per_guide']), rng)
        hob = hair_object(f'fur_{lname}', curves, UVg, ob, P['uv_map'])
        hob.data.materials.append(mat)
        # density per m^2 so that the layer gets about L['strands'] children (mask = fur_density x (length > 0))
        dens_attr = f'fur_mask_{lname}'
        a = ob.data.attributes.get(dens_attr) or ob.data.attributes.new(dens_attr, 'FLOAT', 'POINT')
        m = per('density')[vreg] * (lens[vreg] > 0) * ~clear
        a.data.foreach_set('value', (m / max(m.max(), 1e-9)).astype(np.float32))
        tri_area = 0.5 * np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
        eff = (tri_area * (m[T].mean(1) / max(m.max(), 1e-9))).sum()
        mod = hob.modifiers.new('groom', 'NODES')
        mod.node_group = groom_tree(f'groom_{lname}', L, L['strands'] / eff, P['seed'], dens_attr)
        print(f'layer {lname}: {len(curves)} guides, target {L["strands"]} strands, density {L["strands"] / eff:.0f}/m2, '
              f'fur area {eff * 1e4:.0f} cm2 of {area * 1e4:.0f}')
    if head is not None:
        build_head(P, ob, V, Nv, T, TUV, vuv, head, mat, rng)
    # the skin sinks under long fur (fur_shrink, metres): per region, capped at a fraction of the local thickness
    # (inward ray to the opposite wall) so thin parts (tail, legs) keep a core, then smoothed across region borders
    sh = np.minimum(per('shrink')[vreg], P.get('shrink_cap_frac', 0.3) * thickness(ob, V, Nv))
    sh = smooth_vertex(ob, sh, P.get('shrink_smooth_iters', 30))
    a = ob.data.attributes.get('fur_shrink'); a.data.foreach_set('value', sh.astype(np.float32))
    if sh.max() > 0:
        vg = ob.vertex_groups.get('fur_shrink') or ob.vertex_groups.new(name='fur_shrink')
        for i in np.nonzero(sh > 1e-5)[0]:
            vg.add([int(i)], float(sh[i] / sh.max()), 'REPLACE')
        d = ob.modifiers.new('fur_shrink', 'DISPLACE')
        d.direction = 'NORMAL'; d.mid_level = 0.0; d.strength = -float(sh.max()); d.vertex_group = 'fur_shrink'
    return ob


def main():
    a = args()
    P = json.loads(Path(rp(a['params'])).read_text())
    if 'albedo' in a:
        P['albedo'] = a['albedo']
    build(P)
    Path(rp(a['out'])).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.file.pack_all() if a.get('pack') == '1' else None
    bpy.ops.wm.save_as_mainfile(filepath=rp(a['out']))
    print('saved', rp(a['out']))


if __name__ == '__main__':
    main()
