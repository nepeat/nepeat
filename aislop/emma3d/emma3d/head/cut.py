"""Cut the head + neck off a generated whole-cat asset with the neck plane from landmarks_rawframe.json.

Keeps Gaussians / mesh faces on the head side of the plane through neck.center + offset*axis (normal = axis_toward_body).
Writes splat.ply (same TRELLIS ply convention), mesh.glb (faces wholly on the head side, UVs and texture kept) and the
landmarks with the cut plane recorded.

  env/run base python -m emma3d.head.cut <run dir> <landmarks_rawframe.json> <out dir> [--offset 0.08]
"""
import argparse, json, shutil
from pathlib import Path
import numpy as np, trimesh
from plyfile import PlyData, PlyElement

T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('run'); ap.add_argument('landmarks'); ap.add_argument('out')
    ap.add_argument('--offset', type=float, default=0.08, help='plane shift toward the body from the neck centre (asset units)')
    ap.add_argument('--below-throat', type=float, default=0.05, help='keep only z >= throat z - this')
    a = ap.parse_args()
    run, out = Path(a.run), Path(a.out); out.mkdir(parents=True, exist_ok=True)
    L = json.loads(Path(a.landmarks).read_text())
    c, n = np.array(L['neck']['center']), np.array(L['neck']['axis_toward_body'])
    p0 = c + a.offset * n
    zmin = L['throat']['xyz'][2] - a.below_throat        # drop paws/floor fragments under the chin
    keep = lambda raw: ((raw - p0) @ n <= 0) & (raw[:, 2] >= zmin)
    ply = PlyData.read(str(run / 'splat.ply')); v = ply['vertex'].data
    raw = np.stack([v['x'], v['y'], v['z']], 1) @ T_UP                    # ply file is y-up: raw = file @ T
    k = keep(raw)
    PlyData([PlyElement.describe(v[k], 'vertex')]).write(str(out / 'splat.ply'))
    m = trimesh.load(str(run / 'mesh.glb'), force='mesh', process=False)
    vraw = np.asarray(m.vertices) @ T_UP.T                                 # glb is y-up: raw = file @ T.T
    fk = keep(vraw)[m.faces].all(1)
    m.update_faces(fk); m.remove_unreferenced_vertices()
    m.export(str(out / 'mesh.glb'))
    L['cut_plane'] = dict(point=[round(float(x), 5) for x in p0], normal_toward_body=[round(float(x), 5) for x in n],
                          offset=a.offset, z_min=round(float(zmin), 5), source_run=str(run))
    (out / 'landmarks_rawframe.json').write_text(json.dumps(L, indent=1))
    print(f'kept {k.sum()} / {len(k)} gaussians, {fk.sum()} / {len(fk)} faces')


if __name__ == '__main__':
    main()
