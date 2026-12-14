"""Build Emma's rig for a target mesh and check it.

  env/run base python -m emma3d.rig.build [--mesh MESH] [--frame-json data/out/asset/asset_frame.json] [--out data/out/rig]

MESH (asset frame!): default the generated walk mesh (emma_rig.npz, what the pose fit uses). For the MESH track's
rest mesh pass data/out/asset/emma_rest_asset.glb with --frame-json (emma_rest.glb itself is already canonical).
Writes emma_rig.npz (Rig.save), emma_rig.glb (skinned), bone_map.md, weights_sheet.jpg, posetest_sheet.jpg, posetest.json.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch

from .fit_asset import load_asset_mesh
from .gltf import write_glb
from .rig import build
from .smal import SMAL_NAMES
from .viz import orbit_cam, render, weight_colors

ROOT = Path(__file__).resolve().parents[2]
D = np.deg2rad
# deltas in bone-local axes (close to the model axes: x nose, y animal's left, z up); +y rotation pitches nose down
POSE_TESTS = {
    'rest': {},
    'head_turn_left': {'neck': [0, 0, D(25)], 'head': [0, 0, D(25)]},
    'head_lift': {'neck': [0, D(-25), 0], 'head': [0, D(-20), 0]},
    'tail_curl': {f'tail_0{i}': [0, 0, D(18)] for i in range(1, 8)},
    'tail_raise': {'tail_01': [0, D(55), 0], **{f'tail_0{i}': [0, D(8), 0] for i in range(2, 8)}},
    'front_leg_swing': {'shoulder.L': [0, D(-40), 0], 'elbow.L': [0, D(20), 0]},
    'hind_leg_swing': {'hip.R': [0, D(-40), 0], 'knee.R': [0, D(25), 0]},
    'sit': {'root': [0, D(-40), 0], 'hip.L': [0, D(-45), 0], 'hip.R': [0, D(-45), 0],
            'knee.L': [0, D(100), 0], 'knee.R': [0, D(100), 0], 'hock.L': [0, D(-50), 0], 'hock.R': [0, D(-50), 0],
            'shoulder.L': [0, D(40), 0], 'shoulder.R': [0, D(40), 0], 'neck': [0, D(25), 0]},
}
VIEWS = {'left': (np.pi / 2, 0.15), 'front-left': (3 * np.pi / 4, 0.3), 'rear-right': (-np.pi / 4, 0.35)}


def signed_volume(v, f):
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    return float((a * torch.linalg.cross(b, c)).sum() / 6)


def edge_stretch(v0, v1, f):
    e = torch.cat([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    l0 = (v0[e[:, 0]] - v0[e[:, 1]]).norm(dim=1).clamp_min(1e-6)
    l1 = (v1[e[:, 0]] - v1[e[:, 1]]).norm(dim=1)
    r = l1 / l0
    return float(r.quantile(0.99)), float(r.max()), float((1 / r.clamp_min(1e-6)).quantile(0.99))


def label(img, text):
    img = img.copy()
    cv2.putText(img, text, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 2, cv2.LINE_AA)
    return img


def draw_bones(img, rig, V, K, jw=None):
    jw = rig.bind_world[:, :3, 3] if jw is None else jw
    jc = (V[:3, :3] @ jw.T).T + V[:3, 3]
    uv = (K @ jc.T).T
    uv = (uv[:, :2] / uv[:, 2:]).cpu().numpy()
    for j, p in enumerate(rig.parents):
        if p >= 0:
            cv2.line(img, tuple(int(x) for x in uv[p]), tuple(int(x) for x in uv[j]), (20, 20, 20), 2, cv2.LINE_AA)
    for j in range(len(uv)):
        cv2.circle(img, tuple(int(x) for x in uv[j]), 3, (255, 255, 255), -1)
    return img


def sheet(rig, out, res=384, tests=POSE_TESTS, fname='posetest'):
    centre = rig.verts.mean(0).cpu().numpy()
    r = 3.4 * float((rig.verts - rig.verts.mean(0)).norm(dim=1).max())
    rows, stats = [], {}
    vol0 = signed_volume(rig.verts, rig.faces)
    for name, deltas in tests.items():
        R = rig.with_deltas(deltas)
        with torch.no_grad():
            v = rig.skin(R)[0]
        st = edge_stretch(rig.verts, v, rig.faces)
        stats[name] = dict(volume_ratio=signed_volume(v, rig.faces) / vol0, edge_stretch_p99=st[0], edge_stretch_max=st[1],
                           edge_shrink_p99=st[2])
        tiles = []
        for vn, (yaw, pitch) in VIEWS.items():
            V, K = orbit_cam(yaw, pitch, r, centre, res=res)
            rgb, _ = render(v, rig.faces, V, K, res, res)
            tiles.append(label((rgb.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8), f'{name} / {vn}' if vn == 'left' else vn))
        rows.append(np.concatenate(tiles, 1))
    cv2.imwrite(str(out / f'{fname}_sheet.jpg'), cv2.cvtColor(np.concatenate(rows, 0), cv2.COLOR_RGB2BGR))
    (out / f'{fname}.json').write_text(json.dumps(stats, indent=1))
    tiles = []
    col = weight_colors(rig.weights)
    for vn, (yaw, pitch) in VIEWS.items():
        V, K = orbit_cam(yaw, pitch, r, centre, res=res)
        rgb, _ = render(rig.verts, rig.faces, V, K, res, res, colors=col)
        img = draw_bones((rgb.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8).copy(), rig, V, K)
        tiles.append(label(img, 'weights + bones / ' + vn))
    cv2.imwrite(str(out / 'weights_sheet.jpg'), cv2.cvtColor(np.concatenate(tiles, 1), cv2.COLOR_RGB2BGR))
    return stats


def bone_map(rig, out):
    lines = ['# Emma rig: bone names', '',
             'SMAL 35-joint tree (Zuffi et al. 2017, as used by AniMer+). ".L/.R" = the cat' + "'" + 's own left/right.',
             'Rotations in emma_rig.npz / poses.jsonl follow SMAL: R[j] is the local rotation of joint j; R[0] orients the body.', '',
             '## Frames inside the .npz (by design, not a bug)', '',
             '- J: rest joint positions of the fitted SMAL shape in the SMAL MODEL frame (x = nose, y = her left, z up; model units).',
             '  They are the bone offsets the forward kinematics uses: world joint matrix = Mg @ G(R), G_j = G_parent [R_j | J_j - J_parent].',
             '- joints_rig (= bind_world[:, :3, 3]), bind_world, verts: the rig frame named by "frame" (emma_rig_canonical: canonical,',
             '  metres, Z up, facing -Y; emma_rig: the asset z-up frame). Use joints_rig for joint positions next to the mesh.',
             '- Mg: model -> rig frame similarity (scale, rotation, translation). The .glb bakes all of this into joint nodes.', '',
             '| idx | bone | SMAL / AniMer+ name | parent |', '|---|---|---|---|']
    for j, n in enumerate(rig.names):
        p = rig.parents[j]
        lines.append(f'| {j} | {n} | {SMAL_NAMES[j]} | {rig.names[p] if p >= 0 else "-"} |')
    (out / 'bone_map.md').write_text('\n'.join(lines) + '\n')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', default=None)
    ap.add_argument('--fit', default=str(ROOT / 'data/out/rig/fit.npz'))
    ap.add_argument('--frame-json', default=None, help='4x4 asset->frame similarity under key "asset_to_canonical"')
    ap.add_argument('--out', default=str(ROOT / 'data/out/rig'))
    ap.add_argument('--no-head-rigid', action='store_true', help='keep the raw transferred head/jaw/ear weights')
    ap.add_argument('--name', default=None, help='default emma_rig, or emma_rig_canonical with --frame-json')
    a = ap.parse_args()
    a.name = a.name or ('emma_rig_canonical' if a.frame_json else 'emma_rig')
    mesh_path = a.mesh or str(ROOT / 'data/out/gen/BEST/walk/emma_walk_mesh.glb')
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    mesh, _ = load_asset_mesh(mesh_path)
    F, frame = None, 'asset_zup'
    if a.frame_json:
        F = np.array(json.loads(Path(a.frame_json).read_text())['asset_to_canonical'], np.float64)
        frame = 'canonical'
    rig, smal_v = build(a.fit, mesh.vertices, mesh.faces, frame_from_asset=F, frame=frame, head_rigid=not a.no_head_rigid)
    extra = dict(mesh=mesh_path, frame_from_asset=np.eye(4) if F is None else F, head_rigid=not a.no_head_rigid)
    if rig.head_share is not None:
        extra['head_share'] = rig.head_share.cpu().numpy().astype(np.float32)
    rig.save(out / f'{a.name}.npz', **extra)
    write_glb(out / f'{a.name}.glb', rig)
    bone_map(rig, out)
    stats = sheet(rig, out)
    print('mesh', mesh_path, 'verts', rig.verts.shape[0], 'frame', frame)
    for k, s in stats.items():
        print(f'{k:16s} vol {s["volume_ratio"]:.3f}  stretch p99 {s["edge_stretch_p99"]:.2f} max {s["edge_stretch_max"]:.2f}  shrink p99 {s["edge_shrink_p99"]:.2f}')


if __name__ == '__main__':
    main()
