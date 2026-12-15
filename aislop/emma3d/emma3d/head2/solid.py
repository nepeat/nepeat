"""Full-resolution head as a closed solid, from the decoder's own mesh (mesh_raw.ply, before to_glb decimates it).

  env/run trellis python -m emma3d.head2.solid <run dir> <candidate landmarks_rawframe.json> <out dir>
        [--voxel 0.0016] [--close 2] [--below 0.25] [--ahead 0.5]

Volumetric, so the result is watertight by construction:
  1. sample the WHOLE generated cat's surface densely into a voxel grid around the head (voxel ~0.01 interocular);
     dilate it <close> voxels so pinholes (open eye sockets, seams) cannot leak;
  2. the generated surface is a thin closed shell, open underneath (the generator never made her chest/underside): the
     head is a hood. Its lower rim (fold edges) is spanned by a thin membrane at the rim's interpolated height; the body
     side of the neck plane and z < z_min are walls; every other rim loop above (openings into the hood at the ears)
     gets a flat patch; the outside is flooded from the corner in front of the face and
     whatever it cannot reach is inside;
  3. erode <close> voxels back (a morphological closing: the outer surface returns to where the decoder put it), clear
     the body side of the plane (a flat cap at the neck), drop the collar/ruff sheet under the jaw (more than <below> IO
     under the chin and less than <ahead> IO behind it), keep the largest piece;
  4. marching cubes on the lightly blurred occupancy (sigma 1 voxel), 10 Taubin steps against voxel terraces (no
     shrinking), quadric decimation to --faces (the voxel mesh is over-tessellated; 300k faces keep the decoder's detail).
The surface is the OUTER FUR ENVELOPE (cheeks follow her fur); nothing is smoothed beyond the voxel blur.
Writes head_solid_raw.ply (raw frame: z up, nose -y, her left +x), splat.ply (Gaussians on the head side, TRELLIS ply
convention), landmarks_rawframe.json (candidate landmarks snapped to the new surface, shift recorded in IO) and solid.json.
"""
import argparse, json
from pathlib import Path
import numpy as np, trimesh
from scipy import ndimage as ndi
import scipy.sparse as sp, scipy.sparse.csgraph as cg
from scipy.spatial import cKDTree
from skimage.measure import marching_cubes
from plyfile import PlyData, PlyElement

T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('run'); ap.add_argument('landmarks'); ap.add_argument('out')
    ap.add_argument('--voxel', type=float, default=0.0016); ap.add_argument('--close', type=int, default=2)
    ap.add_argument('--cut-behind', type=float, default=None, help='new neck cut: IO behind the mid-eye point (default: keep the candidate plane)')
    ap.add_argument('--cut-tilt', type=float, default=30.0); ap.add_argument('--floor', type=float, default=1.15)
    ap.add_argument('--floor-slope', type=float, default=0.0)
    ap.add_argument('--floor-curve', type=float, default=0.0, help='floor rise toward the sides, IO per IO^2 of x')
    ap.add_argument('--floor-mode', choices=['ignore', 'open'], default='ignore', help='rays into the region under the floor: not counted (closes the underside down to the floor) or open')
    ap.add_argument('--faces', type=int, default=300000, help='quadric-decimate the marching-cubes mesh to this many faces (0: keep)')
    ap.add_argument('--inside', type=float, default=0.6, help='blocked fraction of the counted directions that makes a voxel inside')
    ap.add_argument('--below', type=float, default=0.25); ap.add_argument('--ahead', type=float, default=0.5)
    a = ap.parse_args(); run, out = Path(a.run), Path(a.out); out.mkdir(parents=True, exist_ok=True)
    L = json.loads(Path(a.landmarks).read_text()); cp = L['cut_plane']
    p0, n, zmin = np.array(cp['point']), np.array(cp['normal_toward_body']), cp['z_min']
    P = lambda k: np.array(L[k]['xyz']); io = np.linalg.norm(P('eye_left') - P('eye_right')); chin = P('chin')
    me = (P('eye_left') + P('eye_right')) / 2
    floor_slope = 0.0
    if a.cut_behind is not None:
        # a neck cut behind the whole cranium: plane normal tilted <cut_tilt> deg down from straight back, through the
        # point <cut_behind> IO behind and 0.3 IO below the mid-eye point; floor <floor> IO below the mid-eye point
        t = np.deg2rad(a.cut_tilt); n = np.array([0.0, np.cos(t), -np.sin(t)])
        p0 = me + io * np.array([0.0, a.cut_behind, -0.3]); zmin = me[2] - a.floor * io
        floor_slope = np.tan(np.deg2rad(a.floor_slope))      # the floor drops toward the back, like her throat line
        cp.update(point=[round(float(x), 5) for x in p0], normal_toward_body=[round(float(x), 5) for x in n], z_min=round(float(zmin), 5),
                  offset=0.0, rule=f'emma3d.head2.solid: {a.cut_behind} IO behind / 0.3 IO below mid-eye, normal {a.cut_tilt} deg down from +y; floor {a.floor} IO below mid-eye at the chin, dropping {a.floor_slope} deg toward the back, rising {a.floor_curve} IO per IO^2 to the sides (a trough); under the floor: {a.floor_mode}', floor_slope_deg=a.floor_slope, floor_curve=a.floor_curve, chin_y=round(float(chin[1]), 5))
    m = trimesh.load(str(run / 'mesh_raw.ply'), process=False)
    V = np.asarray(m.vertices, np.float64)
    hv = V[((V - p0) @ n <= 0) & (V[:, 2] >= zmin)]
    lo, hi = hv.min(0) - 12 * a.voxel, hv.max(0) + 12 * a.voxel
    lo[2] = min(lo[2], zmin - 4 * a.voxel - floor_slope * max(0.0, p0[1] + 1.5 * io - chin[1]))
    vs = a.voxel; shape = np.ceil((hi - lo) / vs).astype(int) + 1
    # 1. surface -> voxels (sample at ~1/3 voxel spacing, only inside the box)
    npts = int(m.area / (vs / 3) ** 2)
    pts = trimesh.sample.sample_surface(m, npts, seed=0)[0]; pts = np.concatenate([pts, V])
    ijk = np.floor((pts - lo) / vs).astype(int); ok = ((ijk >= 0) & (ijk < shape)).all(1); ijk = ijk[ok]
    shell = np.zeros(shape, bool); shell[ijk[:, 0], ijk[:, 1], ijk[:, 2]] = True
    shell_d = ndi.binary_dilation(shell, iterations=a.close)
    gx, gy, gz = [(lo[i] + vs * (np.arange(shape[i]) + 0.5)).astype(np.float32).reshape([-1 if q == i else 1 for q in range(3)]) for i in range(3)]
    sd = (gx - p0[0]) * n[0] + (gy - p0[1]) * n[1] + (gz - p0[2]) * n[2]     # > 0 on the body side
    zfloor = zmin - np.maximum(gy - chin[1], 0) * floor_slope + a.floor_curve * (gx - me[0]) ** 2 / io   # (X, Y, 1)
    # floor_curve: the floor rises toward the sides as a trough (a rounded jaw/throat underside, not a flat plate)
    head_side = (sd <= 0) & (gz >= zfloor)
    # 2. the generator's surface is a thin closed SHELL (two layers a voxel or two apart), open underneath (it never made
    #    her chest/underside) and slit at the ear bases, so there is no inside to flood. Decide inside by occlusion
    #    instead, a discrete generalised winding number: from each voxel march along ~70 lattice directions; a ray that
    #    meets the shell first counts as blocked, one that leaves the grid as open, one that first enters the body side
    #    of the neck plane is not counted (the body continues there). Inside = blocked fraction >= <inside> after a
    #    light blur of the fraction field.
    if a.floor_mode == 'open':
        body = (sd > 0) & ~shell_d                                         # not counted: the body side of the cut
        shell_d = shell_d & (gz >= zfloor)                                 # below the floor (paws, collar sheet) is open space
    else:
        body = ((sd > 0) | (gz < zfloor)) & ~shell_d                       # not counted: the body side and under the floor
    dirs = sorted({tuple(int(c) for c in np.array(v) // np.gcd.reduce(np.abs(v)))
                   for v in np.stack(np.meshgrid(*[np.arange(-2, 3)] * 3, indexing='ij'), -1).reshape(-1, 3) if np.any(v)})
    dirs = [d for d in dirs if min(abs(c) for c in d if c) == 1]
    blocked = np.zeros(shape, np.uint8); counted = np.zeros(shape, np.uint8)
    for d in dirs:
        ax = min((q for q in range(3) if d[q] != 0), key=lambda q: abs(d[q]))
        sb = np.moveaxis(shell_d, ax, 0); bb = np.moveaxis(body, ax, 0); dd = [d[q] for q in range(3) if q != ax]
        st = np.zeros(sb.shape, np.uint8)                 # 0 open, 1 blocked, 2 body
        prev = np.zeros(sb.shape[1:], np.uint8)
        for i in (range(sb.shape[0] - 1, -1, -1) if d[ax] > 0 else range(sb.shape[0])):
            sh = np.zeros_like(prev)                      # sh[u] = prev[u + dd]
            a0, b0 = max(0, -dd[0]), prev.shape[0] - max(0, dd[0]); a1, b1 = max(0, -dd[1]), prev.shape[1] - max(0, dd[1])
            if a0 < b0 and a1 < b1: sh[a0:b0, a1:b1] = prev[a0 + dd[0]:b0 + dd[0], a1 + dd[1]:b1 + dd[1]]
            cur = np.where(sb[i], 1, np.where(bb[i], 2, sh)).astype(np.uint8); st[i] = cur; prev = cur
        st = np.moveaxis(st, 0, ax); blocked += st == 1; counted += st != 2
    frac = ndi.gaussian_filter(blocked.astype(np.float32) / np.maximum(counted, 1), 1.5)
    # the hollow is the largest occluded pocket: occluded pockets OUTSIDE the shell (eye sockets, ear cups, under the
    # chin) are separate pieces once the shell is a wall, and stay outside
    lab, k = ndi.label(~shell_d & (frac >= a.inside)); sz = np.bincount(lab.ravel()); sz[0] = 0
    outside = ~(shell_d | (lab == sz.argmax()))
    info_rim = dict(directions=len(dirs), occluded_pockets_left_outside=int(k - 1))
    # 3. closing, cap, jaw sheet, largest piece
    solid = ndi.binary_erosion(~outside, iterations=a.close, border_value=1)
    jaw = (gz < chin[2] - a.below * io) & (gy < chin[1] + a.ahead * io)
    solid &= head_side & ~jaw
    nz = np.argwhere(solid); c0, c1 = np.maximum(nz.min(0) - 3, 0), nz.max(0) + 4    # crop to the head
    solid = solid[c0[0]:c1[0], c0[1]:c1[1], c0[2]:c1[2]]; lo = lo + c0 * vs
    lab, k = ndi.label(solid); sizes = np.bincount(lab.ravel()); sizes[0] = 0; solid = lab == sizes.argmax()
    solid = ndi.binary_fill_holes(solid)                                   # no sealed cavities inside
    info = dict(decoder_faces=len(m.faces), voxel_raw=vs, voxel_io=round(vs / io, 4), grid=shape.tolist(), close_voxels=a.close,
                pieces_dropped=int(k - 1), **info_rim)
    # 4. marching cubes
    f = ndi.gaussian_filter(np.pad(solid, 3).astype(np.float32), 1.0)
    verts, faces, _, _ = marching_cubes(f, 0.5)
    verts = (verts - 3 + 0.5) * vs + lo
    s = trimesh.Trimesh(verts, faces[:, ::-1], process=True)
    trimesh.smoothing.filter_taubin(s, lamb=0.5, nu=-0.53, iterations=10)  # voxel terraces off, volume kept
    if a.faces and len(s.faces) > a.faces:
        import open3d as o3d
        om = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(s.vertices), o3d.utility.Vector3iVector(s.faces))
        om = om.simplify_quadric_decimation(a.faces)
        s = trimesh.Trimesh(np.asarray(om.vertices), np.asarray(om.triangles), process=True)
        trimesh.repair.fix_winding(s)
    if s.volume < 0: s.invert()
    info.update(faces=len(s.faces), verts=len(s.vertices), watertight=bool(s.is_watertight), winding_consistent=bool(s.is_winding_consistent),
                volume_raw=round(float(s.volume), 6), euler=int(s.euler_number), pieces=len(s.split(only_watertight=False)))
    s.export(str(out / 'head_solid_raw.ply'))
    # neck ring = the cap on the cut plane: centre, radius, nape (top) and throat (bottom) on the midline
    dv = (s.vertices - p0) @ n; cap = s.vertices[np.abs(dv) < 0.75 * vs]
    if len(cap) > 20:
        ctr = cap.mean(0); mid = cap[np.abs(cap[:, 0] - me[0]) < 0.08 * io]
        L['neck'] = dict(center=[round(float(x), 5) for x in ctr], axis_toward_body=[round(float(x), 5) for x in n],
                         radius_est=round(float(np.linalg.norm(cap - ctr, axis=1).mean()), 5), rule='centroid of the flat cap on the cut plane (emma3d.head2.solid)')
        near = s.vertices[dv > -4 * vs]                                    # the cap and its rounded rim (smoothing rounds the edge)
        mid = near[np.abs(near[:, 0] - me[0]) < 0.15 * io]                 # midline extremes = top and bottom of the ring
        if len(mid):
            for key, q, word in (('nape', mid[np.argmax(mid[:, 2])], 'top'), ('throat', mid[np.argmin(mid[:, 2])], 'bottom')):
                q = q.copy(); q[0] = me[0]
                L[key] = dict(xyz=[round(float(x), 5) for x in q], rule=f'{word} of the cut ring near the midline, x set to the mid-eye x')
        info['cut_ring'] = dict(width_io=round(float(np.ptp(cap[:, 0]) / io), 3), height_io=round(float(np.ptp(cap[:, 2]) / io), 3), cap_points=int(len(cap)))
    smp = np.concatenate([s.vertices, trimesh.sample.sample_surface(s, 2000000, seed=0)[0]]); kd = cKDTree(smp)
    for key, v in L.items():
        if isinstance(v, dict) and 'xyz' in v and key not in ('nape', 'throat', 'neck'):
            d, i = kd.query(np.array(v['xyz'])); v['xyz_decimated'] = v['xyz']
            v['xyz'] = [round(float(x), 5) for x in smp[i]]; v['snap_shift_io'] = round(float(d / io), 4)
    L['cut_plane'].update(capped='flat cap on the cut plane (volumetric solid, emma3d.head2.solid)', source_run=str(run))
    (out / 'landmarks_rawframe.json').write_text(json.dumps(L, indent=1))
    ply = PlyData.read(str(run / 'splat.ply')); v = ply['vertex'].data
    raw = np.stack([v['x'], v['y'], v['z']], 1) @ T_UP
    keep = ((raw - p0) @ n <= 0) & (raw[:, 2] >= zmin)
    PlyData([PlyElement.describe(v[keep], 'vertex')]).write(str(out / 'splat.ply'))
    info['gaussians'] = int(keep.sum())
    (out / 'solid.json').write_text(json.dumps(info, indent=1)); print(json.dumps(info))


if __name__ == '__main__':
    main()
