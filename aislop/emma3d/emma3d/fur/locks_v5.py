"""Comb v4 strands in small shared locks. Preserve the root UVs and the rig's surface attachment."""

import bpy
import numpy as np

from emma3d.asset import fit_v6
from emma3d.asset.face_v5 import ramp, soften
from emma3d.asset.legs_v5 import body_warp
from emma3d.fur import groom


def comb(points, layer, rng, v6=False):
    roots = points[:, 0].copy()
    new = roots.copy()
    body_warp(new, v6)
    if layer in ('face', 'whiskers', 'eartuft', 'ruff'):
        soften(new)
    points += (new - roots)[:, None]
    x, y, z = roots.T
    k = points.shape[1]
    t = np.linspace(0, 1, k, dtype='f')[None, :, None]
    keep = np.ones(len(points), bool)
    if layer in ('coat', 'legs'):
        keep &= ~(((y < -24) & (z < 90)) | ((y >= 0) & (z < 62)))
    if layer in ('coat', 'tail', 'ruff', 'legs', 'face'):
        # Group by jittered tip coordinates so that roots remain independent.
        # Taper the ends toward the group centre and bend the lock as a unit.
        scale, wave = {
            'coat': (9, 2.8),
            'tail': (7, 2.4),
            'ruff': (8, 2.6),
            'legs': (4, 0.65),
            'face': (2.2, 0.25),
        }[layer]
        delta = points[:, -1] - points[:, 0]
        length = np.linalg.norm(delta, axis=1)
        strength = np.minimum(length / (scale * 3), 1)[:, None].astype('f')
        cell = (points[:, -1] + rng.normal(0, scale * 0.07, delta.shape)) / scale
        center = np.floor(cell + 0.5)
        phase = center @ np.array([[0.74, 3.7, 5.2], [1.6, 1.1, 4.2], [4, 1.9, 0.94]])
        curl = np.sin(phase)
        lift = (center - cell) * scale * 0.66 + wave * curl
        lift += rng.normal(0, 0.11 * scale, delta.shape)
        if layer == 'tail':
            lift += delta * 0.51
        if layer in ('coat', 'ruff'):
            # Loose longer hairs overlying a much denser undercoat.
            lift += delta * rng.uniform(-0.09, 0.17, (len(delta), 1))
            lift[:, 2] -= wave * 0.38
            lift[:, 0] += np.sign(x - 10) * ramp(abs(x - 10), 10, 42) * (6 if layer == 'ruff' else 3.2)
        if layer == 'coat':
            flank = ramp(z, 175, 115) * ramp(y, 36, 70) * ramp(y, 170, 119)
            lift[:, 2] -= flank * 16
            lift[:, 0] += np.sign(x) * flank * 6
        if layer == 'ruff':
            lift[:, 0] += ramp(x, -12, -32) * ramp(y, -138, -173) * 11
        if v6:
            if layer == 'tail':
                lift = 0.46 * lift + 0.08 * delta
            else:
                lift *= 0.26 if layer == 'face' else 0.42
            wave *= 0.48
        points += (strength * lift).astype('f')[:, None] * t**1.68
        points += (strength * np.cos(phase) * wave * 0.58).astype('f')[:, None] * np.sin(2 * np.pi * t) * t
    if v6:
        fit_v6.trim(points, layer)
    return keep


def style(face_only, v6=False):
    rng = np.random.default_rng(491)
    for layer in ('face', 'ruff', 'whiskers', 'eartuft', 'coat', 'legs', 'tail'):
        if face_only and layer in ('coat', 'legs', 'tail'):
            continue
        ob = bpy.data.objects['fur_' + layer]
        if layer == 'tail':
            for node in ob.modifiers[0].node_group.nodes:
                if node.type == 'MATH' and node.operation in ('SUBTRACT', 'ADD'):
                    node.inputs[1].default_value = 0.024
        d = ob.data
        n, k = len(d.curves), len(d.points) // len(d.curves)
        p = np.empty((n, k, 3), 'f')
        d.attributes['position'].data.foreach_get('vector', p.ravel())
        p *= 1000
        keep = np.empty(n, bool)
        for i in range(0, n, 100000):
            keep[i : i + 100000] = comb(p[i : i + 100000], layer, rng, v6)
        p *= 0.001
        if keep.all():
            d.attributes['position'].data.foreach_set('vector', p.ravel())
        else:
            uv = np.empty((n, 2), 'f')
            rad = np.empty((n, k), 'f')
            d.attributes['surface_uv_coordinate'].data.foreach_get('vector', uv.ravel())
            d.attributes['radius'].data.foreach_get('value', rad.ravel())
            obj = groom.hair_object_children('transfer', p[keep], rad[keep], uv[keep], d.surface, 'UVMap')
            obj.data.materials.append(d.materials[0])
            ob.data = obj.data
            bpy.data.objects.remove(obj)
            bpy.data.hair_curves.remove(d)
            ob.data.name = ob.name
        print(layer, int(keep.sum()), flush=True)
