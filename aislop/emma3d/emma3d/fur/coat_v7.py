"""Generate short, layered fur on the actual standing surface. All coordinates in mm."""

import numpy as np

from emma3d.asset.face_v5 import ramp


def unit(v):
    return v / np.maximum(1e-8, np.linalg.norm(v, axis=1)[:, None])


def comb(p, n, layer, steps, rng):
    x, y, z = p.T
    side = np.tanh(x / 12)
    cheek = ramp(y, -123, -187) * ramp(z, 175, 237)
    a = abs(x)
    # Fur radiates from her nose, then sweeps back over the cheeks.
    outward = ramp(a, 4, 27)
    brow = ramp(z, 250, 277)
    flow = np.stack((side * (0.28 + 0.88 * cheek), 0.83 - 0.6 * cheek, -0.77 + cheek * (0.43 + 1.2 * brow)), 1)
    ear = ramp(a, 16, 34) * ramp(z, 283, 306) * ramp(y, -92, -162)
    flow += (np.stack((side * 0.61, 0.23 + 0 * y, 0.95 + 0 * z), 1) - flow) * ear[:, None]
    throat = ramp(y, -51, -127) * ramp(z, 249, 195)
    flow[:, 1] -= 0.89 * throat
    flow[:, 2] -= throat * 0.69
    flank = ramp(y, -22, 73) * ramp(z, 235, 145)
    flow[:, 2] -= flank * 0.85
    if layer == 'tail':
        flow = np.stack(
            (side * 0.23, np.ones_like(z), -0.20 - 0.85 * ramp(y, 253, 161) + 0.64 * ramp(y, 216, 305)), 1
        )
        length = 22 + 9 * ramp(y, 194, 285)
    elif layer == 'face':
        length = 2.8 + 4.2 * outward + 1.4 * ramp(z, 259, 224)
        orbit = np.hypot((a - 19.6) / 11.9, (z - 272) / 9.2)
        rim = ramp(orbit, 1, 1.56) * ramp(y, -161, -206) + ramp(y, -206, -161)
        length *= rim
        length *= 1 - 0.62 * ear
        length *= 1 - 0.73 * ramp(y, -213, -233) * ramp(z, 271, 252)
    elif layer == 'ruff':
        length = 14 - 2 * cheek + 5 * throat
        flow[:, 1] += 0.68 * cheek
        flow[:, 2] -= 0.34
    else:
        length = 19 + 5 * flank + 5 * ramp(z, 261, 166)
        if layer == 'undercoat':
            length *= 0.51
    # Fine shared deviations. Keep the whole flow field continuous across the old seams.
    phase = p @ np.array([[0.12, 0.28, 0.19], [0.27, -0.17, 0.34], [0.19, -0.23, 0.16]])
    flow += 0.14 * np.sin(phase) + rng.normal(0, 0.069, p.shape)
    tangent = unit(flow - n * np.sum(flow * n, 1)[:, None])
    length *= np.clip(rng.normal(1, 0.17, len(p)), 0.66, 1.52)
    t = np.linspace(0, 1, steps, dtype='f')[None, :, None]
    lift = (0.57 - 0.32 * t) * t
    if layer == 'undercoat':
        lift *= 1.48
    if layer == 'face':
        lift *= 0.83
    end = rng.normal(size=p.shape) * 0.047 + 0.05 * np.sin(phase * 2.8)
    delta = tangent[:, None] * t + n[:, None] * lift + end[:, None] * t * t
    return p[:, None] - 0.44 * n[:, None] + length[:, None, None] * delta


def plant(body, ob, saved, p, layer):
    d = ob.data
    n = len(d.curves)
    steps = len(d.points) // n
    rng = np.random.default_rng(1907 + len(layer))
    loops = saved['tri']
    idx = saved['idx'][loops]
    tri = p[idx]
    uv = saved['uv'][loops]
    a, b, c = tri.transpose(1, 0, 2)
    normals = np.cross(b - a, c - a)
    area = np.linalg.norm(normals, axis=1)
    x, y, z = tri.mean(1).T
    plume = np.zeros(len(p))
    tail = {g.index for g in body.vertex_groups if g.name.startswith('tail_')}
    for v in body.data.vertices:
        plume[v.index] = sum(g.weight for g in v.groups if g.group in tail)
    tail_part = ramp(plume[idx].mean(1), 0.1, 0.60)
    area *= tail_part if layer == 'tail' else (1 - tail_part)
    face = ramp(y, -114, -176) * ramp(z, 201, 238)
    ruff = ramp(y, -88, -159) * ramp(z, 149, 206) * ramp(z, 291, 254)
    open_face = ramp(y, -186, -216) * ramp(abs(x), 50, 19) * ramp(z, 204, 238)
    scale = {
        'tail': 1,
        'face': face,
        'ruff': ruff * (1 - open_face),
        'coat': (1 - face) * (1 - 0.6 * ruff),
        'undercoat': 1 - face,
    }[layer]
    area *= scale
    area /= area.sum()
    vnorm = unit(np.array([v.normal[:] for v in body.data.vertices]))
    co = np.empty((n, steps, 3), 'f')
    coords = np.empty((n, 2), 'f')
    for j in range(0, n, 70000):
        k = min(70000, n - j)
        sel = rng.choice(len(area), k, p=area)
        t, u = rng.random((2, k))
        t = np.sqrt(t)
        w = np.stack([1 - t, t * (1 - u), t * u], 1)

        def blend(a, w=w):
            return np.einsum('ij,ijk->ik', w, a)

        pos = blend(tri[sel])
        coords[j : j + k] = blend(uv[sel])
        normal = unit(blend(vnorm[idx[sel]]))
        co[j : j + k] = comb(pos, normal, layer, steps, rng)
    d.attributes['position'].data.foreach_set('vector', (co * 0.001).ravel())
    d.attributes['surface_uv_coordinate'].data.foreach_set('vector', coords.ravel())
    radius = 0.000028 if layer == 'face' else 0.000037
    d.attributes['radius'].data.foreach_set('value', np.tile(np.linspace(radius, 0.000004, steps, dtype='f'), n))
