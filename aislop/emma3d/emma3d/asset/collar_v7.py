"""Fit a removable striped band over the neck, as in the gallery and the entry footage."""

import numpy as np
from mathutils.bvhtree import BVHTree

from emma3d.asset import bl, face_v5


def band(body, arm):
    p = bl.verts(body) * 1000
    tree = BVHTree.FromPolygons(p, bl.tris(body), all_triangles=True)
    n = 128
    t = np.arange(n) * 2 * np.pi / n
    # Tilt the band up behind her ears. Sample its radius on the fitted mesh.
    centre = np.array([0, -128, 233])
    up = np.array([0, 0.61, 0.7924])
    axis = np.array([0, -up[2], up[1]])
    directions = np.sin(t[:, None]) * [1, 0, 0] + np.cos(t[:, None]) * up
    sections = []
    for k in (-6, 0, 6):
        origin = centre + k * axis
        radius = []
        for d in directions:
            hit, _, _, dist = tree.ray_cast(origin + d * 103, -d, 100)
            radius.append(103 - dist if hit is not None else 54)
        r = np.array(radius)
        for _ in range(55):
            r = (np.roll(r, 1) + np.roll(r, -1) + 2 * r) * 0.25
        sections.append(r)
    colors = [
        (0.022, 0.02, 0.018),
        (0.235, 0.042, 0.038),
        (0.39, 0.22, 0.043),
        (0.045, 0.19, 0.114),
        (0.034, 0.115, 0.205),
        (0.039, 0.026, 0.08),
        (0.022, 0.02, 0.018),
    ]
    mats = [face_v5.material('webbing', np.array(c) * 0.57, 0.79) for c in colors]
    rings = []
    for h in np.linspace(-6, 6, len(mats) + 1):
        r = sections[1] + abs(h / 6) * (sections[0 if h < 0 else 2] - sections[1])
        rings.append(centre + h * axis + directions * (r[:, None] + 3.95))
    pts = np.concatenate(rings)
    quads = [
        (j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n, (j + 1) * n + i)
        for j in range(len(mats))
        for i in range(n)
    ]
    ob = face_v5.mesh('collar', pts, quads, mats[0])
    for m in mats[1:]:
        ob.data.materials.append(m)
    ob.data.polygons.foreach_set('material_index', np.repeat(np.arange(len(mats), dtype='i'), n))
    # Share the neck skin rather than rigidly parenting the band to her head.
    groups = {g.index: ob.vertex_groups.new(name=g.name) for g in body.vertex_groups if arm.data.bones.get(g.name)}
    weight = np.zeros((len(pts), len(body.vertex_groups)))
    for i, pt in enumerate(pts):
        _, _, face, _ = tree.find_nearest(pt)
        v = body.data.vertices[body.data.loop_triangles[face].vertices[0]]
        for g in v.groups:
            if g.group in groups:
                weight[i, g.group] = g.weight
    weight = weight.reshape(-1, n, weight.shape[1])
    for _ in range(21):
        weight = 0.25 * (np.roll(weight, -1, 1) + np.roll(weight, 1, 1) + 2 * weight)
    for i, w in enumerate(weight.reshape(len(pts), -1)):
        for j in np.flatnonzero(w > 1e-5):
            groups[j].add([i], float(w[j]), 'REPLACE')
    ob.modifiers.new('armature', 'ARMATURE').object = arm
    mod = ob.modifiers.new('woven edges', 'SOLIDIFY')
    mod.thickness = 0.0017
    mod.offset = 0
