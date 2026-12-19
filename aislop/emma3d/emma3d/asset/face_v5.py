"""Detail at the v4.9 eye and nose landmarks. Dimensions in mm in the bind frame."""

import json

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

from emma3d.asset.frame import ROOT

WORK = ROOT / 'data/out/asset_v4/v49work'
EYES = json.loads((WORK / 'eyes_v49_balls.json').read_text())['balls']


def ramp(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def soften(p):
    """Relax the lids around the globe, deepen the lip seam, round the whisker pads."""
    for name, eye in EYES.items():
        c = np.array(eye['centre']) * 1000
        g = np.array(eye['axis'])
        u = np.cross([0, 0, 1], g)
        u /= np.linalg.norm(u)
        v = np.cross(g, u)
        region = (np.abs(p - c) < 18).all(axis=1)
        q = p[region] - c
        x, y, z = q @ u, q @ v, q @ g
        tilt = (1 if name == 'eye_L' else -1) * x
        t = ramp(np.hypot(x, y), 15, 8) * ramp(z, 1, 5)
        dy = t * (-0.15 * y - 0.45 + 0.025 * tilt)
        # Preserve distance to the cornea at the waterline.
        dz = np.sqrt(np.maximum(0, z * z - 2 * y * dy - dy * dy)) - np.abs(z)
        p[region] += dy[:, None] * v + dz[:, None] * g
    x, y, z = p.T
    a = abs(x - 19.7)
    pad = np.exp(-(((a - 9) / 6.8) ** 2) - ((z - 207) / 6.3) ** 2)
    line = np.exp(-(((z - 202 + 2.7 * np.sin(np.minimum(a / 10, 1) * 1.57)) / 1.6) ** 2))
    y += ramp(y, -195, -205) * (line * ramp(a, 15, 5) * 0.9 - 2.6 * pad)
    # Her outer ear edges splay slightly on both sides.
    x += np.sign(x - 20) * ramp(z, 261, 296) * ramp(a, 14, 34) * 5


def material(name, col, rough=0.65):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*col, 1)
    bs = m.node_tree.nodes['Principled BSDF']
    bs.inputs['Base Color'].default_value = (*col, 1)
    bs.inputs['Roughness'].default_value = rough
    bs.inputs['Specular IOR Level'].default_value = 0.22
    return m


def texture(mat, rgb, path):
    # Both Cycles and glTF use the same generated linear albedo.
    h, w = rgb.shape[:2]
    im = bpy.data.images.new(mat.name, w, h, alpha=False)
    im.pixels.foreach_set(np.dstack((rgb.clip(0, 1), np.ones((h, w)))).astype('f').ravel())
    im.filepath_raw = str(path)
    im.file_format = 'PNG'
    im.save()
    im.pack()
    nt = mat.node_tree
    t = nt.nodes.new('ShaderNodeTexImage')
    t.image = im
    t.extension = 'EXTEND'
    nt.links.new(t.outputs[0], nt.nodes['Principled BSDF'].inputs['Base Color'])


def mesh(name, points, faces, mat, uv=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata((np.asarray(points) / 1000).tolist(), [], faces)
    me.materials.append(mat)
    me.polygons.foreach_set('use_smooth', np.ones(len(faces), bool))
    if uv is not None:
        idx = np.empty(len(me.loops), np.int32)
        me.loops.foreach_get('vertex_index', idx)
        me.uv_layers.new(name='UVMap').data.foreach_set('uv', np.asarray(uv, 'f')[idx].ravel())
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def tube(name, path, rad, mat, closed=False):
    p = np.asarray(path)
    d = np.roll(p, -1, 0) - np.roll(p, 1, 0)
    if not closed:
        d[0], d[-1] = p[1] - p[0], p[-1] - p[-2]
    d /= np.linalg.norm(d, axis=1)[:, None]
    u = np.cross(d, [0, -1, 0])
    u /= np.linalg.norm(u, axis=1)[:, None]
    v = np.cross(d, u)
    n = 10
    a = np.arange(n) * 2 * np.pi / n
    pts = p[:, None] + np.asarray(rad)[:, None, None] * (
        np.cos(a)[:, None] * u[:, None] + np.sin(a)[:, None] * v[:, None]
    )
    faces = [
        (i * n + j, i * n + (j + 1) % n, (i + 1) % len(p) * n + (j + 1) % n, (i + 1) % len(p) * n + j)
        for i in range(len(p) - int(not closed))
        for j in range(n)
    ]
    return mesh(name, pts.reshape(-1, 3), faces, mat)


def iris(name, out, glb):
    """Stromal fibres, amber collarette, olive limbus and a softly shaded upper iris."""
    mat = material('amber_' + name, (0.1, 0.1, 0.1), 0.24 if glb else 0.62)
    n = 768
    y, x = np.mgrid[:n, :n] / (n - 1) - 0.5
    x *= 20.36
    y *= 20.36
    x += 0.24 if name == 'eye_L' else -0.24
    y += 0.87
    r = np.hypot(x, y)
    a = np.arctan2(y, x)
    rng = np.random.default_rng(98 if name == 'eye_L' else 33)
    fibres = sum(
        np.interp(
            (a + 0.013 * np.sin(r * f + a * 7)) % (2 * np.pi), np.linspace(0, 2 * np.pi, k), rng.normal(size=k)
        )
        * s
        for f, k, s in ((0.22, 54, 0.065), (0.6, 220, 0.078), (0.88, 511, 0.050))
    )
    p = np.hypot(x / 4.32, y / 5.26)
    col = np.array([0.505, 0.382, 0.161]) + ramp(r, 5.3, 8.4)[..., None] * [-0.201, -0.102, -0.034]
    col += np.exp(-(((p - 1.1) / 0.14) ** 2))[..., None] * [0.11, 0.138, 0.084]
    col *= (1 + fibres + rng.normal(size=x.shape) * 0.045)[..., None]
    col *= (1 - 0.87 * ramp(r, 7.45, 8.9))[..., None]
    col = 0.008 + (col - 0.008) * ramp(p, 0.975, 1.028)[..., None]
    col *= (1 - 0.49 * ramp(y, -0.7, 5.3))[..., None]
    if glb:  # the real-time mesh has no separate reflective cornea
        col += (0.68 * np.exp(-(((x + 2.2) / 0.63) ** 4) - ((y - 2.8) / 0.86) ** 4))[..., None]
    texture(mat, col, out / (name + '.png'))
    bpy.data.objects[name].data.materials.clear()
    bpy.data.objects[name].data.materials.append(mat)


def nose(out, front):
    # Rounded shield surface. Roll its edges back into the muzzle, hollow both nares.
    def shape(u, v):
        x = 7.45 * u
        a = abs(u)
        bottom = 208.1 + 7.1 * a**1.25
        top = 219.6 - 0.25 * np.cos(2 * np.pi * u) - 3.75 * a**4
        z = bottom + v * (top - bottom)
        groove = np.exp(-((x / 0.39) ** 2)) * ramp(z, 215, 211)
        naris = np.hypot(
            (abs(x) - 4.5) / 1.42, (z - 213.9 - 0.28 * (abs(x) - 4.5) + 0.35 * ((abs(x) - 4.5) / 1.4) ** 2) / 0.94
        )
        edge = np.minimum(np.minimum(v, 1 - v), (1 - a) * 1.7)
        return x, z, naris, groove, edge

    v, u = np.mgrid[0:1:64j, -1:1:113j]
    x, z, naris, groove, edge = shape(u, v)
    y = front(x, z) - 2.9 * ramp(edge, -0.06, 0.32) + 0.65 * groove + 1.35 * np.exp(-(naris**2)) + 0.35
    m = material('rose leather', (0.66, 0.25, 0.22), 0.49)
    faces = [(k, k + 1, k + 114, k + 113) for k in range(x.size - 113) if k % 113 < 112]
    ob = mesh(
        'nose',
        np.stack((x + 19.7, y, z), -1).reshape(-1, 3),
        faces,
        m,
        np.stack((0.5 + u * 0.5, v), -1).reshape(-1, 2),
    )
    v, u = np.mgrid[0:1:384j, -1:1:512j]
    x, z, naris, groove, edge = shape(u, v)
    col = np.array([0.69, 0.393, 0.365]) + ramp(v, 0.25, 0.92)[..., None] * [0.14, 0.131, 0.099]
    col *= (1 - 0.84 * ramp(naris, 1.18, 0.35) - 0.38 * groove + np.random.default_rng(2).normal(0, 0.05, x.shape))[
        ..., None
    ]
    texture(m, col, out / 'nose.png')
    return ob


def velvet(front):
    """Short ivory down bridges the pink leather into the two whisker pads."""
    rng = np.random.default_rng(105)
    x, z = rng.uniform([-13, 198], [13, 227], (44000, 2)).T
    # A very short nap up the bridge and a fan out from the philtrum.
    density = ramp(abs(x), 12, 4) * ramp(z, 227, 218) * ramp(z, 198, 206)
    mask = (rng.random(len(x)) < density) & (abs(x) > 0.24)
    x, z = x[mask], z[mask]
    y = front(x, z)
    root = np.stack((x + 19.7, y + 0.085, z), 1)
    under = ramp(z, 218, 211)
    side = np.sign(x)
    flow = np.stack([side * (0.3 + 0.68 * under), -0.35 * np.ones(len(x)), 0.96 - under * 1.08], 1)
    flow[:, 1] += 0.33 * under * ramp(abs(x), 4, 11)
    flow += rng.normal(0, 0.135, flow.shape)
    length = rng.uniform(0.82, 2.1, len(x)) * ramp(abs(x), 0.25, 2.2)
    length *= ramp(z, 227, 222) * ramp(z, 198, 202)
    t = np.linspace(0, 1, 4)[None, :, None]
    p = root[:, None] + length[:, None, None] * flow[:, None] * t
    p[:, :, 1] += 0.16 * t[0, :, 0] ** 2
    cv = bpy.data.hair_curves.new('muzzle velvet')
    cv.add_curves([4] * len(x))
    cv.attributes['position'].data.foreach_set('vector', (p * 0.001).astype('f').ravel())
    radii = cv.attributes.get('radius') or cv.attributes.new('radius', 'FLOAT', 'POINT')
    radii.data.foreach_set('value', np.tile(np.linspace(0.000019, 0.000004, 4, dtype='f'), len(x)))
    ob = bpy.data.objects.new('muzzle velvet', cv)
    bpy.context.scene.collection.objects.link(ob)
    m = bpy.data.objects['fur_face'].data.materials[0].copy()
    m.name = 'muzzle down'
    nt = m.node_tree
    color = next(b for b in nt.nodes if b.type == 'BSDF_HAIR_PRINCIPLED').inputs['Color']
    nt.links.remove(color.links[0])
    color.default_value = (0.76, 0.71, 0.66, 1)
    cv.materials.append(m)
    return ob


def details(body, out, glb):
    me = body.data
    p = np.array([v.co[:] for v in me.vertices]) * 1000
    tree = BVHTree.FromPolygons(p, [f.vertices[:] for f in me.polygons])

    def front(x, z):
        values = [
            tree.ray_cast((19.7 + float(a), -260, float(b)), (0, 1, 0), 140)[0].y for a, b in zip(x.flat, z.flat)
        ]
        return np.asarray(values).reshape(x.shape)

    objs = [nose(out, front), velvet(front)]
    lip = material('lip', (0.22, 0.10, 0.08))
    t = np.linspace(0, 1, 48)
    for s in (-1, 0, 1):
        x = s * 13 * t
        z = 202 - 2.7 * np.sin(1.85 * t) if s else 202 + 7.7 * t
        r = 0.32 * (1 - 0.95 * t**1.5) if s else 0.17 + 0.055 * t
        path = np.stack([19.7 + x, front(x, z) - 0.6, z], 1)
        objs.append(tube('lip crease', path, r, lip))
    cls = np.load(WORK / 'eyes_v49_D.npz')['cls']
    lid = material('waterline', (0.078, 0.04, 0.029), 0.38)
    for name, e in EYES.items():
        iris(name, out, glb)
        c = np.array(e['centre']) * 1000
        q = p[(cls == 2) & (np.linalg.norm(p - c, axis=1) < 15)] - c
        q = q[np.argsort(np.arctan2(q[:, 2], q[:, 0]))]
        # Periodic cubic spline around the measured opening.
        t = np.arange(4)[None, :, None] / 4
        rings = (
            sum(
                np.roll(q, i, axis=0)[:, None] * w
                for i, w in [
                    (1, (1 - t) ** 3),
                    (0, 4 - 6 * t * t + 3 * t**3),
                    (-1, 1 + 3 * t + 3 * t * t - 3 * t**3),
                    (-2, t**3),
                ]
            )
            / 6
        )
        pts = rings.reshape(-1, 3)
        pts *= 11.58 / np.linalg.norm(pts, axis=1)[:, None]
        objs.append(tube('lid rim', pts + c, 0.27 + 0.16 * ramp(pts[:, 2], -3, 4), lid, True))
    return objs
