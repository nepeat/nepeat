"""Short undercoat on the exposed bib and the underside of the curved plume."""

import bpy
import numpy as np

from emma3d.asset.face_v5 import ramp
from emma3d.fur import groom


def unit(v):
    return v / np.maximum(0.00001, np.linalg.norm(v, axis=1, keepdims=True))


def grow(body):
    mesh = body.data
    p = np.array([v.co[:] for v in mesh.vertices]) * 1000
    x, y, z = p.T
    bib = ramp(y, -43, -77) * ramp(y, -212, -183) * ramp(z, 199, 157)
    belly = ramp(y, -32, 8) * ramp(y, 103, 60) * ramp(z, 147, 114)
    tail = ramp(y, 145, 178) * ramp(z, 118, 51)
    # A negative displacement along a folded normal at the old shoulder can
    # move skin out through the surface. Reduce that displacement locally.
    sink = mesh.attributes['fur_shrink']
    depth = np.empty(len(p), 'f')
    sink.data.foreach_get('value', depth)
    depth *= 1 - 0.83 * bib
    sink.data.foreach_set('value', depth)
    mesh.calc_loop_triangles()
    triangles = np.array([t.vertices[:] for t in mesh.loop_triangles])
    loops = np.array([t.loops[:] for t in mesh.loop_triangles])
    uv = np.array([q.uv[:] for q in mesh.uv_layers['UVMap'].data])
    rng = np.random.default_rng(606)
    n = 339000
    density = (bib + 1.1 * tail + 0.65 * belly)[triangles].mean(1)
    j, w, _ = groom.sample_bary(p, triangles, density, n, rng)
    root = np.einsum('nk,nkj->nj', w, p[triangles[j]])
    coords = np.einsum('nk,nkj->nj', w, uv[loops[j]])
    x, y, z = root.T
    # The original rest tail points downwards, curving back over the last 5 cm.
    tip = ramp(y, 161, 201) * ramp(z, 83, 15)
    distal = y > 136
    normal = unit(np.stack((x - 4, np.minimum(y + 129, 0), np.minimum(z - 158, 0)), axis=1))
    normal[distal] = unit(np.stack((x - (6 + 24 * tip), y - 169 - 39 * tip, 2.1 * (z - 7) * tip), axis=1))[distal]
    direction = np.stack((0.26 * np.sign(x), 0.51 * (y > -140) - 0.24, -np.ones(n)), axis=1)
    direction[distal] = np.stack((0.39 * tip, 0.31 + 0.64 * tip, -1 + 0.91 * tip), axis=1)[distal]
    direction = unit(direction - normal * np.sum(normal * direction, axis=1, keepdims=True))
    length = rng.uniform(11, 21, n) * (1 + 0.13 * tip)
    # Taper both at the root and on the edge of each patch.
    length *= np.where(distal, 0.88, 0.68 + 0.15 * ramp(y, -155, -105))
    length *= 1 - 0.35 * ramp(y, -18, 24) * ramp(y, 104, 60)
    length *= np.minimum(1, 1.5 * np.sqrt(density[j]))
    t = np.linspace(0, 1, 5)[None, :, None]
    spread = rng.normal(0, 0.11, root.shape)
    paths = root[:, None, :] + length[:, None, None] * t * (
        direction[:, None, :] + spread[:, None, :] + (0.86 - 0.31 * t) * normal[:, None, :]
    )
    radii = np.tile(np.linspace(0.000037, 0.000005, 5), (n, 1))
    ob = groom.hair_object_children('fur_undercoat', paths * 0.001, radii, coords, body, 'UVMap')
    ob.modifiers.new('groom', 'NODES').node_group = groom.deform_tree('fur_undercoat')
    ob.data.materials.append(bpy.data.objects['fur_coat'].data.materials[0])
