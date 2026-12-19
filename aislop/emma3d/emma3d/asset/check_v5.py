"""Check actual paw positions in the packaged v5–v7 GLB, independently of the Blender rig.

Run with env/run base python -m emma3d.asset.check_v5. This reads only the tightly
packed, uncompressed accessors and baked animation tracks emitted by export_v5.
"""

import argparse
import json
import struct
from functools import cache
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

from emma3d.asset.footfalls_v7 import BEATS, PERIOD, STRIDE

OUT = Path(__file__).resolve().parents[2] / 'data/out'
PHASE = {'fore.L': 0.0, 'fore.R': 0.5, 'hind.L': 0.20, 'hind.R': 0.70}


def load(version):
    with (OUT / f'asset_{version}/final/emma_rigged_{version}.glb').open('rb') as stream:
        magic, format_version, _ = struct.unpack('<4sII', stream.read(12))
        assert magic == b'glTF' and format_version == 2
        size, kind = struct.unpack('<I4s', stream.read(8))
        assert kind == b'JSON'
        gltf = json.loads(stream.read(size))
        size, kind = struct.unpack('<I4s', stream.read(8))
        assert kind == b'BIN\0'
        data = stream.read(size)

    def read(index):
        a = gltf['accessors'][index]
        view = gltf['bufferViews'][a['bufferView']]
        assert 'byteStride' not in view and 'sparse' not in a and not a.get('normalized')
        dtype = {5126: '<f4', 5121: 'u1', 5123: '<u2', 5125: '<u4'}[a['componentType']]
        offset = view.get('byteOffset', 0) + a.get('byteOffset', 0)
        width = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[a['type']]
        return np.frombuffer(data, dtype, a['count'] * width, offset).reshape(-1, width)

    return gltf, read


def evaluate(gltf, read, clip, v6, v7=False):
    count = 81 if clip == 'walk' and v6 else 27
    if v7:
        count = PERIOD if clip == 'stride' else PERIOD * 2
    distance = STRIDE * count / PERIOD if v7 else 300 * count / 27
    times = np.arange(count + 1) / 30
    animation = next(a for a in gltf['animations'] if a['name'] == clip)
    nodes = gltf['nodes']
    parents = {child: i for i, n in enumerate(nodes) for child in n.get('children', [])}
    tracks = {}
    for channel in animation['channels']:
        sampler = animation['samplers'][channel['sampler']]
        target = channel['target']
        time = read(sampler['input']).ravel()
        values = read(sampler['output'])
        if len(time) == 2:
            np.testing.assert_allclose(time, times[[0, -1]])
            np.testing.assert_allclose(values[0], values[1], atol=1e-6)
            values = values[0]
        else:
            np.testing.assert_allclose(time, times)
        tracks[target['node'], target['path']] = values

    @cache
    def world(i):
        def prop(key, default):
            return np.broadcast_to(tracks.get((i, key), nodes[i].get(key, default)), (len(times), len(default)))

        assert 'matrix' not in nodes[i]
        m = np.tile(np.eye(4), (len(times), 1, 1))
        m[:, :3, 3] = prop('translation', [0, 0, 0])
        rot = Rotation.from_quat(prop('rotation', [0, 0, 0, 1])).as_matrix()
        m[:, :3, :3] = rot * prop('scale', [1, 1, 1])[:, None, :]
        return world(parents[i]) @ m if i in parents else m

    def deform(node, group=None):
        skin = gltf['skins'][node['skin']]
        inv = read(skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
        joints = np.stack([world(i) for i in skin['joints']], 1) @ inv
        parts = []
        for primitive in gltf['meshes'][node['mesh']]['primitives']:
            a = primitive['attributes']
            p = read(a['POSITION'])
            indices = read(a['JOINTS_0'])
            weights = read(a['WEIGHTS_0'])
            if group:
                bone = next(k for k, i in enumerate(skin['joints']) if nodes[i]['name'] == group)
                mask = np.any((indices == bone) & (weights > 0.7), axis=1)
                if not mask.any():
                    continue
                p, indices, weights = p[mask], indices[mask], weights[mask]
            # Bound memory for the longer walk by accumulating one influence at a time.
            points = np.zeros((len(times), len(p), 3))
            for index, w in zip(indices.T, weights.T):
                matrix = joints[:, index, :3, :]
                points += (np.einsum('tnij,nj->tni', matrix[:, :, :, :3], p) + matrix[:, :, :, 3]) * w[
                    None, :, None
                ]
            parts.append(points * 1000)
        return np.concatenate(parts, axis=1)

    legs = {n['name']: n for n in nodes if n.get('name') in PHASE}
    assert legs.keys() == PHASE.keys()
    footprints = {}
    for name, node in legs.items():
        p = deform(node)
        check(clip, name, p, v7)
        if v7:
            onset = BEATS[name][0]
            pads = p[onset, :, 1] < 0.1
            footprints[name] = p[onset, pads].mean(0)
    if v7:
        for side in ('L', 'R'):
            gap = footprints['hind.' + side] - footprints['fore.' + side]
            if side == 'L':
                gap[2] += STRIDE
            print(clip, side, 'hind minus fore footprint (mm)', gap.round(2))
            assert np.linalg.norm(gap) < 9
        assert {n['name'] for n in nodes if 'name' in n} >= {'blade.L', 'blade.R', 'collar', 'head'}
        for n in ('head', 'pelvis', 'blade.L', 'blade.R', 'ear.L', 'ear.R'):
            node = next(i for i, b in enumerate(nodes) if b.get('name') == n)
            traj = world(node).copy()
            if clip != 'walk':
                traj[:, 2, 3] -= np.linspace(0, distance * 0.001, len(times))
            np.testing.assert_allclose(traj[0], traj[-1], atol=1e-5)
            assert np.ptp(traj[:, 2, 3]) > 0.025 if n.startswith('blade') else np.ptp(traj[:, 1, 3]) > 0.003

    # Track skin at the end of the plume. A seamless loop should still vary
    # between adjacent strides. Compare the same paw phase across strides.
    body = next(n for n in nodes if n.get('name') == 'emma_rest')
    tip = deform(body, 'tail_07')
    if clip != 'walk':
        tip[:, :, 2] -= np.linspace(0, distance, len(tip))[:, None]
    np.testing.assert_allclose(tip[0], tip[-1], atol=0.1)
    assert tip[:, :, 1].min() > 0
    sweep = tip.mean(axis=1)
    span = np.ptp(sweep, axis=0)
    print(f'{clip} tail tip   side range {span[0]:.1f} mm   vertical range {span[1]:.1f} mm')
    if count in (54, 81):
        assert np.ptp(sweep[::27, :], axis=0).max() > 10


def check(clip, name, points, v7=False):
    # glTF is Y-up. Compare in a single frame where a planted paw stays still.
    count = len(points) - 1
    distance = STRIDE * count / PERIOD if v7 else 300 * count / 27
    if clip == 'walk':
        points[:, :, 2] += np.linspace(0, distance, count + 1)[:, None]
    delta = points[-1] - points[0]
    np.testing.assert_allclose(delta - [0, 0, distance], 0, atol=0.1)
    height = points[:, :, 1].min(axis=1)
    pads = points[:, :, 1].min(axis=0) < 0.1
    assert pads.sum() >= 60 and height.min() > -0.1 and height.max() > 22, (name, height)
    if v7:
        onset, duration = BEATS[name]
        age = (np.arange(count) - onset) % PERIOD
        contact = age < duration
        np.testing.assert_array_equal(height[:-1] < 0.1, age <= duration)
    else:
        phase = (np.arange(count) % 27 / 27 + PHASE[name]) % 1
        contact = phase + 1 / 27 <= 0.61
    assert np.abs(height[:-1][contact]).max() < 0.1
    slip = np.linalg.norm(np.diff(points[:, pads], axis=0)[contact], axis=-1).max()
    assert slip < 0.1
    print(f'{clip} {name}   min height {height.min():.4f} mm   max planted step {slip:.4f} mm')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--v6', action='store_true')
    ap.add_argument('--v7', action='store_true')
    args = ap.parse_args()
    model, accessor = load('v7' if args.v7 else ('v6' if args.v6 else 'v5'))
    for action in ('walk', 'stride', 'crossing') if args.v7 else ('walk', 'stride'):
        evaluate(model, accessor, action, args.v6, args.v7)
