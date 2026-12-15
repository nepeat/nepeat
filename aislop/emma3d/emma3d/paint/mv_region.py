"""The asset's head region as one mesh: every primitive of emma_rest.glb (body, head, neck tiles) cropped to the faces
in front of a plane --behind metres past the head_placement neck cut, with a map back to (primitive, vertex).

  env/run base python -m emma3d.paint.mv_region [--behind 0.03] [--rest data/out/asset/emma_rest.glb] --out GLB
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .mv_measure import A, T_UP


def region(rest, behind, zmin=0.105):
    import trimesh
    sc = trimesh.load(str(rest), process=False)
    hp = json.loads((A / 'head_placement.json').read_text())
    cp, cn = np.array(hp['cut_point']), np.array(hp['cut_normal_toward_body'])
    V, Fs, UV, src = [], [], [], []
    off = 0
    for gname, g in sc.geometry.items():
        v = np.asarray(g.vertices, np.float32) @ T_UP.T
        f = np.asarray(g.faces, np.int64)
        fc = v[f].mean(1)
        keep = (((fc - cp) @ cn) < behind) & (fc[:, 2] > zmin)          # no forelegs
        if not keep.any():
            continue
        f = f[keep]
        used = np.unique(f)
        remap = -np.ones(len(v), np.int64); remap[used] = np.arange(len(used)) + off
        V.append(v[used]); Fs.append(remap[f]); UV.append(np.asarray(g.visual.uv, np.float32)[used])
        src += [(gname, int(i)) for i in used]
        off += len(used)
    return np.concatenate(V), np.concatenate(Fs), np.concatenate(UV), src


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rest', default=str(A / 'emma_rest.glb'))
    ap.add_argument('--behind', type=float, default=0.06)
    ap.add_argument('--zmin', type=float, default=0.105)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    import trimesh
    V, F, UV, src = region(a.rest, a.behind, a.zmin)
    m = trimesh.Trimesh(V @ T_UP, F, process=False, visual=trimesh.visual.TextureVisuals(uv=UV))
    m.export(a.out)
    names = sorted({s[0] for s in src})
    np.savez_compressed(str(Path(a.out).with_suffix('.map.npz')), prim=np.array([names.index(s[0]) for s in src], np.int32),
                        vert=np.array([s[1] for s in src], np.int64), prim_names=np.array(names))
    print(len(V), len(F), names)


if __name__ == '__main__':
    main()
