"""Export the v5–v7 glTF companion for the browser. Sample the groom in the bind pose."""

import argparse
import json

import bpy
import numpy as np
from mathutils import Matrix
from mathutils.kdtree import KDTree

from emma3d.asset import albedo, bl, face_v5, gait_v5, package_v4
from emma3d.asset.refine_v5 import OUT, bind


def whiskers(arm):
    cv = bpy.data.objects['fur_whiskers'].data
    p = np.empty((len(cv.points), 3), 'f')
    cv.attributes['position'].data.foreach_get('vector', p.ravel())
    mat = face_v5.material('whiskers', (0.84, 0.81, 0.74))
    obs = []
    for path in p.reshape(len(cv.curves), -1, 3):
        ob = face_v5.tube('whisker', path * 1000, np.linspace(0.14, 0.024, len(path)), mat)
        bind(ob, arm)
        obs.append(ob)
    return obs


def tufts(body, arm, v7=False):
    """Tapered strips along the coat. Use the root UV and local bone weights, including on the tail."""
    rng = np.random.default_rng(120)
    me = body.data
    tree = KDTree(len(me.loops))
    for i, uv in enumerate(me.uv_layers['UVMap'].data):
        tree.insert((*uv.uv, 0), me.loops[i].vertex_index)
    tree.balance()
    xyz = np.array([v.co[:] for v in me.vertices])
    normals = np.array([v.normal[:] for v in me.vertices])
    positions, coords, roots = [], [], []
    layers = [('coat', 29000, 0.0015), ('ruff', 9200, 0.0011), ('tail', 7000, 0.0014)]
    fitted = 'fur_undercoat' in bpy.data.objects
    if fitted:
        layers.append(('undercoat', 12600, 0.00125))
    for name, count, thickness in layers:
        cv = bpy.data.objects['fur_' + name].data
        n = len(cv.curves)
        p = np.empty((len(cv.points), 3), 'f')
        cv.attributes['position'].data.foreach_get('vector', p.ravel())
        uv = np.empty((n, 2), 'f')
        cv.attributes['surface_uv_coordinate'].data.foreach_get('vector', uv.ravel())
        j = rng.choice(n, count, replace=False)
        p = p.reshape(n, -1, 3)[j]
        uv = uv[j]
        ix = np.array([tree.find((*v, 0))[1] for v in uv])
        normal = normals[ix]
        direction = p[:, -1] - p[:, 0]
        width = np.cross(direction, normal)
        width /= np.maximum(np.linalg.norm(width, axis=1)[:, None], 0.001)
        width *= rng.uniform(0.35, 1, (count, 1)) * thickness
        start = xyz[ix] - 0.002 * normal
        # Only the last centimetre or two should break the silhouette.
        delta = p[:, -1] - xyz[ix]
        height = np.sum(normal * delta, axis=1)[:, None]
        along = delta - normal * height
        reach = 0.012 if fitted and name != 'tail' else 0.018
        along *= np.minimum(1, reach / np.maximum(0.00001, np.linalg.norm(along, axis=1)[:, None]))
        end = xyz[ix] + 0.8 * along + normal * np.clip(height + 0.002, 0.001, 0.009)
        if v7:
            # Fade the coarse strips into the surface. Reserve a longer
            # fringe for the tail, keeping the collar and ear edges clean.
            width *= 0.74
            reach = 0.013 if name == 'tail' else 0.007
            scale = np.minimum(1, reach / np.maximum(0.00001, np.linalg.norm(along, axis=1)[:, None]))
            end = xyz[ix] + along * scale + normal * np.clip(height * 0.65 + 0.0008, 0.0007, 0.0052)
        mid = 0.55 * end + 0.45 * start + 0.002 * normal
        strip = np.stack((start - width, start + width, mid - width * 0.7, mid + width * 0.7, end), 1)
        cutoff = 0.006 if name == 'undercoat' else 0.012
        keep = (np.linalg.norm(direction, axis=1) > cutoff) & (np.linalg.norm(end - start, axis=1) < 0.038)
        positions.append(strip[keep])
        coords.append(uv[keep])
        roots.append(ix[keep])
    ix = np.concatenate(roots)
    f = np.array([[0, 1, 2], [2, 1, 3], [2, 3, 4]])
    faces = (f[None] + 5 * np.arange(len(ix))[:, None, None]).reshape(-1, 3)
    ob = face_v5.mesh(
        'locks',
        np.concatenate(positions).reshape(-1, 3) * 1000,
        faces.tolist(),
        body.data.materials[0],
        np.repeat(np.concatenate(coords), 5, axis=0),
    )
    groups = [ob.vertex_groups.new(name=g.name) for g in body.vertex_groups]
    for i, v in enumerate(ix):
        for g in me.vertices[v].groups:
            if g.weight > 0.0001:
                groups[g.group].add(list(range(i * 5, i * 5 + 5)), g.weight, 'REPLACE')
    # Shade each strip like the coat beneath it.
    ob.data.normals_split_custom_set_from_vertices(np.repeat(normals[ix], 5, axis=0).tolist())
    ob.modifiers.new('armature', 'ARMATURE').object = arm
    return ob


def paw_normals(arm):
    """Pull smooth stand-space normals back through the skin matrices for the glTF shader."""
    gait_v5.set_action(arm, bpy.data.actions['stand'])
    dg = bpy.context.evaluated_depsgraph_get()
    for ob in bpy.data.objects:
        if not ob.name.startswith(('fore.', 'hind.')):
            continue
        bones = [arm.pose.bones[g.name] for g in ob.vertex_groups]
        rot = np.array([np.array(b.matrix @ b.bone.matrix_local.inverted())[:3, :3] for b in bones])
        weights = np.zeros((len(ob.data.vertices), len(bones)))
        for v in ob.data.vertices:
            for g in v.groups:
                weights[v.index, g.group] = g.weight
        deformed = ob.evaluated_get(dg).data
        normal = np.array([v.normal[:] for v in deformed.vertices])
        local = np.linalg.solve(np.einsum('ij,jkl->ikl', weights, rot), normal[..., None])[..., 0]
        local /= np.maximum(0.001, np.linalg.norm(local, axis=1)[:, None])
        ob.data.normals_split_custom_set_from_vertices(local.tolist())


def bake_socks(folder):
    """Transfer colour from the strand roots to the same UV coordinates on the exported limbs."""
    size = 256
    for name in ('fore.L', 'fore.R', 'hind.L', 'hind.R'):
        leg = bpy.data.objects[name]
        hair = bpy.data.objects['fur_' + name].data
        n = len(hair.curves)
        uv = np.empty((n, 2), 'f')
        rgb = np.empty((n, 4), 'f')
        hair.attributes['surface_uv_coordinate'].data.foreach_get('vector', uv.ravel())
        hair.attributes['sock'].data.foreach_get('color', rgb.ravel())
        x, y = (uv * size).astype(int).clip(0, size - 1).T
        pixels = np.zeros((size, size, 4))
        np.add.at(pixels, (y, x), rgb)
        # Smooth the sparse samples across the seam. Stop at the toe and shoulder boundaries.
        for _ in range(4):
            pixels = (np.roll(pixels, -1, 1) + 2 * pixels + np.roll(pixels, 1, 1)) * 0.25
            padded = np.pad(pixels, ((1, 1), (0, 0), (0, 0)), mode='edge')
            pixels = (padded[2:] + 2 * pixels + padded[:-2]) * 0.25
        colors = pixels[:, :, :3] / np.maximum(0.00001, pixels[:, :, 3:])
        colors[pixels[:, :, 3] < 0.00001] = [0.74, 0.725, 0.666]
        # Soft contact shadows at the toe creases and where the coat covers the elbow.
        z, u = np.mgrid[0:size, 0:size] / size
        toe = 16.5 * np.sin(2 * np.pi * u)
        creases = sum(np.exp(-(((toe - a) / 1.34) ** 2)) for a in [-9, 0, 9])
        occlusion = 1 - 0.3 * face_v5.ramp(z, 0.32, 0.72) - 0.23 * face_v5.ramp(z, 0.045, 0)
        occlusion -= 0.21 * creases * face_v5.ramp(z, 0.11, 0.055) * face_v5.ramp(abs(u - 0.5), 0.33, 0.42)
        mat = leg.data.materials[0].copy()
        mat.name = 'sock_' + name
        leg.data.materials[0] = mat
        face_v5.texture(mat, colors * occlusion[:, :, None], folder / f'{name}.png')


def export(v6=False, v7=False):
    version = 'v7' if v7 else ('v6' if v6 else 'v5')
    v6 = v6 or v7
    out = OUT.parent / f'asset_{version}'
    folder = out / 'final'
    bpy.ops.wm.open_mainfile(filepath=str(folder / f'emma_{version}.blend'))
    arm, body = (bpy.data.objects[n] for n in ['Emma_skin', 'emma_rest'])
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = False
    paw_normals(arm)
    arm.data.pose_position = 'REST'
    bpy.context.view_layer.update()
    if v6:
        bake_socks(out / 'textures')
    locks = tufts(body, arm, v7)
    whiskers(arm)
    iris = face_v5.iris
    if v7:
        from emma3d.asset.shape_v7 import iris

        # Preserve the softer leather tint in the simple web material.
        nt = bpy.data.objects['nose'].data.materials[0].node_tree
        mix = next(n for n in nt.nodes if n.type == 'MIX_RGB')
        tex = mix.inputs[1].links[0].from_node
        im = tex.image
        rgb = np.empty((im.size[1], im.size[0], 4), 'f')
        im.pixels.foreach_get(rgb.ravel())
        k = mix.inputs[0].default_value
        tinted = (1 - k) * rgb[:, :, :3] + k * np.array(mix.inputs[2].default_value[:3])
        mat = face_v5.material('nose leather', (0.6, 0.35, 0.31))
        face_v5.texture(mat, tinted, out / 'textures/nose_web.png')
        bpy.data.objects['nose'].data.materials[0] = mat
    for name in face_v5.EYES:
        iris(name, out / 'textures', True)
    for ob in list(bpy.data.objects):
        if ob.type == 'CURVES':
            bpy.data.objects.remove(ob)
    bpy.data.orphans_purge(do_recursive=True)
    if not v7:
        package_v4.rig_clips(arm)
    package_v4.stash(arm, list(bpy.data.actions))
    arm.data.pose_position = 'POSE'
    for b in arm.pose.bones:
        b.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action='DESELECT')
    for ob in bpy.data.objects:
        if ob.type != 'MESH' or ob.name.startswith('cornea_'):
            continue
        if ob == body or ob.parent == arm or ob.modifiers.get('armature'):
            ob.hide_set(False)
            ob.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    with albedo.gltf_materials(body), albedo.gltf_materials(locks):
        # Share the three tile materials.
        for i in range(3):
            locks.data.materials[i] = body.data.materials[i]
        bpy.ops.export_scene.gltf(
            filepath=str(folder / f'emma_rigged_{version}.glb'),
            use_selection=True,
            export_format='GLB',
            export_yup=True,
            export_apply=False,
            export_skins=True,
            export_animations=True,
            export_animation_mode='ACTIONS',
        )
    older = json.loads((OUT.parent / 'asset_v4/final/models.json').read_text())
    older[0]['file'] = '/data/out/asset_v4/final/emma_rigged_v4.glb'
    if v6 and (OUT / 'final/models.json').exists():
        older.insert(
            0,
            {
                'label': 'v5',
                'file': '/data/out/asset_v5/final/emma_rigged_v5.glb',
                'clip': 'idle',
                'note': 'Emma · previous coat and gait',
            },
        )
    latest = {
        'label': version,
        'file': f'emma_rigged_{version}.glb',
        'clip': 'idle',
        'note': 'Emma · idle and walk loop in place · stride moves forward · full groom in Blender',
    }
    if v7:
        older.insert(
            0,
            {
                'label': 'v6',
                'file': '/data/out/asset_v6/final/emma_rigged_v6.glb',
                'clip': 'idle',
                'note': 'Emma · v6',
            },
        )
        latest['note'] = 'Emma · walk loops in place · crossing travels two strides · full groom in Blender'
    (folder / 'models.json').write_text(json.dumps([latest] + older, indent=2) + '\n')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--v6', action='store_true')
    ap.add_argument('--v7', action='store_true')
    args = ap.parse_args(bl.args())
    export(args.v6, args.v7)
