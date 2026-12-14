"""Placement of the HEAD builder's head on the body, and a clean closed version of it (base venv; numpy/scipy/skimage).

The generated head is an open, double-walled shell with a handle (two boundary loops at the neck cut, genus 1), which no
bridge can stitch cleanly. Here it becomes a solid: its surface is voxelised (0.6 mm), sealed by the neck cut plane,
flood-filled, closed (kills tunnels), smoothed by one voxel and re-meshed by marching cubes -> a watertight genus-0
head with a flat cap on the cut plane (graft_head.py removes the cap and bridges the neck).

  env/run base python -m emma3d.asset.head_solid --head data/out/head/BEST [--mesh F] [--landmarks F] --out DIR
      [--scale-mult 1] [--pitch-deg 0] [--offset dx dy dz]
Writes head_solid.ply, head_placed.glb (the original head, placed in canonical metres, texture kept) and placement.json.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

GLB_TO_RAW = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)   # glTF y-up file -> z-up raw: raw = (x, -z, y)


def rot_x(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1.]])


def T(t):
    M = np.eye(4); M[:3, 3] = t
    return M


def S(s):
    return np.diag([s, s, s, 1.0])


def placement(L, scale_mult=1.0, pitch_deg=0.0, offset=(0, 0, 0)):
    """4x4 canonical <- head raw: the HEAD builder's to_body_canonical (scale, translation), then an optional nod and
    uniform rescale about the neck centre and an offset. Returns M, the extra part E (canonical -> canonical), cut plane."""
    tb = L['to_body_canonical']
    base = T(tb['translation_m']) @ S(tb['scale'])
    neck = np.array(L['neck_canonical_m']['center'])
    E = T(offset) @ T(neck) @ rot_x(np.radians(pitch_deg)) @ S(scale_mult) @ T(-neck)
    cp = L['cut_plane_canonical_m']
    p0 = E[:3, :3] @ np.array(cp['point']) + E[:3, 3]
    n = E[:3, :3] @ np.array(cp['normal_toward_body']); n /= np.linalg.norm(n)
    return E @ base, E, p0, n


def caps(V, F):
    """Fan triangles closing every boundary loop of (V, F) (the neck-cut rims of both walls of the shell)."""
    import networkx as nx
    import trimesh
    from trimesh.grouping import group_rows
    m = trimesh.Trimesh(V, F, process=False)
    e = m.edges_sorted
    b = e[group_rows(e, require_count=1)]
    G = nx.Graph(); G.add_edges_from(b.tolist())
    Vc, Fc = [], []
    for cyc in nx.cycle_basis(G):
        P = V[cyc]; c = P.mean(0)
        base = len(V) + len(Vc)
        Vc.append(c)
        Fc += [[base, cyc[i], cyc[(i + 1) % len(cyc)]] for i in range(len(cyc))]
    return np.array(Vc).reshape(-1, 3), np.array(Fc, int).reshape(-1, 3)


def solid(V, F, planes, h=0.0006, close=2, open_=0):
    """Openings are sealed by fan caps over every boundary loop; planes: [(point, normal toward the open side)] cut the
    solid off beyond the neck plane."""
    import trimesh
    Vc, Fc = caps(V, F)
    V, F = np.concatenate([V, Vc]), np.concatenate([F, Fc])
    from scipy import ndimage
    from skimage.measure import marching_cubes
    m = trimesh.Trimesh(V, F, process=False)
    lo, hi = V.min(0) - 8 * h, V.max(0) + 8 * h
    shape = np.ceil((hi - lo) / h).astype(int) + 1
    n_pts = int(min(4e6, m.area / (h / 2) ** 2))
    P, _ = trimesh.sample.sample_surface(m, n_pts, seed=0)
    occ = np.zeros(shape, bool)
    ijk = np.round((P - lo) / h).astype(int)
    occ[ijk[:, 0], ijk[:, 1], ijk[:, 2]] = True
    occ = ndimage.binary_dilation(occ, iterations=1)
    g = np.stack(np.meshgrid(*[lo[i] + h * np.arange(shape[i]) for i in range(3)], indexing='ij'), -1)
    inside = np.ones(shape, bool)
    for p0, n in planes:
        inside &= (g - p0) @ n <= -0.5 * h    # nothing beyond the neck plane
    fill = ndimage.binary_fill_holes(occ) & inside
    if close:
        fill = ndimage.binary_closing(fill, iterations=close) & inside
    if open_:                                 # drops whiskers and other sub-millimetre strands
        fill = ndimage.binary_opening(fill, iterations=open_)
    lab, k = ndimage.label(fill)
    if k > 1:
        fill = lab == (np.argmax(np.bincount(lab.ravel())[1:]) + 1)
    f = ndimage.gaussian_filter(fill.astype(np.float32), 1.0)
    vv, ff, _, _ = marching_cubes(f, 0.5)
    return vv * h + lo, ff[:, ::-1].copy()   # outward normals


def neck_surface(rest_npz, head_V, head_F, cut_p, cut_n, neck_c, neck_r, y_cut=-0.10, y_ring=-0.15, leg_z=0.065, h=0.001,
                 sigma=5.0, step=2, capsule_mult=1.35, chest_depth=0.045, throat=None, lm=None):
    """One smooth surface for head + neck + chest front, to replace the old head island (all faces in front of y_cut).
    Union of: the body (behind y_cut, so its cross-section there meets the old neck ring), a chest ellipsoid filling the
    old front slab under the head, a capsule from inside the chest to the head's neck centre (radius capsule_mult x
    the head's neck radius: a thick neck the ruff covers), and the closed head. Blurred by sigma voxels (a generous
    fillet), marching cubes every step voxels, clipped at y_cut -> an open mesh whose rim lies on the old neck ring."""
    import open3d as o3d
    import trimesh
    from scipy import ndimage
    from skimage.measure import marching_cubes
    z = np.load(rest_npz)
    RV, RF, RP, inR = z['V'], z['F'], z['part'], z['inR']   # rest triangles (canonical), part, graft region
    y_cut, leg_z = float(z['y_cut']), float(z['leg_z'])
    rm = trimesh.Trimesh(RV, RF, process=False)
    hv_ = np.unique(RF[RP == 1])
    front = RV[hv_]
    ring = RV[np.abs(RV[:, 1] - y_ring) < 0.004]
    ring = ring[ring[:, 2] > leg_z]
    lo = np.minimum(head_V.min(0), front.min(0)) - 0.015
    hi = np.maximum(head_V.max(0), front.max(0)) + 0.015
    hi[1] = y_cut + 0.015
    shape = np.ceil((hi - lo) / h).astype(int) + 1
    axes = [lo[i] + h * np.arange(shape[i]) for i in range(3)]
    G = np.stack(np.meshgrid(*axes, indexing='ij'), -1)
    sc = o3d.t.geometry.RaycastingScene()
    sc.add_triangles(o3d.core.Tensor(RV.astype(np.float32)), o3d.core.Tensor(np.asarray(rm.faces).astype(np.uint32)))
    body = sc.compute_occupancy(o3d.core.Tensor(G.reshape(-1, 3).astype(np.float32))).numpy().reshape(shape) > 0.5
    j = int(round((y_ring - lo[1]) / h))
    section = ndimage.binary_erosion(body[:, j, :], iterations=4)      # body cross-section at the cut, 4 mm in
    body &= (G[..., 1] >= y_ring) | (G[..., 2] < leg_z + 0.006)  # old head slab out; keep the forward leg
    rc = ring.mean(0); rh = (ring.max(0) - ring.min(0)) / 2
    # chest bulge, kept inside the ring's outline so the new surface leaves the old body right at the ring
    ell = (((G[..., 0] - rc[0]) / (0.85 * rh[0])) ** 2 + ((G[..., 1] - y_ring) / chest_depth) ** 2 +
           ((G[..., 2] - (rc[2] - 0.1 * rh[2])) / (0.8 * rh[2])) ** 2) <= 1
    ell &= (G[..., 1] <= y_ring + 0.01) & section[:, None, :]     # never wider than the body where it leaves it
    # the neck tube ends one radius behind the head's neck centre, so it never pokes through the face
    b = np.asarray(neck_c) + np.asarray(cut_n) * capsule_mult * neck_r
    a = np.array([rc[0], max(y_ring + 0.02, b[1] + 0.01), rc[2]])
    ab = b - a; t = np.clip(((G - a) @ ab) / (ab @ ab), 0, 1)
    cap = np.linalg.norm(G - (a + t[..., None] * ab), axis=-1) <= capsule_mult * neck_r
    if throat is not None:                     # under-jaw fill: chest (low) -> throat landmark
        a2 = np.array([rc[0], y_ring + 0.01, rc[2] - 0.35 * rh[2]]); ab2 = np.asarray(throat) - a2
        t2 = np.clip(((G - a2) @ ab2) / (ab2 @ ab2), 0, 1)
        cap |= np.linalg.norm(G - (a2 + t2[..., None] * ab2), axis=-1) <= 0.9 * neck_r
    hv, hf = solid(head_V, head_F, [(cut_p, cut_n)], h=h)
    hs = trimesh.Trimesh(hv, hf, process=True)
    sc2 = o3d.t.geometry.RaycastingScene()
    sc2.add_triangles(o3d.core.Tensor(hs.vertices.astype(np.float32)), o3d.core.Tensor(hs.faces.astype(np.uint32)))
    head = sc2.compute_occupancy(o3d.core.Tensor(G.reshape(-1, 3).astype(np.float32))).numpy().reshape(shape) > 0.5
    if lm is not None:
        # drop the generator's baked-in whisker strands / whisker-pad flaps (thin, below the ears); keep thin ears
        ear_z = min(lm['ear_base_left']['xyz'][2], lm['ear_base_right']['xyz'][2]) - 0.004
        opened = ndimage.binary_opening(head, iterations=2)
        lab, k = ndimage.label(opened)
        if k > 1:
            opened = lab == (np.argmax(np.bincount(lab.ravel())[1:]) + 1)
        head = opened | (head & (G[..., 2] > ear_z))
        # round cranium: an ellipsoid from the brow to behind the nape fills the flat back the shell cut left
        eye = (np.array(lm['eye_left']['xyz']) + np.array(lm['eye_right']['xyz'])) / 2
        nape, thr_ = np.array(lm['nape']['xyz']), np.array(lm['throat']['xyz'])
        ew = abs(lm['ear_base_left']['xyz'][0] - lm['ear_base_right']['xyz'][0])
        span = nape[1] - eye[1]                    # > 0: the nape is behind the eyes
        cc = np.array([eye[0], eye[1] + 0.9 * span, (nape[2] + thr_[2]) / 2])
        rr = np.array([0.42 * ew, 0.45 * span, 0.42 * (nape[2] - thr_[2])])   # front stays well behind the brow
        cap |= (((G - cc) / rr) ** 2).sum(-1) <= 1
    # generous fillet for body, chest, neck and cranium; the head keeps its detail (1 voxel of smoothing only)
    f = np.maximum(ndimage.gaussian_filter((body | ell | cap).astype(np.float32), sigma),
                   ndimage.gaussian_filter(head.astype(np.float32), 1.0))
    f = ndimage.gaussian_filter(f, 1.0)          # soften the crease where the head meets the neck fillet
    f[:, -1, :] = 0
    vv, ff, _, _ = marching_cubes(f, 0.5, step_size=step)
    vv = vv * h + lo
    ff = ff[:, ::-1]
    # keep everything in front of y_cut (5 cm behind the old neck ring) above the leg tops: graft_head removes the same
    # region from the body. There the union is the old body alone (blurred by ~1 mm), so the two rims coincide.
    cen = vv[ff].mean(1).astype(np.float32)
    cp = sc.compute_closest_points(o3d.core.Tensor(cen))
    near = inR[cp['primitive_ids'].numpy()]
    off = np.linalg.norm(cp['points'].numpy() - cen, axis=1) > 0.004
    keep = near | (off & (cen[:, 1] < y_cut))
    m = trimesh.Trimesh(vv, ff[keep], process=True)
    m = max(m.split(only_watertight=False), key=lambda x: len(x.faces))
    return m, dict(ring_centroid=rc.round(4).tolist(), ring_half=rh.round(4).tolist(), grid=shape.tolist(),
                   y_cut=y_cut, leg_z=leg_z)


def main():
    import trimesh
    ap = argparse.ArgumentParser()
    ap.add_argument('--head', default='data/out/head/BEST')
    ap.add_argument('--mesh', default=None)
    ap.add_argument('--landmarks', default=None)
    ap.add_argument('--out', required=True)
    ap.add_argument('--scale-mult', type=float, default=1.0)
    ap.add_argument('--pitch-deg', type=float, default=0.0)
    ap.add_argument('--offset', type=float, nargs=3, default=(0.0, 0.0, 0.0))
    ap.add_argument('--neck-mult', type=float, default=1.35, help='neck capsule radius / head neck radius')
    ap.add_argument('--eyes', default=None, help="PAINT's eyes.json (default: next to --mesh)")
    a = ap.parse_args()
    hd, out = Path(a.head), Path(a.out); out.mkdir(parents=True, exist_ok=True)
    mesh_p = Path(a.mesh) if a.mesh else hd / 'head_mesh.glb'
    L = json.loads(Path(a.landmarks or hd / 'landmarks.json').read_text())
    M, E, p0, n = placement(L, a.scale_mult, a.pitch_deg, a.offset)
    planes = [(p0, n)]
    sc = trimesh.load(str(mesh_p), process=False)
    g = list(sc.geometry.values())[0] if hasattr(sc, 'geometry') else sc
    geo = trimesh.Trimesh(np.asarray(g.vertices), np.asarray(g.faces), process=True)   # weld UV-seam duplicates
    V = (np.asarray(geo.vertices) @ GLB_TO_RAW.T) @ M[:3, :3].T + M[:3, 3]
    neck = np.array(L['neck_canonical_m']['center']); neck = E[:3, :3] @ neck + E[:3, 3]
    nr = L['neck_canonical_m']['radius_est'] * a.scale_mult
    root = Path(__file__).resolve().parents[2]
    thr = E[:3, :3] @ np.array(L['landmarks_canonical_m']['throat']['xyz']) + E[:3, 3]
    lmE = {k: dict(v, xyz=(E[:3, :3] @ np.array(v['xyz']) + E[:3, 3]).tolist()) for k, v in L['landmarks_canonical_m'].items()}
    hm, ninfo = neck_surface(out / 'rest_parts.npz', V, np.asarray(geo.faces), p0, n, neck, nr,
                             capsule_mult=a.neck_mult, throat=thr, lm=lmE)
    hm.export(str(out / 'head_neck.ply'))
    Vg = (np.asarray(g.vertices) @ GLB_TO_RAW.T) @ M[:3, :3].T + M[:3, 3]
    placed = g.copy(); placed.vertices = Vg @ np.linalg.inv(GLB_TO_RAW).T     # back to y-up on disk, canonical metres
    placed.export(str(out / 'head_placed.glb'))
    lm = {}
    for k, v in L['landmarks_canonical_m'].items():
        lm[k] = dict(v, xyz=(E[:3, :3] @ np.array(v['xyz']) + E[:3, 3]).round(5).tolist(),
                     **({'radius': round(v['radius'] * a.scale_mult, 5)} if 'radius' in v else {}))
    eyes = {}
    ej = Path(a.eyes) if a.eyes else mesh_p.parent / 'eyes.json'
    if ej.exists():                               # PAINT's eye centres on the (fitted) head mesh, head raw frame
        J = json.loads(ej.read_text())
        for k in ('eye_left', 'eye_right'):
            if k in J and 'mesh_centre_raw' in J[k]:
                c = M[:3, :3] @ np.array(J[k]['mesh_centre_raw']) + M[:3, 3]
                eyes[k] = dict(xyz=c.round(5).tolist(), radius=round(float(J[k]['mesh_radius_raw'] * np.cbrt(abs(np.linalg.det(M[:3, :3])))), 6),
                               iris_hex=J[k].get('iris_hex_lit'), pupil=J[k].get('pupil'), source=str(ej))
    info = dict(mesh=str(mesh_p), eyes=eyes, matrix_canonical_from_head_raw=M.round(8).tolist(), extra=E.round(8).tolist(),
                cut_point=p0.round(5).tolist(), cut_normal_toward_body=n.round(5).tolist(),
                seal_planes=[dict(point=p.round(5).tolist(), normal_out=q.round(5).tolist()) for p, q in planes], scale_mult=a.scale_mult,
                pitch_deg=a.pitch_deg, offset=list(a.offset), landmarks_canonical_m=lm,
                neck=ninfo, head_neck=dict(verts=len(hm.vertices), faces=len(hm.faces), euler=int(hm.euler_number),
                                           boundary_edges=int((np.bincount(hm.edges_unique_inverse) == 1).sum())))
    (out / 'placement.json').write_text(json.dumps(info, indent=1))
    print(json.dumps(info['head_neck']), json.dumps(ninfo))


if __name__ == '__main__':
    main()
