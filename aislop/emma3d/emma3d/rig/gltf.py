"""Minimal skinned glTF 2.0 (.glb) writer: one mesh, one skin, the joint tree. Rig frame z-up -> glTF y-up."""
from __future__ import annotations

import json
import struct

import numpy as np
from scipy.spatial.transform import Rotation

ZUP_TO_YUP = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]], np.float64)


def write_glb(path, rig, name='Emma', top_k=4, animations=None):
    """animations: {name: [(time_s, R (35,3,3) local rotations[, root offset (3,) in the rig frame]), ...]}, written as
    glTF rotation channels (+ a root translation channel when offsets are given). Blender imports each as an action."""
    v = rig.verts.detach().cpu().numpy().astype(np.float64)
    f = rig.faces.detach().cpu().numpy().astype(np.uint32)
    W = rig.weights.detach().cpu().numpy()
    J = rig.J.detach().cpu().numpy().astype(np.float64)
    Rb = rig.R_bind.detach().cpu().numpy().astype(np.float64)
    Mg = rig.Mg.detach().cpu().numpy().astype(np.float64)
    BW = rig.bind_world.detach().cpu().numpy().astype(np.float64)
    C = ZUP_TO_YUP
    pos = (v @ C[:3, :3].T).astype(np.float32)
    from emma3d.rig.viz import vertex_normals
    import torch
    nrm = vertex_normals(torch.tensor(pos), torch.tensor(f.astype(np.int64))).numpy().astype(np.float32)
    idx = np.argsort(-W, 1)[:, :top_k]
    wt = np.take_along_axis(W, idx, 1)
    wt = (wt / wt.sum(1, keepdims=True)).astype(np.float32)
    joints = idx.astype(np.uint8)
    # glTF/Blender bones cannot carry scale: fold Mg's uniform scale into the joint offsets and use rigid bind matrices
    s = float(np.cbrt(np.linalg.det(Mg[:3, :3])))
    Q = Mg[:3, :3] / s
    BWr = BW.copy()
    BWr[:, :3, :3] /= s
    ibm = np.stack([np.linalg.inv(C @ b) for b in BWr]).astype(np.float32)
    ibm = np.ascontiguousarray(ibm.transpose(0, 2, 1))  # glTF matrices are column-major

    bin_ = bytearray()
    views, accs = [], []

    def add(arr, comp, typ, target=None, minmax=False):
        nonlocal bin_
        b = arr.tobytes()
        while len(bin_) % 4:
            bin_ += b'\0'
        views.append(dict(buffer=0, byteOffset=len(bin_), byteLength=len(b), **({'target': target} if target else {})))
        bin_ += b
        acc = dict(bufferView=len(views) - 1, componentType=comp, count=int(arr.shape[0]), type=typ)
        if minmax:
            acc['min'] = arr.min(0).tolist()
            acc['max'] = arr.max(0).tolist()
        accs.append(acc)
        return len(accs) - 1

    a_pos = add(pos, 5126, 'VEC3', 34962, True)
    a_nrm = add(nrm, 5126, 'VEC3', 34962)
    a_jnt = add(joints, 5121, 'VEC4', 34962)
    a_wt = add(wt, 5126, 'VEC4', 34962)
    a_idx = add(f.reshape(-1), 5125, 'SCALAR', 34963)
    a_ibm = add(ibm.reshape(-1, 16), 5126, 'MAT4')

    nj = len(rig.names)
    nodes = []
    jnode = lambda j: j
    for j in range(nj):
        p = rig.parents[j]
        if p >= 0:
            tr, rot = s * (J[j] - J[p]), Rb[j]
        else:  # root joint carries the model->frame placement and the z-up -> y-up change
            tr, rot = C[:3, :3] @ (s * Q @ J[j] + Mg[:3, 3]), C[:3, :3] @ Q @ Rb[j]
        q = Rotation.from_matrix(rot).as_quat()  # xyzw
        n = dict(name=rig.names[j], translation=tr.tolist(), rotation=q.tolist())
        ch = [jnode(c) for c in range(nj) if rig.parents[c] == j]
        if ch:
            n['children'] = ch
        nodes.append(n)
    mesh_node = len(nodes)
    nodes.append(dict(name=f'{name}_mesh', mesh=0, skin=0))
    meshes = [dict(name=f'{name}_mesh', primitives=[dict(attributes=dict(POSITION=a_pos, NORMAL=a_nrm, JOINTS_0=a_jnt,
                                                                          WEIGHTS_0=a_wt), indices=a_idx, mode=4)])]
    anims = []
    for an, keys in (animations or {}).items():
        times = np.array([k[0] for k in keys], np.float32)
        a_t = add(times, 5126, 'SCALAR', minmax=True)
        accs[a_t]['min'], accs[a_t]['max'] = [float(times.min())], [float(times.max())]
        samplers, channels = [], []
        for j in range(nj):
            rots = np.stack([k[1][j] for k in keys])
            if rig.parents[j] < 0:
                rots = np.einsum('ab,kbc->kac', C[:3, :3] @ Q, rots)
            qs = Rotation.from_matrix(rots).as_quat().astype(np.float32)
            for i in range(1, len(qs)):  # keep quaternion signs continuous for interpolation
                if np.dot(qs[i], qs[i - 1]) < 0:
                    qs[i] = -qs[i]
            a_q = add(qs, 5126, 'VEC4')
            samplers.append(dict(input=a_t, output=a_q, interpolation='LINEAR'))
            channels.append(dict(sampler=len(samplers) - 1, target=dict(node=jnode(j), path='rotation')))
        if any(len(k) > 2 for k in keys):  # (t, R, offset): root moved by offset (rig frame) -> translation channel
            root = rig.parents.index(-1)
            base = s * Q @ J[root] + Mg[:3, 3]
            trs = np.stack([C[:3, :3] @ (base + (k[2] if len(k) > 2 else 0)) for k in keys]).astype(np.float32)
            a_tr = add(trs, 5126, 'VEC3')
            samplers.append(dict(input=a_t, output=a_tr, interpolation='LINEAR'))
            channels.append(dict(sampler=len(samplers) - 1, target=dict(node=jnode(root), path='translation')))
        anims.append(dict(name=an, samplers=samplers, channels=channels))
    gl = dict(asset=dict(version='2.0', generator='emma3d.rig'), scene=0,
              scenes=[dict(nodes=[0, mesh_node])], nodes=nodes, meshes=meshes,  # node 0 = root joint
              skins=[dict(name=f'{name}_skin', joints=[jnode(j) for j in range(nj)], inverseBindMatrices=a_ibm,
                          skeleton=0)],
              accessors=accs, bufferViews=views, buffers=[dict(byteLength=len(bin_))])
    if anims:
        gl['animations'] = anims
    js = json.dumps(gl).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    while len(bin_) % 4:
        bin_ += b'\0'
    with open(path, 'wb') as fh:
        fh.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bin_)))
        fh.write(struct.pack('<II', len(js), 0x4E4F534A) + js)
        fh.write(struct.pack('<II', len(bin_), 0x004E4942) + bytes(bin_))
