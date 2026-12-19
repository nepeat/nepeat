"""Fit the standing silhouette and paint new weights on the rebased coat."""

import bpy
import numpy as np
from mathutils import Matrix

from emma3d.asset import bl, collar_v7, face_v5, gait_v7
from emma3d.asset.face_v5 import ramp
from emma3d.asset.stance_v49b import posed
from emma3d.asset.stand_v7 import CACHE, OUT
from emma3d.fur import coat_v7

# Stand-space location of the old head's origin, with gaze now pointing straight ahead.
HEAD_SHIFT = np.array([-19.7, -22, 36])


def lids(p):
    for eye in face_v5.EYES.values():
        c = np.array(eye['centre']) * 1000
        g = np.array(eye['axis'])
        u = np.cross([0, 0, 1], g)
        u /= np.linalg.norm(u)
        v = np.cross(g, u)
        region = (np.abs(p - c) < 17).all(axis=1)
        q = p[region] - c
        x, y, z = q @ u, q @ v, q @ g
        dy = (0.078 * y + 0.13) * ramp(z, 2, 7) * ramp(abs(y), 14, 6) * ramp(abs(x), 13, 6)
        dz = np.sqrt(np.maximum(0, z * z - 2 * y * dy - dy * dy)) - abs(z)
        p[region] += dy[:, None] * v + dz[:, None] * g


def fit(p, H):
    x, y, z = p.T
    # Ease the angle from throat to sternum. The old frontal bulge put her bib under her nose.
    bib = ramp(y, -58, -169) * ramp(z, 255, 202)
    q = p.copy()
    q[:, 1] += bib * (0.39 * (-y - 84) + 10 * ramp(z, 204, 134))
    q[:, 0] = (x + 5 * bib) * (1 - 0.115 * bib)
    q[:, 2] -= bib * 11 * ramp(z, 232, 147)
    # The rear stubs on the source mesh protruded through the ankle loft.
    tuck = ramp(y, 30, 92) * ramp(y, 179, 135) * ramp(z, 149, 73)
    q[:, 0] += (np.sign(x) * 27 - x) * 0.68 * tuck
    q[:, 1] += (104 - y) * 0.71 * tuck
    q[:, 2] += 35 * tuck
    # Gently slope the flank from the high croup down to the withers.
    q[:, 2] += (
        ramp(z, 185, 266) * ramp(y, -117, -60) * ramp(y, 191, 136) * (8 * np.exp(-(((y - 68) / 69) ** 2)) - 5)
    )
    # Neutralize the old raised, tilted head. Give her cheek fringe a wider base.
    b = (p - H[:3, 3] * 1000) @ H[:3, :3]
    lids(b)
    dx = b[:, 0] - 19.7
    cheek = ramp(abs(dx), 19, 43) * ramp(b[:, 2], 253, 224) * ramp(b[:, 2], 169, 200)
    b[:, 0] += np.sign(dx) * (-2 * cheek - 1.5 * ramp(b[:, 2], 265, 298) * ramp(abs(dx), 14, 31))
    b[:, 1] += cheek * 5 + 8 * ramp(abs(dx), 30, 48) * ramp(b[:, 2], 269, 231)
    b[:, 2] += 7 * ramp(b[:, 2], 262, 296) * ramp(abs(dx), 15, 36)
    b[:, 0] -= np.sign(dx) * 5 * ramp(abs(dx), 21, 48) * ramp(b[:, 2], 222, 188)
    # Fill the dip between the ears.
    b[:, 2] += 4 * ramp(abs(dx), 33, 9) * ramp(b[:, 2], 241, 269)
    f = ramp(z, 190, 259) * ramp(y, -54, -131)
    q += (b + HEAD_SHIFT - q) * f[:, None]
    q[:, 0] *= 1 - 0.13 * ramp(y, -97, -168) * ramp(q[:, 2], 259, 221) * ramp(q[:, 2], 176, 210)
    # Recess the throat below the chin instead of carrying the jawline down to the chest.
    q[:, 1] += 33 * np.exp(-(((q[:, 2] - 211) / 16) ** 2)) * ramp(q[:, 1], -133, -211)
    q[:, 2] -= 7 * ramp(z, 212, 277) * np.exp(-(((y - 104) / 31) ** 2))
    # Round the pinch at the distal third of the plume.
    extra = 0.33 * ramp(y, 216, 260) * ramp(y, 327, 300)
    q[:, 0] += (x - np.interp(y, [225, 254, 282, 310], [-2, -2, 11, 25])) * extra
    q[:, 2] += (z - np.interp(y, [225, 254, 282, 310], [94, 78, 87, 111])) * extra
    # Round the dark fringe over the waist, leaving the upper thigh full.
    q[:, 2] += ramp(z, 172, 101) * ramp(y, -58, 14) * ramp(y, 156, 115) * (5 + 7 * np.exp(-(((y - 63) / 31) ** 2)))
    return q


def sculpt(body, H, stand):
    q = fit(stand, H)
    # Relax the old folded-in leg seams without losing muzzle, eyelids or ears.
    i, j = np.array([e.vertices[:] for e in body.data.edges]).T
    i, j = np.r_[i, j], np.r_[j, i]
    count = np.bincount(i)
    f = (0.58 * ramp(stand[:, 2], 281, 235) * ramp(stand[:, 1], 206, 149))[:, None]
    for _ in range(14):
        avg = np.stack([np.bincount(i, v[j]) / count for v in q.T], 1)
        q += f * (avg - q)
    # Level the underside of the tail along its local tangent.
    f = (0.48 * ramp(q[:, 1], 178, 228) * ramp(q[:, 1], 323, 303))[:, None]
    for _ in range(6):
        avg = np.stack([np.bincount(i, v[j]) / count for v in q.T], 1)
        q += f * (avg - q)
    # Smooth the high ridge at the croup across both sides of the spine.
    f = (0.52 * ramp(q[:, 2], 211, 265) * ramp(q[:, 1], -140, -80) * ramp(q[:, 1], 190, 130))[:, None]
    for _ in range(19):
        avg = np.stack([np.bincount(i, v[j]) / count for v in q.T], 1)
        q += f * (avg - q)
    return q


def reskin(body, p):
    names = [b.name for b in bpy.data.objects['Emma_skin'].pose.bones]
    w = {n: np.zeros(len(p)) for n in names}
    x, y, z = p.T
    centers = gait_v7.SPINE
    for n, c in centers.items():
        w[n] = np.exp(-(((y - c[1]) / 39) ** 2))
    total = np.maximum(sum(w.values()), 1e-15)
    for n in centers:
        w[n] /= total

    def layer(n, amount):
        for bone in w:
            w[bone] *= 1 - amount
        w[n] += amount

    layer('neck', ramp(y, -66, -145) * ramp(z, 103, 203))
    layer('head', ramp(y, -102, -169) * ramp(z, 185, 234))
    for side, s in gait_v7.SIDES:
        outside = ramp(s * x, 6, 40)
        # Keep each shoulder blade free to rise on its own side of the withers.
        blade = ramp(s * x, 4, 34) * np.exp(-(((y + 86) / 45) ** 2)) * ramp(z, 114, 191) * ramp(z, 288, 249)
        layer('blade.' + side, 0.73 * blade)
        arm = np.exp(-(((y + 95) / 39) ** 2)) * ramp(z, 207, 137) * outside
        layer('shoulder.' + side, 0.67 * arm)
        thigh = ramp(y, 30, 90) * ramp(y, 199, 154) * ramp(z, 254, 183)
        layer('hip.' + side, thigh * ramp(s * x, 0, 34) * 0.91)
        layer('knee.' + side, thigh * ramp(s * x, 0, 28) * ramp(z, 156, 96) * 0.81)
        layer('ear.' + side, ramp(s * x, 20, 38) * ramp(z, 287, 311) * ramp(y, -112, -162))
    # Keep the existing anatomical tail weights, including the root blend.
    old = list(body.vertex_groups.keys())
    plume = np.zeros((len(p), 7))
    groups = [body.vertex_groups.get(f'tail_{i:02d}').index for i in range(1, 8)]
    for v in body.data.vertices:
        for g in v.groups:
            if g.group in groups:
                plume[v.index, groups.index(g.group)] = g.weight
    # Use distance along the curved plume to blend adjacent joints, preserving
    # only the attachment mask of the old skin.
    centres = np.array(gait_v7.tail_v6.CENTRES)
    mid = 0.5 * (centres[:-1] + centres[1:])
    dist = np.sum((p[:, None] - mid[None]) ** 2, 2)
    smooth = np.exp(-(dist - dist.min(axis=1)[:, None]) / (2 * 20**2))
    plume = smooth * (plume.sum(axis=1) / smooth.sum(axis=1))[:, None]
    for n in w:
        w[n] *= np.maximum(0, 1 - plume.sum(1))
    for i in range(7):
        w[f'tail_{i + 1:02d}'] = plume[:, i]
    for n in old:
        if n in names:
            body.vertex_groups.remove(body.vertex_groups[n])
    # Limit the skin to exactly what the four-influence GLB can represent.
    weights = np.array(list(w.values())).T
    idx = np.argsort(weights, axis=1)[:, -4:]
    vals = np.take_along_axis(weights, idx, axis=1)
    vals /= vals.sum(axis=1, keepdims=True)
    groups = [body.vertex_groups.new(name=n) for n in names]
    for i, row in enumerate(idx):
        for j, k in enumerate(row):
            if vals[i, j] > 1e-6:
                groups[k].add([i], float(vals[i, j]), 'REPLACE')


def iris(name, folder, glb):
    """A pale olive outer iris, striated gold ring, deep pupil and recessed upper lid."""
    n = 640
    y, x = (np.mgrid[:n, :n] / (n - 1) - 0.5) * 20.36
    x += 0.67 if name.endswith('L') else -0.67
    y += 0.48
    r = np.hypot(x, y)
    theta = np.arctan2(y, x) % (2 * np.pi)
    rng = np.random.default_rng(56 if name.endswith('L') else 16)
    fibers = sum(
        np.interp(theta + 0.012 * np.sin(r * k), np.linspace(0, 2 * np.pi, l), rng.normal(0, s, l))
        for k, l, s in [(0.6, 90, 0.075), (1.65, 424, 0.10), (2.4, 855, 0.054)]
    )
    pupil = np.hypot(x / 4.52, y / 5.68)
    base = np.array([0.47, 0.40, 0.25]) + ramp(r, 5.5, 8.8)[..., None] * [-0.09, -0.03, -0.03]
    base += np.exp(-(((pupil - 1.09) / 0.1) ** 2))[..., None] * [0.065, 0.06, 0.034]
    base *= (1 + fibers + rng.normal(0, 0.034, x.shape))[..., None]
    base *= ((1 - 0.94 * ramp(r, 8.18, 9.80)) * (1 - 0.37 * ramp(y, 1, 6)))[..., None]
    rgb = 0.018 + (base - 0.018) * ramp(pupil, 0.965, 1.033)[..., None]
    if glb:
        rgb += (0.86 * np.exp(-(((x + 2.2) / 0.83) ** 4) - ((y - 2.1) / 0.94) ** 4))[..., None]
    mat = face_v5.material('hazel ' + name, (0.2, 0.2, 0.2), 0.43 if glb else 0.65)
    face_v5.texture(mat, rgb, folder / (name + ('_web.png' if glb else '.png')))
    bpy.data.objects[name].data.materials[0] = mat


def rebase(arm, body):
    saved = np.load(CACHE / 'mesh.npz')
    H, stand = saved['head'], saved['stand']
    q = sculpt(body, H, stand)
    # Convert the bone-parented face details to neutral world coordinates before rebuilding the rig.
    extras = {}
    for ob in bpy.data.objects:
        if ob.parent == arm and ob.parent_type == 'BONE':
            m = Matrix.Translation(HEAD_SHIFT * 0.001) @ Matrix(H).inverted() @ ob.matrix_world
            if ob.name.startswith('lid rim'):
                p = bl.verts(ob) * 1000
                lids(p)
                ob.data.vertices.foreach_set('co', (p * 0.001).astype('f').ravel())
            extras[ob] = m
            ob.parent = None
        if ob.name.startswith(('fore.', 'hind.')):
            ob.data.vertices.foreach_set('co', posed(ob).astype('f').ravel())
    body.data.vertices.foreach_set('co', (q * 0.001).astype('f').ravel())
    body.data.update()
    gait_v7.skeleton(arm)
    for ob, m in extras.items():
        ob.parent = arm
        ob.parent_type = 'BONE'
        ob.parent_bone = 'head'
        ob.matrix_parent_inverse = Matrix.Identity(4)
        ob.matrix_world = m
    reskin(body, q)
    collar_v7.band(body, arm)
    nose = bpy.data.objects['nose'].data.materials[0].node_tree
    bs = nose.nodes['Principled BSDF'].inputs['Base Color']
    tint = nose.nodes.new('ShaderNodeMixRGB')
    tint.inputs[0].default_value = 0.24
    tint.inputs[2].default_value = (0.73, 0.61, 0.56, 1)
    nose.links.new(bs.links[0].from_socket, tint.inputs[1])
    nose.links.new(tint.outputs[0], bs)
    for name in face_v5.EYES:
        iris(name, OUT / 'textures', False)
    for tile in ('head', 'body', 'neck'):
        img = bpy.data.images.load(str(OUT / f'textures/{tile}.png'))
        img.pack()
        bpy.data.node_groups['EmmaAlbedo'].nodes[tile].image = img
    for side in ('L', 'R'):
        attr = bpy.data.objects['fur_hind.' + side].data.attributes['sock'].data
        rgb = np.empty((len(attr), 4), 'f')
        attr.foreach_get('color', rgb.ravel())
        rgb[:, :3] += 0.73 * np.maximum(0, [0.63, 0.58, 0.51] - rgb[:, :3])
        attr.foreach_set('color', rgb.ravel())
    # The old inner-ear flyaways sit outside the extended pinna.
    bpy.data.objects.remove(bpy.data.objects['fur_eartuft'], do_unlink=True)
    shrink = body.data.attributes['fur_shrink']
    values = np.empty(len(q), 'f')
    shrink.data.foreach_get('value', values)
    shrink.data.foreach_set('value', np.minimum(values, 0.0015))
    for ob in bpy.data.objects:
        if ob.type != 'CURVES' or not ob.modifiers:
            continue
        layer = ob.name.removeprefix('fur_')
        if layer in ('coat', 'undercoat', 'face', 'ruff', 'tail'):
            coat_v7.plant(body, ob, saved, q, layer)
            continue
        co = np.load(CACHE / f'{ob.name}.npy')
        if ob.data.surface == body:
            for j in range(0, len(co), 65000):
                p = co[j : j + 65000]
                root = p[:, 0].copy()
                new = fit(root, H)
                # Rotate the strand tangent along with the neutralized skull.
                f = ramp(root[:, 2], 190, 259) * ramp(root[:, 1], -54, -131)
                d = p - root[:, None]
                d += ((d @ H[:3, :3]) - d) * f[:, None, None]
                p[:] = new[:, None] + d
        ob.data.attributes['position'].data.foreach_set('vector', (co * 0.001).ravel())
