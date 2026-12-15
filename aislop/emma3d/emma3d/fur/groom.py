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
    need = ['Interpolate Hair Curves', 'Clump Hair Curves', 'Frizz Hair Curves', 'Set Hair Curve Profile', 'Hair Curves Noise']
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


def envelope_clamp(N, K, geo_out, body, margin):
    """Envelope rule in every pose: after Deform Curves on Surface, hair points that stand more than margin (m) beyond the
    posed ORIGINAL surface (the posed skin pushed back out by its fur_shrink along the normal) are pulled back onto it
    along the normal. Combing holds the coat in the layer in the rest pose; posing turns locks rigidly with their root
    frame, so near bending joints (shoulder, elbow, hip) they would otherwise stand off the envelope."""
    oi = N.new('GeometryNodeObjectInfo'); oi.inputs['Object'].default_value = body; oi.transform_space = 'RELATIVE'
    sp = oi       # the body object is the unsunk (envelope) surface; the visible sunk skin is emma_skin_sunk
    prox = N.new('GeometryNodeProximity'); prox.target_element = 'FACES'
    K.new(sp.outputs['Geometry'], prox.inputs[0])
    snn = N.new('GeometryNodeSampleNearestSurface'); snn.data_type = 'FLOAT_VECTOR'
    K.new(sp.outputs['Geometry'], snn.inputs[0])
    nrm2 = N.new('GeometryNodeInputNormal')
    K.new(nrm2.outputs[0], [s for s in snn.inputs if s.name == 'Value' and s.type == 'VECTOR'][0])
    pos = N.new('GeometryNodeInputPosition')
    d = N.new('ShaderNodeVectorMath'); d.operation = 'SUBTRACT'
    K.new(pos.outputs[0], d.inputs[0]); K.new(prox.outputs['Position'], d.inputs[1])
    nv = [s for s in snn.outputs if s.name == 'Value' and s.type == 'VECTOR'][0]
    h = N.new('ShaderNodeVectorMath'); h.operation = 'DOT_PRODUCT'
    K.new(d.outputs[0], h.inputs[0]); K.new(nv, h.inputs[1])
    ex = N.new('ShaderNodeMath'); ex.operation = 'SUBTRACT'; ex.inputs[1].default_value = margin
    K.new(h.outputs['Value'], ex.inputs[0])
    if 'fur_tip_free' in body.data.attributes:     # the tail end may stand beyond the envelope (coat.tail_tip)
        sf = N.new('GeometryNodeSampleNearestSurface'); sf.data_type = 'FLOAT'
        K.new(sp.outputs['Geometry'], sf.inputs[0])
        na = N.new('GeometryNodeInputNamedAttribute'); na.data_type = 'FLOAT'; na.inputs['Name'].default_value = 'fur_tip_free'
        K.new(na.outputs['Attribute'], [s for s in sf.inputs if s.name == 'Value' and s.type == 'VALUE'][0])
        add = N.new('ShaderNodeMath'); add.operation = 'ADD'; add.inputs[1].default_value = margin
        K.new([s for s in sf.outputs if s.name == 'Value' and s.type == 'VALUE'][0], add.inputs[0])
        K.new(add.outputs[0], ex.inputs[1])
    mx = N.new('ShaderNodeMath'); mx.operation = 'MAXIMUM'; mx.inputs[1].default_value = 0.0
    K.new(ex.outputs[0], mx.inputs[0])
    neg = N.new('ShaderNodeMath'); neg.operation = 'MULTIPLY'; neg.inputs[1].default_value = -1.0
    K.new(mx.outputs[0], neg.inputs[0])
    mv = N.new('ShaderNodeVectorMath'); mv.operation = 'SCALE'
    K.new(nv, mv.inputs[0]); K.new(neg.outputs[0], mv.inputs['Scale'])
    sp2 = N.new('GeometryNodeSetPosition')
    K.new(geo_out, sp2.inputs['Geometry']); K.new(mv.outputs[0], sp2.inputs['Offset'])
    return sp2.outputs[0]


def groom_tree(name, L, density, seed, density_attr, body=None):
    """Interpolate -> trim (length variation) -> clump -> frizz -> profile -> deform on surface (-> envelope clamp)."""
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
    if 'tip_spread' in L:
        set_in(clump, 'Tip Spread', L['tip_spread'])
    K.new(trim.outputs[0], clump.inputs[0])
    if 'clump2' in L:      # second, finer clumping scale: locks within locks
        C2 = L['clump2']
        c2 = grp('Clump Hair Curves')
        set_in(c2, 'Factor', C2['factor']); set_in(c2, 'Shape', C2.get('shape', 0.5))
        set_in(c2, 'Existing Guide Map', False); set_in(c2, 'Guide Distance', C2['distance'])
        set_in(c2, 'Tip Spread', C2.get('tip_spread', 0.0))
        set_in(c2, 'Preserve Length', True); set_in(c2, 'Seed', seed + 11)
        K.new(clump.outputs[0], c2.inputs[0]); clump = c2
    if 'noise' in L:       # spatially coherent low-frequency displacement (neighbouring strands move together)
        Nz = L['noise']
        nz = grp('Hair Curves Noise')
        set_in(nz, 'Distance', Nz['distance']); set_in(nz, 'Scale', Nz.get('scale', 30.0))
        set_in(nz, 'Shape', Nz.get('shape', 0.5)); set_in(nz, 'Preserve Length', True); set_in(nz, 'Seed', seed + 13)
        K.new(clump.outputs[0], nz.inputs[0]); clump = nz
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
    out = deform.outputs[0]
    if body is not None and L.get('envelope_margin') is not None:
        out = envelope_clamp(N, K, out, body, float(L['envelope_margin']))
    K.new(out, go.inputs[0])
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


def largest_component(mask, T):
    """The largest edge-connected part of a vertex mask (triangles T)."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    t = T[mask[T].all(1)]
    if not len(t):
        return mask
    e = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    n = len(mask)
    A = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n))
    _, lab = connected_components(A, directed=False)
    cnt = np.bincount(lab[mask])
    keep = np.zeros(n, bool)
    keep[mask] = lab[mask] == np.argmax(cnt)
    print('head part: kept', int(keep.sum()), 'of', int(mask.sum()), 'vertices (largest connected piece)')
    return keep


def precomp_curve(N, K, col_out, pts):
    """RGB Curves node whose combined curve (every channel) passes through pts [[albedo, hair colour], ...]."""
    cv = N.new('ShaderNodeRGBCurve')
    c = cv.mapping.curves[3]
    pts = sorted([tuple(p) for p in pts])
    if pts[0][0] > 0:
        pts = [(0.0, 0.0)] + pts
    if pts[-1][0] < 1:
        pts = pts + [(1.0, pts[-1][1])]
    c.points[0].location = pts[0]; c.points[1].location = pts[-1]
    for p in pts[1:-1]:
        c.points.new(*p)
    for p in c.points:
        p.handle_type = 'AUTO_CLAMPED'
    cv.mapping.update()
    cv.inputs['Fac'].default_value = 1.0
    K.new(col_out, cv.inputs['Color'])
    return cv.outputs['Color']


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


def deform_tree(name, body=None, margin=None):
    ng = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    gi, go, d = ng.nodes.new('NodeGroupInput'), ng.nodes.new('NodeGroupOutput'), ng.nodes.new('GeometryNodeDeformCurvesOnSurface')
    ng.links.new(gi.outputs[0], d.inputs[0])
    out = d.outputs[0]
    if body is not None and margin is not None:
        out = envelope_clamp(ng.nodes, ng.links, out, body, float(margin))
    ng.links.new(out, go.inputs[0])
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
    # or (v4 daylight) 'curve': [[albedo, c], ...] = the inverse of the measured hair response, one curve on every channel
    pc = M.get('precomp', {'power': [1.0] * 3, 'gain': [1.0, 1.0, 1.0]})
    pc = dict({'power': [1.0] * 3, 'gain': [1.0] * 3}, **pc)
    pw = pc['power'] if isinstance(pc['power'], list) else [pc['power']] * 3
    sep = N.new('ShaderNodeSeparateColor'); comb = N.new('ShaderNodeCombineColor')
    if tint:
        mx = N.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.inputs['Factor'].default_value = tint[3]
        mx.inputs['B'].default_value = (*tint[:3], 1.0)
        K.new(col_out, mx.inputs['A']); col_out = mx.outputs['Result']
    if pc.get('curve'):
        col_out = precomp_curve(N, K, col_out, pc['curve'])
        pc = dict(pc, gain=[1.0, 1.0, 1.0]); pw = [1.0, 1.0, 1.0]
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
    s_ = M.get('saturation', 1.0)     # < 1: undo the extra saturation of multiple scattering (head layers)
    K.new(info.outputs['Intercept'], sat.inputs[0]); sat.inputs[1].default_value = -M['tip_desaturate'] * s_; sat.inputs[2].default_value = s_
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
    if H.get('eye_lid') and ob.data.attributes.get('lid') is not None:
        # v4.5: the lid rim the mesh builder marked (attribute 'lid') is bare too, so the opening keeps the mesh's
        # almond shape instead of a round cut-out of eye_bare around the eyeball centre
        lid = np.empty(len(V), np.float32); ob.data.attributes['lid'].data.foreach_get('value', lid)
        zone[is_head & (lid > H['eye_lid'])] = hd.Z['eye']
    ZV = H.get('zone_vote')
    if ZV:      # majority vote among the soft-fur zones: no islands of short crown fur inside the ruff (each made a knob)
        from scipy.spatial import cKDTree
        soft = np.isin(zone, [hd.Z[z] for z in ZV.get('zones', ['head', 'crown', 'cheek', 'ruff', 'throat'])])
        si = np.nonzero(soft)[0]
        nb = cKDTree(V[si]).query_ball_point(V[si], ZV.get('radius', 0.006))
        for _ in range(ZV.get('passes', 2)):
            zs = zone[si].copy()
            zone[si] = [np.bincount(zs[n]).argmax() for n in nb]
        print('zone vote: changed', int((zone[si] != zs).sum()), 'in the last pass')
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
    # lid margins (head.eye_clear): around each opening the flow turns away from the eye and no strand is longer than
    # eye_clear.reach x its distance to the lid rim, so no tip lies over the opening (the rim = the 'lid' vertices'
    # distance from the eyeball centre, or eye_bare's radius without them); lift fades toward the rim
    EC = H.get('eye_clear')
    if EC:
        lidv = None
        if ob.data.attributes.get('lid') is not None:
            lidv = np.empty(len(V), np.float32); ob.data.attributes['lid'].data.foreach_get('value', lidv)
        eb = H.get('eye_bare', (hd.EYE_BARE, 0.0))
        for k in ('eye_left', 'eye_right'):
            c = lm[k]
            dv = c - V; dist = np.linalg.norm(dv, axis=1)
            near_l = (lidv is not None) and ((lidv > 0.5) & (dist < 2.5 * eye_r))
            rim = float(np.percentile(dist[near_l], 90)) if near_l is not False and near_l.sum() > 5 else eb[0] * eye_r + eb[1]
            tv = dv - (dv * Nv).sum(1, keepdims=True) * Nv
            tv /= np.maximum(np.linalg.norm(tv, axis=1, keepdims=True), 1e-9)
            near = keep & (dist < rim + EC.get('zone', 0.012))
            tw = (g * tv).sum(1)
            g = np.where((near & (tw > 0))[:, None], g - EC.get('turn', 1.3) * tw[:, None] * tv, g)
            # over: the short fur at the margin may reach over the lid edge (no bare band, no hard outline)
            cap_l = EC.get('reach', 0.8) * np.maximum(dist - rim, 0.0) + EC.get('over', 0.0) + 0.0005
            length = np.where(near, np.minimum(length, cap_l), length)
            lift = np.where(near, lift * np.clip((dist - rim) / EC.get('zone', 0.012), 0.2, 1.0), lift)
            print(f'  eye clear {k}: rim {rim * 1e3:.1f} mm, {int(near.sum())} vertices limited')
        g -= (g * Nv).sum(1, keepdims=True) * Nv
        g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    # the photograph carries the face: strands fade out over the photo region with a gradient (photo_smooth)
    nF = Nv @ fr_[2]
    pz = np.isin(zone, [hd.Z[z] for z in H.get('photo_zones', [])])
    if H.get('photo_zones'):
        pz |= (zone == hd.Z['chin']) & (nF > 0.3)                               # chin front and lips
        qx = hd.local(V, fr_)[:, 0]
        pz |= (zone == hd.Z['crown']) & (nF > 0.45) & (np.abs(qx) < 0.45)      # forehead between the brow marks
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
    # envelope rule on the head (head.sink): the head surface is her furry outline, so the skin sinks by the fur's depth
    # (depth_frac x length; ruff / throat ruff_depth_frac), capped at sink.cap x the local thickness, and the head fur is
    # combed into that layer; total = max(body coat sink, head sink) so the ruff and the chest coat meet with no step
    ruffy = np.isin(zone, [hd.Z['ruff'], hd.Z['throat']])
    total = None
    HS = H.get('sink')
    if HS:
        dfr_v = np.where(ruffy, H.get('ruff_depth_frac', 0.5), H.get('depth_frac', 0.35))
        depth_h = np.where(keep, dfr_v * length, 0.0)
        cap = HS.get('cap', 0.35) * thickness(ob, V, Nv)
        hs = smooth_vertex(ob, np.minimum(depth_h, cap), HS.get('smooth', 8))
        hs = np.where(bare, 0.0, hs)
        fs = ob.data.attributes.get('fur_shrink')
        cs = np.zeros(len(V))
        if fs is not None:
            cs = np.empty(len(V), np.float32); fs.data.foreach_get('value', cs); cs = cs.astype(np.float64)
        total = np.maximum(cs, hs)
        total = np.where(on | (cs > 0), smooth_vertex(ob, total, HS.get('blend', 4)), total)
        total = np.where(bare, 0.0, total)
        # never deeper than the head fur can fill (sink.fill x length): the coat's sink smoothed onto the temple put 12 mm
        # crown strands 20 mm deep, a pit of bare sunk skin beside the right eye
        total = np.where(keep, np.minimum(total, HS.get('fill', 0.9) * length), total)
        if HS.get('spatial'):     # a smoothing by distance, not by edges: the mesh has knots of tiny triangles (213
            from scipy.spatial import cKDTree   # vertices in 3 mm on the right cheek) that edge smoothing barely touches
            hv_ = np.nonzero(on | (total > 0))[0]
            nb_ = cKDTree(V[hv_]).query_ball_point(V[hv_], HS['spatial'])
            tv_ = total[hv_].copy()
            total[hv_] = [tv_[n].mean() for n in nb_]
            total = np.where(bare, 0.0, total)
        fs = fs or ob.data.attributes.new('fur_shrink', 'FLOAT', 'POINT')
        fs.data.foreach_set('value', total.astype(np.float32))
        for zn in hd.ZONES:
            s_ = zone == hd.Z[zn]
            if s_.any():
                print(f'  head {zn}: length p50 {np.median(length[s_]) * 1e3:.1f} mm, sink p50 {np.median(total[s_]) * 1e3:.1f} mm '
                      f'(cap p50 {np.median(cap[s_]) * 1e3:.1f})')
    print('head zones', {k: int((zone == i).sum()) for i, k in enumerate(hd.ZONES)})
    for lname, L in H['layers'].items():
        if not L.get('strands'):
            continue
        inl = np.isin(zone, [hd.Z[z] for z in L['zones']]) & keep
        m = dens * inl * (photo if L.get('mask') == 'photo' else (1 - photo) ** 2)
        # nothing straddles a bare spot (eye, nose); where two layers' zones interleave (ruff / head speckle on the
        # temple) the mean keeps the triangle covered: the old min over the corners left those patches bare in both
        wt = m[T].mean(1) * ~bare[T].any(1)
        t, b, area = sample_bary(V, T, wt, L['guides'], rng)
        bi = lambda f: np.einsum('nk,nk...->n...', b, f[T[t]])
        Pg = bi(V); Ng = bi(Nv); Ng /= np.linalg.norm(Ng, axis=1, keepdims=True)
        gg = bi(g); gg -= (gg * Ng).sum(1, keepdims=True) * Ng; gg /= np.maximum(np.linalg.norm(gg, axis=1, keepdims=True), 1e-9)
        Lg = bi(length) * rng.uniform(0.85, 1.15, len(t))
        if 'coat' in P:     # v4: lying guides (no skin sink on the head: its strands stand out by depth_frac x length)
            from scipy.spatial import cKDTree
            from emma3d.fur import coat as ct
            ang = np.radians(np.clip(bi(lift), 0, 1.5) * H.get('lift_to_angle', 40.0))
            dfr = np.where(bi(np.isin(zone, [hd.Z['ruff'], hd.Z['throat']]).astype(float)) > 0.5, H.get('ruff_depth_frac', 0.5), H.get('depth_frac', 0.35))
            surf = (V, Nv, g, cKDTree(V))
            zd = np.where(on, np.array([ZZ.get(z, {}).get('droop', H.get('droop', 0.15)) for z in hd.ZONES])[zi], 0.0)
            zt = np.where(on, np.array([ZZ.get(z, {}).get('tip_angle', 0.0) for z in hd.ZONES])[zi], 0.0)
            Dg = dfr * Lg if total is None else np.minimum(dfr * Lg, bi(total))
            ang = ang if total is None else ang * np.clip(Dg / np.maximum(dfr * Lg, 1e-6), 0.35, 1.0)
            curves = ct.comb_lying(Pg, Ng, gg, Lg, ang, bi(zd), Dg, None, None, L.get('points', 5), surf, over=H.get('over', 0.2),
                                   tip_angle=np.radians(bi(zt)), layer_v=total)
        else:
            curves = comb(Pg, Ng, gg, Lg, bi(lift), bi(bend), L.get('points', 5), rng)
        if 'coat' in P:     # v4: children grown in numpy like the body coat
            tri_ = 0.5 * np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
            hob = children_layer(lname, P, L, ob, V, Nv, g, T, TUV, tri_, m, curves, Ng, gg, rng)
            M_ = dict(P['material'], **({'precomp': L['precomp']} if L.get('precomp') else {}), **H.get('material', {}))
            hob.data.materials.append(hair_material(rp(P['albedo']), M_, tint=L.get('tint'), name=f'emma_fur_{lname}'))
            continue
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
        mod.node_group = groom_tree(f'groom_{lname}', L, L['strands'] / max(eff, 1e-9), P['seed'], attr, body=ob)
        print(f'head layer {lname}: {len(curves)} guides, target {L["strands"]} strands on {eff * 1e4:.0f} cm2')
    W = H.get('whiskers')
    if W:
        wc, roots = hd.whiskers(V, Nv, is_head, lm, fr_, W, rng, zone=zone)
        if total is not None:     # roots start inside the coat, on the sunk skin (+ root_depth), not on the fur's outline
            wc = wc - Nv[roots][:, None, :] * (total[roots] + W.get('root_depth', 0.0005))[:, None, None]
        wob = hair_object('fur_whiskers', wc, vuv[roots], ob, P['uv_map'])
        n_, k_ = wc.shape[:2]
        rad = np.linspace(W['radius_root'], W['radius_tip'], k_)[None].repeat(n_, 0)
        ra = wob.data.attributes.get('radius') or wob.data.attributes.new('radius', 'FLOAT', 'POINT')
        ra.data.foreach_set('value', rad.astype(np.float32).ravel())
        wob.data.materials.append(whisker_material(W))
        wob.modifiers.new('groom', 'NODES').node_group = deform_tree('groom_whiskers')
        print(f'whiskers: {n_}')
    return total


def grow_children(guides, gN, gT, cP, cN, cT, L, rng, chunk=200000):
    """Render strands from guides in numpy (no geometry-nodes interpolation: Blender's hair assets need ~800 bytes per
    point and could not evaluate 2 M strands in the 12 GB budget). Each child takes the inverse-distance blend of its
    4 nearest guides' shapes, expressed in each root's own frame (normal, flow, binormal) and carried to the child's
    frame; a random trim factor scales it (shorter hairs lie lower: an undercoat); then two clumping scales pull
    neighbours into locks (clump centres are children; f(s) = factor * s^shape), a small tip spread and stray offset.
    Returns float32 positions (n, k, 3) and per-point radius (n, k)."""
    from scipy.spatial import cKDTree
    n, k = len(cP), guides.shape[1]
    frame = lambda Nn, Tt: np.stack([Tt, np.cross(Nn, Tt), Nn], -1)         # columns t, b, n
    Rg = frame(gN, gT)
    O = np.einsum('gij,gsi->gsj', Rg, guides - guides[:, :1])               # guide offsets in the root frame
    tree = cKDTree(guides[:, 0])
    out = np.empty((n, k, 3), np.float32)
    trim = rng.uniform(L.get('trim_min', 0.7), 1.0, n)
    for a in range(0, n, chunk):
        b = slice(a, min(n, a + chunk))
        d, j = tree.query(cP[b], k=4)
        w = 1.0 / (d + 1e-4) ** 2; w /= w.sum(1, keepdims=True)
        Oc = np.einsum('ck,cksj->csj', w, O[j]) * trim[b, None, None]
        Rc = frame(cN[b], cT[b])
        out[b] = cP[b, None] + np.einsum('cij,csj->csi', Rc, Oc)
    s = np.linspace(0, 1, k)
    for C in [c for c in (L.get('clump_spec'), L.get('clump2_spec')) if c]:
        cen = rng.random(n) < (1.0 / max(1.0, C['distance'] ** 2 * 3.0 * L['_density']))
        ci = np.nonzero(cen)[0]
        if len(ci) < 2:
            continue
        ct = cKDTree(cP[ci]); shapes = out[ci].copy()
        f = (C['factor'] * s ** C.get('shape', 1.0)).astype(np.float32)
        for a in range(0, n, chunk):
            b = slice(a, min(n, a + chunk))
            d, j = ct.query(cP[b])
            near = np.clip(1.5 - d / (1.5 * C['distance']), 0, 1).astype(np.float32)      # far from any centre: less
            spread = (rng.standard_normal((len(d), 3)) * C.get('tip_spread', 0.0)).astype(np.float32)
            tgt = shapes[j] + (cP[b] - cP[ci][j]).astype(np.float32)[:, None] * (1 - s[None, :, None]).astype(np.float32) + spread[:, None] * s[None, :, None].astype(np.float32)
            fk = f[None, :, None] * near[:, None, None]
            out[b] = out[b] * (1 - fk) + tgt * fk
    if L.get('frizz'):
        st = rng.standard_normal((n, 3)).astype(np.float32) * L['frizz']
        out += st[:, None] * (s ** 2)[None, :, None].astype(np.float32)
    rad = np.interp(s, [0, 1], [L['radius_root'], L['radius_tip']]).astype(np.float32)
    return out, np.broadcast_to(rad, (n, k))


def hair_object_children(name, curves, radius, uv, mesh_ob, uv_map):
    ob = hair_object(name, curves, uv, mesh_ob, uv_map)
    ra = ob.data.attributes.get('radius') or ob.data.attributes.new('radius', 'FLOAT', 'POINT')
    ra.data.foreach_set('value', np.ascontiguousarray(radius, np.float32).ravel())
    return ob


def children_layer(name, P, L, ob, V, Nv, G, T, TUV, tri, m, guides, gN, gT, rng):
    """Sample L['strands'] child roots by the mask m (per vertex), grow them from the guides, make the object."""
    wt = m[T].mean(1) * (m[T].max(1) > 0)
    t, b, _ = sample_bary(V, T, wt, int(L['strands']), rng)
    bi = lambda f: np.einsum('nk,nk...->n...', b, f[T[t]])
    cP = bi(V); cN = bi(Nv); cN /= np.linalg.norm(cN, axis=1, keepdims=True)
    cT = bi(G); cT -= (cT * cN).sum(1, keepdims=True) * cN
    bad = np.linalg.norm(cT, axis=1) < 1e-6
    cT[bad] = np.cross(cN[bad], [1.0, 0, 0])
    cT /= np.maximum(np.linalg.norm(cT, axis=1, keepdims=True), 1e-9)
    eff = (tri * wt / max(wt.max(), 1e-9)).sum()
    L = dict(L, _density=L['strands'] / max((tri * (wt > 0)).sum(), 1e-9))
    L['clump_spec'] = {'factor': L['clump'], 'distance': L['clump_distance'], 'shape': L.get('clump_power', 0.8),
                       'tip_spread': L.get('tip_spread', 0.0)}
    if 'clump2' in L:
        L['clump2_spec'] = {'factor': L['clump2']['factor'], 'distance': L['clump2']['distance'],
                            'shape': L['clump2'].get('power', 1.0), 'tip_spread': L['clump2'].get('tip_spread', 0.0)}
    curves, rad = grow_children(guides, gN, gT, cP, cN, cT, L, rng)
    # the strands start on the SUNK skin: carried inward by the root's sink along the rest normal here. The surface the
    # hair is deformed with stays the unsunk envelope (emma_rest, ray-invisible), so posing moves each lock with a clean
    # surface frame; deforming with the sunk skin spun locks off its folded triangles (10-40 % flipped normals)
    fs = ob.data.attributes.get('fur_shrink')
    if fs is not None:
        sv = np.empty(len(ob.data.vertices), np.float32); fs.data.foreach_get('value', sv)
        curves = curves - cN[:, None, :] * bi(sv.astype(np.float64))[:, None, None]
    uv = np.einsum('nk,nkd->nd', b, TUV[t])
    hob = hair_object_children(f'fur_{name}', curves, rad, uv, ob, P['uv_map'])
    hob.modifiers.new('groom', 'NODES').node_group = deform_tree(f'groom_{name}', ob, L.get('envelope_margin'))
    print(f'layer {name}: {len(guides)} guides -> {len(curves)} strands x {curves.shape[1]} points')
    return hob


def sunk_skin(ob, sh, P):
    """The visible skin, sunk under the fur: a new object emma_skin_sunk whose geometry nodes read emma_rest (Object
    Info, so it follows every pose with no rig binding of its own), move it in by fur_shrink along the normal and relax
    the deep spots (P['shrink_relax'] = [factor, iterations]). emma_rest itself stays the unsunk envelope: the hair's
    surface (rest_position, UVs, the Deform Curves on Surface frames) and the envelope clamp's reference, invisible to
    every ray."""
    a = ob.data.attributes.get('fur_shrink') or ob.data.attributes.new('fur_shrink', 'FLOAT', 'POINT')
    a.data.foreach_set('value', sh.astype(np.float32))
    attr = 'fur_shrink'
    SR = P.get('shrink_relax_spatial')
    if SR:
        # relax by distance in the rest pose (numpy) instead of the edge blur in the node tree: the v4.9 mesh has knots of
        # tiny triangles that a 12-ring blur relaxed far less than their surroundings (a disc standing out of the ruff).
        # The relaxed depth along the normal is baked into fur_skin_sink, which the node tree applies in every pose.
        from scipy.spatial import cKDTree
        n = len(ob.data.vertices)
        V = np.empty(n * 3, np.float32); ob.data.vertices.foreach_get('co', V); V = V.reshape(-1, 3).astype(np.float64)
        Nn = np.empty(n * 3, np.float32); ob.data.vertices.foreach_get('normal', Nn); Nn = Nn.reshape(-1, 3).astype(np.float64)
        Ps = V - Nn * sh[:, None]
        nb = cKDTree(V).query_ball_point(V, SR.get('radius', 0.006))
        Pb = Ps.copy()
        for _ in range(SR.get('iterations', 3)):
            Pb = np.array([Pb[k].mean(0) for k in nb])
        w = np.clip(SR.get('factor', 0.8) * sh / max(float(sh.max()), 1e-6), 0, 1)
        Pr = Ps + (Pb - Ps) * w[:, None]
        se = np.clip(((V - Pr) * Nn).sum(1), 0.0, None)
        se = np.where(sh > 0, se, 0.0)
        b = ob.data.attributes.get('fur_skin_sink') or ob.data.attributes.new('fur_skin_sink', 'FLOAT', 'POINT')
        b.data.foreach_set('value', se.astype(np.float32))
        attr = 'fur_skin_sink'
        P = dict(P, shrink_relax=[0.0, 0])
        print(f'sunk skin: spatial relax, depth p50 {np.median(se[sh > 0]) * 1e3:.1f} mm (shrink p50 {np.median(sh[sh > 0]) * 1e3:.1f})')
    PK = P.get('skin_pockets')
    hide = None
    if PK:
        # pockets / tunnels in the mesh (v4.9: a 3 mm tube into the right cheek, 213 vertices): their walls face sideways,
        # so moving them in along their own normals leaves the tube standing out of the sunk ruff. Their vertices
        # (normal more than PK.angle from the normal averaged over PK.radius, where the skin sinks) are dropped from the
        # sunk skin; 15-25 mm of fur covers the gap.
        from scipy.spatial import cKDTree
        n = len(ob.data.vertices)
        V0 = np.empty(n * 3, np.float32); ob.data.vertices.foreach_get('co', V0); V0 = V0.reshape(-1, 3)
        N0 = np.empty(n * 3, np.float32); ob.data.vertices.foreach_get('normal', N0); N0 = N0.reshape(-1, 3)
        tr = cKDTree(V0)
        nb = tr.query_ball_point(V0, PK.get('radius', 0.008))
        Na = np.array([N0[k].sum(0) for k in nb]); Na /= np.maximum(np.linalg.norm(Na, axis=1, keepdims=True), 1e-9)
        bad = ((N0 * Na).sum(1) < np.cos(np.radians(PK.get('angle', 60.0)))) & (sh > PK.get('min_sink', 0.005))
        if bad.any():
            nb2 = tr.query_ball_point(V0[bad], PK.get('grow', 0.0015))
            hide = np.zeros(n, bool); hide[np.unique(np.concatenate([np.array(k, int) for k in nb2]))] = True
        else:
            hide = np.zeros(n, bool)
        hb = ob.data.attributes.get('fur_skin_hide') or ob.data.attributes.new('fur_skin_hide', 'BOOLEAN', 'POINT')
        hb.data.foreach_set('value', hide)
        print(f'sunk skin: {int(hide.sum())} pocket vertices dropped')
    ng = bpy.data.node_groups.new('fur_sunk_skin', 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    N, K = ng.nodes, ng.links
    gi, go = N.new('NodeGroupInput'), N.new('NodeGroupOutput')
    oi = N.new('GeometryNodeObjectInfo'); oi.inputs['Object'].default_value = ob; oi.transform_space = 'RELATIVE'
    at = N.new('GeometryNodeInputNamedAttribute'); at.data_type = 'FLOAT'; at.inputs['Name'].default_value = attr
    nrm = N.new('GeometryNodeInputNormal')
    off = N.new('ShaderNodeVectorMath'); off.operation = 'SCALE'
    K.new(nrm.outputs[0], off.inputs[0]); K.new(at.outputs['Attribute'], off.inputs['Scale'])
    neg = N.new('ShaderNodeVectorMath'); neg.operation = 'SCALE'; neg.inputs['Scale'].default_value = -1.0
    K.new(off.outputs[0], neg.inputs[0])
    sp = N.new('GeometryNodeSetPosition')
    K.new(oi.outputs['Geometry'], sp.inputs['Geometry']); K.new(neg.outputs[0], sp.inputs['Offset'])
    geo = sp.outputs[0]
    fac, its = P.get('shrink_relax', [0.0, 0])
    if fac > 0 and its > 0:     # deep sinks fold the skin in concave spots (neck, armpits): relax it there
        pos = N.new('GeometryNodeInputPosition')
        bl = N.new('GeometryNodeBlurAttribute'); bl.data_type = 'FLOAT_VECTOR'
        K.new(pos.outputs[0], bl.inputs[0]); bl.inputs['Iterations'].default_value = int(its)
        w = N.new('ShaderNodeMath'); w.operation = 'MULTIPLY'; w.use_clamp = True
        w.inputs[1].default_value = float(fac) / max(float(sh.max()), 1e-6)
        at2 = N.new('GeometryNodeInputNamedAttribute'); at2.data_type = 'FLOAT'; at2.inputs['Name'].default_value = 'fur_shrink'
        K.new(at2.outputs['Attribute'], w.inputs[0])
        mx = N.new('ShaderNodeMix'); mx.data_type = 'VECTOR'
        K.new(w.outputs[0], mx.inputs['Factor']); K.new(pos.outputs[0], mx.inputs[4]); K.new(bl.outputs[0], mx.inputs[5])
        sp2 = N.new('GeometryNodeSetPosition')
        K.new(geo, sp2.inputs['Geometry']); K.new(mx.outputs[1], sp2.inputs['Position'])
        geo = sp2.outputs[0]
    if hide is not None and hide.any():
        dl = N.new('GeometryNodeDeleteGeometry'); dl.domain = 'POINT'
        hn = N.new('GeometryNodeInputNamedAttribute'); hn.data_type = 'BOOLEAN'; hn.inputs['Name'].default_value = 'fur_skin_hide'
        K.new(geo, dl.inputs['Geometry']); K.new(hn.outputs['Attribute'], dl.inputs['Selection'])
        geo = dl.outputs[0]
    K.new(geo, go.inputs[0])
    me = bpy.data.meshes.new('emma_skin_sunk')
    for m in ob.data.materials:
        me.materials.append(m)
    sk = bpy.data.objects.new('emma_skin_sunk', me)
    for c in ob.users_collection:
        c.objects.link(sk)
    sk.matrix_world = ob.matrix_world
    sk.parent = ob.parent
    sk.modifiers.new('fur_sunk_skin', 'NODES').node_group = ng
    ob.add_rest_position_attribute = True
    for k in ('visible_camera', 'visible_diffuse', 'visible_glossy', 'visible_transmission', 'visible_volume_scatter', 'visible_shadow'):
        setattr(ob, k, False)
    return sk


def masked_smooth(ob, f, m, iters):
    """Smooth f over mesh edges using only vertices where m (no leaking of zeros from outside)."""
    if iters <= 0:
        return f
    w = m.astype(float)
    a = smooth_vertex(ob, f * w, iters); b = smooth_vertex(ob, w, iters)
    return np.where(m, a / np.maximum(b, 1e-9), f)


def tail_tip(V, T, tailm, TT):
    """Tail end fields from the mesh: geodesic distance to the end (Dijkstra over the edges from the tail root), a
    centreline from the centroids of 4 mm geodesic rings, each vertex's distance to it (the local radius) and the
    direction out of the end (from the centreline point zone metres before the end). Returns (w, radius, out): w is 1
    on the end cap, falling smoothly to 0 at TT['zone'] metres before the end."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    from scipy.spatial import cKDTree
    ti = np.nonzero(tailm)[0]
    loc = -np.ones(len(V), int); loc[ti] = np.arange(len(ti))
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    e = e[tailm[e].all(1)]
    li = loc[e]
    wgt = np.linalg.norm(V[e[:, 0]] - V[e[:, 1]], axis=1)
    G = coo_matrix((wgt, (li[:, 0], li[:, 1])), shape=(len(ti), len(ti))).tocsr()
    G = G.maximum(G.T)
    root = np.argmin(V[ti, 1])                      # the tail leaves the body at its most forward (-Y) vertex
    s = dijkstra(G, indices=root)
    s[~np.isfinite(s)] = 0
    smax = s.max()
    bins = np.floor(s / 0.004).astype(int)
    cen = np.array([V[ti][bins == b].mean(0) for b in range(bins.max() + 1) if (bins == b).any()])
    _, j = cKDTree(cen).query(V[ti])
    rad = np.linalg.norm(V[ti] - cen[j], axis=1)
    d_end = smax - s
    z = TT.get('zone', 0.03)
    t = np.clip(1 - d_end / z, 0, 1); wt = t * t * (3 - 2 * t)
    back = cen[max(0, len(cen) - 1 - int(round(z / 0.004)))]
    o = V[ti] - back; o /= np.maximum(np.linalg.norm(o, axis=1, keepdims=True), 1e-9)
    w = np.zeros(len(V)); w[ti] = wt
    R_ = np.full(len(V), np.inf); R_[ti] = rad
    O = np.zeros((len(V), 3)); O[ti] = o
    print(f'tail tip: tail {smax * 1e3:.0f} mm along the surface, {int((wt > 0.5).sum())} vertices in the end zone, '
          f'radius 10 mm before the end {np.median(rad[(d_end > 0.008) & (d_end < 0.012)]) * 1e3:.1f} mm')
    return w, R_, O


def build_coat(P, ob, V, Nv, T, TUV, vreg, names, tail, head_mask, mat, rng):
    """v4 body coat (emma3d.fur.coat): measured lengths, lying guides in the envelope layer, skin sunk by the depth."""
    from scipy.spatial import cKDTree
    from emma3d.fur import coat as ct
    C = P['coat']
    F = ct.fields(V, Nv, vreg, names, C)
    body = (F['length'] > 0) & ~head_mask
    for k in ct.KEYS:
        F[k] = np.where(body, F[k], 0.0)
    for k in ('length', 'depth_frac', 'angle', 'tip_angle', 'droop', 'wave', 'over'):
        F[k] = masked_smooth(ob, F[k], body, C.get('smooth', 8))
    G = ct.body_flow(V, Nv, vreg, names, *tail)
    G = np.stack([masked_smooth(ob, G[:, c], body, C.get('flow_smooth', 10)) for c in range(3)], 1)
    G -= (G * Nv).sum(1, keepdims=True) * Nv
    G /= np.maximum(np.linalg.norm(G, axis=1, keepdims=True), 1e-9)
    # the tail end (coat.tail_tip): strands on the cap too, splayed out of the end, standing up more and shortening
    # toward the very end so the plume closes in a rounded tip; the skin there sinks only by a fraction of the local
    # radius (a sink of the coat depth there pushed the cap through the tail and left a bare disc)
    TT = C.get('tail_tip')
    w_tip = np.zeros(len(V)); r_tail = np.full(len(V), np.inf)
    if TT and 'tail' in names:
        tailm = body & (vreg == names.index('tail'))
        w_tip, r_tail, o_dir = tail_tip(V, T, tailm, TT)
        F['length'] = F['length'] * (1 - (1 - TT.get('length_end', 0.6)) * w_tip)
        F['angle'] = F['angle'] + (TT.get('angle_end', 60.0) - F['angle']) * w_tip
        F['density'] = F['density'] * (1 + TT.get('tip_density', 0.0) * w_tip)    # the end closes in strands, no skin
        og = o_dir - (o_dir * Nv).sum(1, keepdims=True) * Nv
        og /= np.maximum(np.linalg.norm(og, axis=1, keepdims=True), 1e-9)
        G = G * (1 - w_tip)[:, None] + og * w_tip[:, None]
        G -= (G * Nv).sum(1, keepdims=True) * Nv
        G /= np.maximum(np.linalg.norm(G, axis=1, keepdims=True), 1e-9)
    # rump, croup and upper britches (coat.rump): her outline stands ~3-4 cm above the frozen envelope over the hip, so
    # the skin there does not sink and the coat stands its full (fuller) depth on top, blended over ~5 cm toward the
    # mid-back (y) and the thighs (z)
    RU = C.get('rump')
    w_rump = np.zeros(len(V))
    if RU:
        okr = body & np.isin(vreg, [names.index(n) for n in RU.get('regions', ['back', 'britches']) if n in names]) & (Nv[:, 2] > RU.get('nz_min', -0.3))
        sm = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))
        w_rump = okr * sm(V[:, 1], *RU.get('y', [0.06, 0.11])) * sm(V[:, 2], *RU.get('z', [0.08, 0.12]))
        w_rump = masked_smooth(ob, w_rump, body, 4)
        F['depth_frac'] = F['depth_frac'] + (RU.get('depth_frac', 0.7) - F['depth_frac']).clip(0) * w_rump
        F['angle'] = F['angle'] + (RU.get('angle', 45.0) - F['angle']).clip(0) * w_rump
    tree = cKDTree(V)
    surf = (V, Nv, G, tree)
    depth = ct.strand_height(C, F)
    # envelope rule, enforced: the skin sinks by the coat depth capped at a per-region fraction of the local thickness
    # (the tail and legs keep a core) and smoothed across borders; the coat is then combed into THAT layer (the sink
    # actually applied), so the furred outline lands on the reconstructed surface instead of standing out by
    # depth - sink where the cap binds; the root angle flattens in proportion where the layer is thinner than the coat
    cap = np.where(body, F['cap'], 0.0) * thickness(ob, V, Nv)
    sink = smooth_vertex(ob, np.minimum(depth, cap), P.get('shrink_smooth_iters', 30))
    if TT and 'tail' in names:       # no sink past a fraction of the tail's local radius (the cap stays a cap)
        sink = np.where(np.isfinite(r_tail), np.minimum(sink, TT.get('sink_radial', 0.6) * r_tail), sink)
        # never below min_radius of skin left (a sink past the radius turns the skin inside out: white cups at the tip)
        sink = np.where(np.isfinite(r_tail), np.minimum(sink, np.maximum(r_tail - TT.get('min_radius', 0.0), 0.0)), sink)
        sink = masked_smooth(ob, sink, np.isfinite(r_tail), 4)
    # the sink the skin actually gets: the relax smoothing (shrink_relax) gives a lot of it back on thin or curved parts
    # (tail p50 5 of 16 mm), and the coat must be combed into the layer the roots really move through
    if RU:
        sink = sink * (1 - w_rump)
    sink_eff = sink
    # outset (metres, per region): where the reconstruction is NOT the outer envelope (the tail: the mesh is the core,
    # the plume width comes from the photos) the coat may stand this far beyond the original surface
    outset = np.array([C['regions'].get(r, {}).get('outset', 0.0) for r in names])[vreg] * body
    outset = masked_smooth(ob, outset, body, C.get('smooth', 8))
    # layer_frac (per region, default 1): comb into this fraction of the sink. Posing turns locks rigidly with their
    # root frame, so near bending joints they stand off a little; a slightly thinner layer keeps the posed outline on
    # her mask (matched cameras) at the cost of a little coat depth on the sunk skin
    lfrac = np.array([C['regions'].get(r, {}).get('layer_frac', 1.0) for r in names])[vreg]
    lfrac = masked_smooth(ob, np.where(body, lfrac, 1.0), body, C.get('smooth', 8))
    layer = np.clip(sink_eff * lfrac + outset, 0.0, np.maximum(depth, sink_eff))
    if TT and 'tail' in names:       # the end stands out of the mesh's end by up to tip_layer x the coat depth
        free = w_tip * TT.get('tip_layer', 0.5) * depth
        layer = np.maximum(layer, free)
        a = ob.data.attributes.get('fur_tip_free') or ob.data.attributes.new('fur_tip_free', 'FLOAT', 'POINT')
        a.data.foreach_set('value', np.maximum(free - sink_eff, 0.0).astype(np.float32))
    if RU:      # the rump coat stands free of the envelope by its depth (envelope_clamp reads fur_tip_free)
        layer = np.maximum(layer, w_rump * depth)
        a = ob.data.attributes.get('fur_tip_free') or ob.data.attributes.new('fur_tip_free', 'FLOAT', 'POINT')
        prev = np.zeros(len(V), np.float32); a.data.foreach_get('value', prev)
        a.data.foreach_set('value', np.maximum(prev, w_rump * depth).astype(np.float32))
        print(f'rump: {int((w_rump > 0.5).sum())} verts, standing depth p50 {np.median(depth[w_rump > 0.5]) * 1e3:.1f} mm')
    flat = np.clip(layer / np.maximum(depth, 1e-6), 0.35, 1.0)
    for k, v in (('fur_length', F['length']), ('fur_depth', depth), ('fur_sink', sink), ('fur_shrink', sink),
                 ('fur_density', F['density'])):
        a = ob.data.attributes.get(k) or ob.data.attributes.new(k, 'FLOAT', 'POINT')
        a.data.foreach_set('value', v.astype(np.float32))
    tri = 0.5 * np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
    for lname, L in P['layers'].items():
        if lname in P.get('head', {}).get('layers', {}) or not L.get('strands'):
            continue
        inl = body & np.isin(vreg, [names.index(r) for r in L['regions']])
        m = F['density'] * inl
        wt = m[T].mean(1) * (m[T].max(1) > 0)
        t, b, _ = sample_bary(V, T, wt, L['guides'], rng)
        bi = lambda f: np.einsum('nk,nk...->n...', b, f[T[t]])
        Pg = bi(V); Ng = bi(Nv); Ng /= np.linalg.norm(Ng, axis=1, keepdims=True)
        gg = bi(G); gg -= (gg * Ng).sum(1, keepdims=True) * Ng; gg /= np.maximum(np.linalg.norm(gg, axis=1, keepdims=True), 1e-9)
        jit = rng.uniform(1 - C.get('length_jitter', 0.15), 1 + C.get('length_jitter', 0.15), len(t))
        Lg = np.maximum(bi(F['length']) * jit, 1e-4)
        ang = np.radians(bi(F['angle']) * bi(flat)) * rng.uniform(0.8, 1.2, len(t))
        Dg = bi(layer)
        wv = bi(F['wave'])
        wave = (wv * Lg, np.full(len(t), C.get('wave_length', 0.03)))
        ph = ct.phase_field(Pg, C.get('wave_cell', 0.04), P['seed'])
        curves = ct.comb_lying(Pg, Ng, gg, Lg, ang, bi(F['droop']), Dg, wave, ph, L.get('points', P['points_per_guide']),
                               surf, over=bi(F['over']), floor_z=C.get('floor_z'), tip_angle=np.radians(bi(F['tip_angle'])),
                               layer_v=layer)
        hob = children_layer(lname, P, L, ob, V, Nv, G, T, TUV, tri, m, curves, Ng, gg, rng)
        if L.get('precomp'):
            hob.data.materials.append(hair_material(rp(P['albedo']), dict(P['material'], precomp=L['precomp']), name=f'emma_fur_{lname}'))
        else:
            hob.data.materials.append(mat)
        print(f'coat layer {lname}: length p50 {np.median(Lg) * 1e3:.1f} mm, layer (sink) p50 {np.median(Dg) * 1e3:.1f} mm')
    for r in names:
        s_ = body & (vreg == names.index(r))
        if s_.any():
            print(f'  {r}: depth p50 {np.median(depth[s_]) * 1e3:.1f} mm, sink p50 {np.median(sink[s_]) * 1e3:.1f} mm '
                  f'(applied {np.median(sink_eff[s_]) * 1e3:.1f}), '
                  f'layer p50 {np.median(layer[s_]) * 1e3:.1f} mm')
    return sink


def write_region_groups(ob, vreg, names):
    """Vertex groups fur_<region> (weight 1) from the per-vertex regions (rewritten once the head has claimed its part)."""
    for i, k in enumerate(names):
        vg = ob.vertex_groups.get(f'fur_{k}')
        if vg is not None:
            ob.vertex_groups.remove(vg)
        vg = ob.vertex_groups.new(name=f'fur_{k}')
        idx = np.nonzero(vreg == i)[0].tolist()
        if idx:
            vg.add(idx, 1.0, 'REPLACE')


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
    write_region_groups(ob, vreg, names)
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
        fr_surf = hd.frame(lm)
        for side, k in (('L', 'eye_left'), ('R', 'eye_right')):
            eo = bpy.data.objects.get(f'eye_{side}')
            if eo is not None:      # the eye spheres themselves, wherever the graft put them
                lm[k] = np.mean([np.array(eo.matrix_world @ __import__('mathutils').Vector(c)) for c in eo.bound_box], 0)
        # head frame: from the eye spheres (v3.2), or (head.frame_eyes = 'landmarks', v4.5, whose eyeballs sit 9 mm deep
        # and diverge: 32 mm apart against 41 between the visible eyes) from the visible eye landmarks; the bare spots
        # around the eyes stay centred on the spheres either way
        fr_ = fr_surf if P['head'].get('frame_eyes') == 'landmarks' else hd.frame(lm)
        is_head = vertex_part(ob) == 1
        if P['head'].get('split') == 'uv_tile':     # v4.5: the head is the head UV tile (u 1-2), the neck tile (u 2-3) is body
            neck_tile = is_head & (vuv[:, 0] >= 2.0)
            is_head &= vuv[:, 0] < 2.0
        else:
            is_head &= (V - cp) @ cn < 0
        cand = is_head.copy()
        is_head = largest_component(is_head, T)   # not an extended foreleg that reaches in front of the cut plane
        # loose pieces of the head tile that lie on the head (v4.9: separate islands at the cheek) stay head: given a body
        # region they took a leg's short coat and stayed unsunk, a knob through the ruff
        drop = np.nonzero(cand & ~is_head)[0]
        if len(drop):
            from scipy.spatial import cKDTree as _KD0
            dd, _ = _KD0(V[is_head]).query(V[drop])
            back_ = drop[dd < P['head'].get('island_join', 0.006)]
            is_head[back_] = True
            print(f'head islands: {len(back_)} of {len(drop)} loose head-tile vertices lie on the head and join it')
        vreg[is_head] = names.index('face')       # the body layers leave the head to the head layers
        sleeve = (vertex_part(ob) == 1) & ~is_head & (neck_tile if P['head'].get('split') == 'uv_tile' else ((V - cp) @ cn >= 0))   # neck sleeve behind the cut plane: body fur (ruff below, back above)
        vreg[sleeve & (Nv[:, 2] > 0.25)] = names.index('back')
        vreg[sleeve & (Nv[:, 2] <= 0.25)] = names.index('chest')
        stray = (vertex_part(ob) == 1) & ~is_head & ~sleeve
        if stray.any():   # their UVs are in the head tile: take the region of the nearest body vertex
            from scipy.spatial import cKDTree as _KD
            bodyv = np.nonzero(vertex_part(ob) != 1)[0]
            _, jn = _KD(V[bodyv]).query(V[stray])
            vreg[stray] = vreg[bodyv[jn]]
            print('head part pieces given the nearest body region:', {names[k]: int((vreg[stray] == k).sum()) for k in np.unique(vreg[stray])})
        eyes, nose = np.array([lm['eye_left'], lm['eye_right']]), lm['nose_tip']
        rad = np.array([1.3 * eye_r, 1.3 * eye_r, 0.2 * fr_[4]])
        head = (hd, lm, eye_r, cp, cn, fr_, is_head)
        print('head: landmarks', P['head']['landmarks'], 'eye distance', round(fr_[4], 4), 'head verts', int(is_head.sum()))
        write_region_groups(ob, vreg, names)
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
    coat_sh = None
    if 'coat' in P:
        coat_sh = build_coat(P, ob, V, Nv, T, TUV, vreg, names, tail,
                             head[6] if head is not None else np.zeros(len(V), bool), mat, rng)
    for lname, L in P['layers'].items():
        if coat_sh is not None:
            break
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
        mod.node_group = groom_tree(f'groom_{lname}', L, L['strands'] / eff, P['seed'], dens_attr, body=ob)
        print(f'layer {lname}: {len(curves)} guides, target {L["strands"]} strands, density {L["strands"] / eff:.0f}/m2, '
              f'fur area {eff * 1e4:.0f} cm2 of {area * 1e4:.0f}')
    if head is not None:
        hs = build_head(P, ob, V, Nv, T, TUV, vuv, head, mat, rng)
        if hs is not None and coat_sh is not None:
            coat_sh = hs
    # the skin sinks under long fur (fur_shrink, metres): per region, capped at a fraction of the local thickness
    # (inward ray to the opposite wall) so thin parts (tail, legs) keep a core, then smoothed across region borders
    if coat_sh is not None:      # already capped and smoothed by build_coat (the layer the coat was combed into)
        sh = coat_sh
    else:
        sh = np.minimum(per('shrink')[vreg], P.get('shrink_cap_frac', 0.3) * thickness(ob, V, Nv))
        sh = smooth_vertex(ob, sh, P.get('shrink_smooth_iters', 30))
    sunk_skin(ob, sh, P)
    return ob


def main():
    a = args()
    P = json.loads(Path(rp(a['params'])).read_text())
    if 'albedo' in a:
        P['albedo'] = a['albedo']
    build(P)
    if 'EmmaAlbedo' in bpy.data.node_groups:   # the body tile of the shared albedo group (skin and strands) = P['albedo']
        from emma3d.asset import albedo as alb
        alb.set_images(body=rp(P['albedo']), head=rp(P['albedo_head']) if P.get('albedo_head') else None,
                       neck=rp(P['albedo_neck']) if P.get('albedo_neck') else None)
    Path(rp(a['out'])).parent.mkdir(parents=True, exist_ok=True)
    for ob_name, path in P.get('iris', {}).items():    # the iris textures on the eyeballs' own UVs (final paint set)
        o = bpy.data.objects.get(ob_name)
        for m in (o.data.materials if o is not None else []):
            for nd in (m.node_tree.nodes if m and m.node_tree else []):
                if nd.type == 'TEX_IMAGE':
                    nd.image = bpy.data.images.load(rp(path), check_existing=True)
                    print('iris', ob_name, path)
                    if 'eye_shader' in P:        # procedural cat eye over the iris texture (groom_render.eye_shader)
                        from emma3d.fur import groom_render as grr
                        grr.eye_shader(m, nd.image, **{k: v for k, v in P['eye_shader'].items() if not k.startswith('_')})
                        print('eye shader', ob_name)
                    break
    for o in [o for o in bpy.data.objects if o.name.startswith('cornea_')]:
        # Cycles blocks shadow rays at refractive glass: a shadow-casting cornea leaves the iris lit only indirectly
        # (dark grey-olive instead of her amber); a clear, shadowless cornea lets the lamps reach the iris
        o.visible_shadow = False
        for m in o.data.materials:
            bs = m.node_tree.nodes.get('Principled BSDF') if m and m.node_tree else None
            if bs is not None:
                bs.inputs['Base Color'].default_value = (1, 1, 1, 1)
    cy = bpy.context.scene.cycles          # long white fur needs many hair bounces (fur_calib: 8 -> 64 glossy /
    for k, v in P.get('cycles', {}).items():  # transmission bounces lifts white strands from 0.53 to 0.87)
        setattr(cy, k, v)
    bpy.ops.file.pack_all() if a.get('pack') == '1' else None
    bpy.ops.wm.save_as_mainfile(filepath=rp(a['out']))
    print('saved', rp(a['out']))


if __name__ == '__main__':
    main()
