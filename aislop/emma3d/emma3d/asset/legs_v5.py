"""Rebuild the legs under the photographed coat. Stand-space sections, skinned back into the bind pose."""

import bpy
import numpy as np

from emma3d.asset import fit_v6
from emma3d.asset.face_v5 import material, mesh, ramp
from emma3d.asset.gait_v5 import SIDES, chain, joints
from emma3d.fur import groom


def body_warp(p, v6=False):
    x, y, z = p.T.copy()
    # The v4 forepaws share a membrane with the bib. Draw both stumps inside the
    # sternum, leaving the UV parameterization continuous for the existing coat.
    fore = ramp(y, -8, -48) * ramp(z, 136, 78)
    p[:, 0] -= x * fore * 0.36
    p[:, 1] += (-90 - y) * fore * 0.68
    p[:, 2] += (117 + 0.1 * z - z) * fore
    if v6:
        # Roll the lower border of the chest into a rounded sternum. The old
        # collapse extended across the whole bib and folded the outer fur up.
        f = ramp(y, -6, -50)
        tuck = f * ramp(z, 126, 55)
        p[:, 0] = x * (1 - 0.57 * tuck)
        p[:, 1] = y + (-90 - y) * tuck * 0.88
        floor = 88 + 0.0067 * x**2 + 0.0025 * (y + 115) ** 2
        p[:, 2] = z + f * (0.5 * (floor - z + np.hypot(floor - z, 13)) + 46 * ramp(z, 104, 38))
    hind = ramp(y, 12, 60) * ramp(y, 129, 123) * ramp(z, 78, 45)
    p[:, 2] += (119 + 0.12 * z - z) * hind
    p[:, 1] += (100 - y) * hind * 0.8
    p[:, 0] += (np.sign(x) * 30 - x) * hind * 0.61
    # Match the high croup and push the trailing edge of the breeches back.
    f = ramp(y, -32, 116) * ramp(z, 72, 200)
    p[:, 2] += 14 * f
    p[:, 1] += 16 * f
    p[:, 2] -= 10 * np.exp(-(((y - 47) / 35) ** 2)) * ramp(z, 230, 280)
    p[:, 2] -= 10 * ramp(y, -80, 20) * ramp(y, 123, 90) * ramp(z, 150, 84)
    p[:, 2] -= 4 * ramp(z, 210, 280) * np.exp(-(((y + 26) / 42) ** 2))

    if v6:
        fit_v6.slim(p)


def weights(body, p, v6=False):
    # The old elbow weights on the bib pulled the breast along with a lifted paw.
    _x, y, z = p.T
    for i in np.flatnonzero((y > 30) & (y < 127) & (z < 90)):
        v = body.data.vertices[i]
        transfer = [(body.vertex_groups[g.group], g.weight) for g in v.groups]
        for group, weight in transfer:
            if group.name.startswith(('hind_paw', 'hock')):
                body.vertex_groups['knee.' + group.name[-1]].add([int(i)], weight, 'ADD')
                group.remove([int(i)])
    if v6:
        # Keep the underside between the thighs on the spine when a knee
        # swings forward. The old inside-leg weights pulled a loop out of it.
        anchor = ramp(y, 95, 50) * ramp(y, -10, 24) * ramp(z, 174, 128) * ramp(abs(_x - 5), 66, 30)
        group = body.vertex_groups['spine_02']
        for i in np.flatnonzero(anchor > 0.001):
            v = body.data.vertices[i]
            for dst, weight in [(body.vertex_groups[g.group], g.weight) for g in v.groups]:
                if dst.name.startswith(('hip.', 'knee.', 'hock.', 'hind_paw.')):
                    dst.add([int(i)], weight * (1 - anchor[i]), 'REPLACE')
                    group.add([int(i)], weight * anchor[i], 'ADD')
    for i in np.flatnonzero((y < -5) & (z < 225)):
        v = body.data.vertices[i]
        total = 0
        f = ramp(z[i], 225, 125) * ramp(y[i], -5, -42)
        for group, weight in [(body.vertex_groups[g.group], g.weight) for g in v.groups]:
            if group.name.startswith(('elbow', 'wrist', 'front_paw', 'shoulder')):
                total += weight * f
                group.add([int(i)], weight * (1 - f), 'REPLACE')
        if total:
            body.vertex_groups['chest'].add([int(i)], total, 'ADD')


# z, lateral radius, front and rear extent in the sagittal plane, lateral offset.
# Narrow at the carpus, then broaden into the upper arm. Stagger the two forefeet.
PAW = [
    (0, 13, -29, 7, 0),
    (1, 16, -33, 11, 0),
    (4, 18, -35, 13, 0),
    (9, 19, -36, 14, 0),
    (14, 18, -33, 15, 0),
    (19, 17, -27, 16, 0),
    (23, 16, -19, 17, 0),
    (27, 15, -13, 18, 0),
]
FORE = [
    (34, 15, -10, 20, 0),
    (46, 15, -8, 24, 1),
    (60, 16, -8, 30, 2),
    (78, 17, -6, 33, 3),
    (95, 18, -5, 39, 4),
    (115, 19, -5, 44, 5),
    (132, 20, -12, 48, 5),
    (150, 19, -18, 43, 2),
    (170, 12, -14, 32, -6),
    (186, 5, -5, 20, -9),
]
HIND = [
    (35, 15, -4, 30, 1),
    (48, 16, 3, 42, 2),
    (58, 18, 4, 47, 3),
    (69, 18, -7, 41, 3),
    (86, 21, -28, 32, 2),
    (102, 19, -39, 20, -2),
    (120, 16, -43, 4, -4),
    (142, 6, -38, -14, -6),
]


def sections(front, s, v6=False):
    steps = np.array(PAW + (FORE if front else HIND), float)
    if v6:
        steps = np.array(fit_v6.PAW + (fit_v6.FORE if front else fit_v6.HIND), float)
    # Cubic interpolation through each section.
    t = np.arange((len(steps) - 1) * 4 + 1) / 4
    j = np.minimum(t.astype(int), len(steps) - 2)
    u = (t - j)[:, None]
    d = np.gradient(steps, axis=0)
    rows = (1 - u) ** 2 * ((1 + 2 * u) * steps[j] + u * d[j]) + u**2 * (
        (3 - 2 * u) * steps[j + 1] + (u - 1) * d[j + 1]
    )
    z, width, fore, aft, shift = rows.T[:, :, None]
    n = 64
    a = np.linspace(0, 2 * np.pi, n + 1)[None, :]
    x = width * np.sin(a)
    y = (aft + fore) / 2 - (aft - fore) / 2 * np.cos(a)
    # Toe grooves taper away before the wrist.
    grooves = sum(np.exp(-(((x - i) / 1.45) ** 2)) for i in (-9, 0, 9))
    y += 2.9 * grooves * ramp(y, -10, -27) * ramp(z, 25, 13)
    if v6:
        y += 1.1 * grooves * ramp(y, -12, -27) * ramp(z, 21, 12)
        z = z - 1.8 * grooves * ramp(y, -9, -23) * ramp(z, 3, 12) * ramp(z, 23, 13)
    q = np.stack((x + s * shift, y, z + np.zeros_like(x)), -1)
    foot = joints(front, s, v6)[-1]
    q += [foot.x, foot.y, 0]
    uv = np.stack(np.broadcast_arrays(a / (2 * np.pi), z / 200), -1)
    faces = [(k, k + 1, k + n + 2, k + n + 1) for k in range((len(t) - 1) * (n + 1)) if k % (n + 1) < n]
    faces += [tuple(reversed(range(n))), tuple(range(len(t) * (n + 1) - n - 1, len(t) * (n + 1) - 1))]
    return q.reshape(-1, 3), uv.reshape(-1, 2), faces


def add_fur(ob, p, uv, transform, rng, front, v6=False):
    # Interpolate the bind-space surface transforms at the roots. UVs here only attach
    # the hair to the skin. The socks have their own off-white strand material.
    ob.add_rest_position_attribute = True
    faces = np.array([f.vertices[:] for f in ob.data.polygons if len(f.vertices) == 4])
    a, b, _c, d = p[faces].transpose(1, 0, 2)
    normals = np.cross(b - a, d - a)
    area = np.linalg.norm(normals, axis=1)
    n = 118000 if front else 81000
    f = rng.choice(len(a), size=n, p=area / area.sum())
    u, v = rng.random((2, n))
    w = np.stack([(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v], 1)

    def interp(values):
        return np.einsum('ik,ik...->i...', w, values[faces[f]])

    root = interp(p)
    z = root[:, 2]
    normal = (normals / area[:, None])[f]
    comb = np.zeros_like(root)
    comb[:, 2] = -1
    comb[:, 1] = -1.2 * ramp(z, 40, 8)
    comb -= np.sum(comb * normal, axis=1)[:, None] * normal
    comb /= np.maximum(0.01, np.linalg.norm(comb, axis=1)[:, None])
    t = np.linspace(0, 1, 5)[None, :, None]
    # Longer feathering over the elbow and breeches, short velvet at the toes.
    high = ramp(z, 37, 118 if front else 95) * ramp(z, 173 if front else 138, 134 if front else 99)
    cell = np.floor(root / 6.5)
    phase = cell @ np.array([[1.2, 2.3, 4.8], [3.4, 1.3, 0.46], [0.73, 3.8, 2.9]])
    length = (7 + (22 if front else 24) * high) * rng.uniform(0.68, 1.18, n)
    delta = (comb[:, None] + (0.68 - 0.42 * t) * normal[:, None]) * t * length[:, None, None]
    cluster = 0.54 * ((cell + 0.5) * 6.5 - root) + 2.5 * np.sin(phase)
    delta += cluster[:, None] * high[:, None, None] * t**1.45
    delta += rng.normal(size=(n, 1, 3)) * 0.83 * t**2
    if v6:
        delta *= 0.55 if front else 0.60
    delta[:, :, 2] = np.maximum(delta[:, :, 2], -z[:, None])
    # Roots exactly on the loft even where adjacent rings have different bone weights.
    bind = np.linalg.inv(transform)
    roots = interp(np.einsum('nij,nj->ni', bind[:, :3, :3], p) + bind[:, :3, 3] * 1000)
    curves = roots[:, None] + np.einsum('nij,nkj->nki', interp(bind[:, :3, :3]), delta)
    radii = np.tile(np.linspace(0.000036, 0.000006, 5), (n, 1))
    fur = groom.hair_object_children('fur_' + ob.name, curves * 0.001, radii, interp(uv), ob, 'UVMap')
    fur.modifiers.new('groom', 'NODES').node_group = groom.deform_tree('groom_' + ob.name)
    mat = bpy.data.objects['fur_legs'].data.materials[0].copy()
    nt = mat.node_tree
    hair = next(b for b in nt.nodes if b.type == 'BSDF_HAIR_PRINCIPLED')
    nt.links.remove(hair.inputs['Color'].links[0])
    light = np.array([0.74, 0.725, 0.666])
    patch = np.array([0.54, 0.46, 0.36] if ob.name.endswith('.L') else [0.20, 0.125, 0.076])
    pigment = ramp(z + 6 * np.sin(phase[:, 1]), 61, 113) if not front else high * 0.10
    colors = light + (patch - light) * pigment[:, None]
    colors *= (1 + 0.045 * np.sin(phase[:, 0]) + rng.normal(0, 0.055, n))[:, None]
    attr = fur.data.attributes.new('sock', 'FLOAT_COLOR', 'CURVE')
    attr.data.foreach_set('color', np.column_stack((colors, np.ones(n))).astype('f').ravel())
    node = nt.nodes.new('ShaderNodeAttribute')
    node.attribute_name = 'sock'
    nt.links.new(node.outputs['Color'], hair.inputs['Color'])
    fur.data.materials.append(mat)


def build(arm, base, fur, v6=False):
    mat = material('ivory socks', (0.72, 0.69, 0.635), 0.94)
    rng = np.random.default_rng(563)
    objects = []
    for front in (True, False):
        for side, s in SIDES:
            names = chain(front, side)
            p, uv, faces = sections(front, s, v6)
            z = p[:, 2]
            # Keep the plantar surface rigid, with wide blends above each joint.
            h = ramp(z, 72, 151) if front else ramp(z, 88, 162)
            k = ramp(z, 30, 78)
            r = ramp(z, 16, 41)
            if v6:
                # Bend the wrist and hock around their own heights. Keep the toes together.
                h = ramp(z, 85, 152) if front else ramp(z, 93, 155)
                k = ramp(z, 29, 68) if front else ramp(z, 49, 90)
                r = ramp(z, 16, 36)
            w = np.stack([h, k - h, r - k, 1 - r], 1)
            m = np.array([np.array(base[n] @ arm.data.bones[n].matrix_local.inverted()) for n in names])
            transform = np.einsum('ij,jkl->ikl', w, m)
            rest = np.linalg.solve(transform[:, :3, :3], (p - 1000 * transform[:, :3, 3])[..., None])[:, :, 0]
            ob = mesh(('fore' if front else 'hind') + '.' + side, rest, faces, mat, uv)
            for j, name in enumerate(names):
                vg = ob.vertex_groups.new(name=name)
                for val in np.unique(w[:, j]):
                    if val > 0:
                        vg.add(np.flatnonzero(w[:, j] == val).tolist(), float(val), 'REPLACE')
            ob.modifiers.new('armature', 'ARMATURE').object = arm
            if fur:
                add_fur(ob, p, uv, transform, rng, front, v6)
            objects.append(ob)
    return objects
