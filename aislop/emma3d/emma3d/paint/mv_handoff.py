"""Hand the multi-view-fitted head to the graft (emma3d/asset/graft_head.sh) in the head agent's BEST format.

  env/run base python -m emma3d.paint.mv_handoff [--fit-dir D] [--uv GLB] [--albedo PNG] [--cand NAME] [--out DIR]

The fit runs in the candidate's raw frame scaled to metres (mv_score prep: p_fit = s * p_raw, no rotation or shift), so
the hand-off mesh is p_fit / s in that raw frame, glTF y-up, with the multi-photo paint's UVs and texture. landmarks.json
is the head agent's data/out/head2/BEST/landmarks.json (same generation run, same raw frame, same placement on the body)
with every landmark moved to where the fit put it; nape / throat / ear bases follow their nearest candidate vertex.
Then:  emma3d/asset/graft_head.sh WORK --head <out> -- --head-albedo <out>/albedo_head_v4_4k.png
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

from .mv_measure import H2, ROOT, T_UP
from .mv_paint import read_glb


def main():
    import trimesh
    from PIL import Image
    ap = argparse.ArgumentParser()
    ap.add_argument('--fit-dir', default=str(H2 / 'fit_full2'))
    ap.add_argument('--uv', default=str(H2 / 'head_v4b/head_v4b_uv.glb'))
    ap.add_argument('--albedo', default=str(H2 / 'head_v4b/albedo_head_v4b_4k.png'))
    ap.add_argument('--cand', default='trellis_A6_st_s1_full2')
    ap.add_argument('--eyes', default=str(H2 / 'eyes/eye_measure.json'), help='emma3d.paint.mv_eyes output')
    ap.add_argument('--best', default=str(ROOT / 'data/out/head2/BEST/landmarks.json'))
    ap.add_argument('--out', default=str(H2 / 'head_v4b'))
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    cd = H2 / 'cands' / a.cand
    s = json.loads((cd / 'prep.json').read_text())['scale_raw_to_m']
    fit = Path(a.fit_dir)
    V0 = np.asarray(trimesh.load(str(cd / 'head.glb'), force='mesh', process=False).vertices) @ T_UP.T
    V1 = np.asarray(trimesh.load(str(fit / 'head_fit.glb'), force='mesh', process=False).vertices) @ T_UP.T
    assert len(V0) == len(V1)
    Lc = json.loads((cd / 'landmarks.json').read_text())                  # candidate landmarks, fit frame
    Lf = json.loads((fit / 'landmarks_fit.json').read_text())['landmarks']
    moved = {}
    for k, p in Lc.items():
        if k in Lf:
            moved[k] = np.array(Lf[k]); continue
        i = int(np.argmin(np.linalg.norm(V0 - np.array(p), axis=1)))
        moved[k] = np.array(p) + (V1[i] - V0[i])
    # mesh: raw frame, glTF y-up, the paint's UVs + texture
    pos, fc, tc = read_glb(a.uv)
    raw = (pos @ T_UP.T) / s
    img = Image.open(a.albedo).convert('RGB')
    mat = trimesh.visual.material.PBRMaterial(name='emma_head_v4', baseColorTexture=img, metallicFactor=0.0, roughnessFactor=0.8)
    m = trimesh.Trimesh(raw @ T_UP, fc, process=False,
                        visual=trimesh.visual.TextureVisuals(uv=np.stack([tc[:, 0], 1 - tc[:, 1]], 1), material=mat))
    m.export(str(out / 'head_mesh.glb'))
    B = json.loads(Path(a.best).read_text())
    tb = B['to_body_canonical']; sc, tr = tb['scale'], np.array(tb['translation_m'])
    for k, p in moved.items():
        r_ = p / s
        B['landmarks_raw'].setdefault(k, {})['xyz'] = r_.round(5).tolist()
        B['landmarks_raw'][k]['moved_by_mv_fit_raw'] = float(np.linalg.norm(r_ - np.array(Lc[k]) / s).round(5))
        B['landmarks_canonical_m'].setdefault(k, {})['xyz'] = (sc * r_ + tr).round(5).tolist()
    B.setdefault('notes', []).append(
        'PAINT mv_fit (multi-view): the closed TRELLIS solid (' + a.cand + ') deformed by a symmetric cubic B-spline '
        'lattice plus per-ear size / set / tilt to her landmarks and short-fur outlines in the gallery views whose cameras '
        'passed the camera check (bounded to 25 deg of their labels; data/out/paint/head2/camcheck.json); landmarks moved with it; '
        'to_body_canonical, neck and cut plane unchanged from the head agent (same raw frame). Texture: multi-photo paint '
        '(emma3d.paint.mv_paint), ' + Path(a.albedo).name + ' on this mesh UVs; eyes.json beside it.')
    B['mv_fit'] = dict(fit_dir=str(fit), scale_fit_to_raw=1 / s, uv_mesh=str(a.uv), albedo=str(a.albedo))
    (out / 'landmarks.json').write_text(json.dumps(B, indent=1))
    if Path(a.albedo).resolve() != (out / Path(a.albedo).name).resolve():
        shutil.copy(a.albedo, out / Path(a.albedo).name)
    write_eyes(out, V1, fit, Lf, s, a.eyes)
    io = np.linalg.norm(np.array(B['landmarks_canonical_m']['eye_left']['xyz']) - np.array(B['landmarks_canonical_m']['eye_right']['xyz']))
    print('hand-off written', out, 'verts', len(raw), 'interocular on the body (m)', round(float(io), 5))


def write_eyes(out, V1, fit, Lf, s, eyes_measure):
    """eyes.json for emma3d.asset.head_solid / graft_head: per eye the ball centre and radius in the head raw frame, its
    gaze, the lid opening, and the measured iris (colours + texture). The centre sits one ball radius behind the eye
    opening: the opening is the ring of fitted-mesh vertices 0.16-0.24 interocular from the picked eye centre (the lid
    rim around the socket), its normal the gaze; the cornea sits 0.4 mm under the rim plane so the lids overlap it."""
    import trimesh
    E = json.loads(Path(eyes_measure).read_text())
    cfg = E['graft_eye_cfg']
    m = trimesh.load(str(fit / 'head_fit.glb'), force='mesh', process=False)
    N = np.asarray(m.vertex_normals) @ T_UP.T
    iod = float(np.linalg.norm(np.array(Lf['eye_left']) - np.array(Lf['eye_right'])))
    r = cfg['ball_r'] * iod
    J = dict(notes=E['notes'] + ['mesh_centre_raw / mesh_radius_raw: head raw frame (head_mesh.glb here); '
                                 'graft_eye_cfg: values for graft_head.py EYE (iris textures replace its procedural iris)'],
             graft_eye_cfg=cfg, textures=E['textures'], geometry_over_iod=E['geometry_over_iod'])
    ctr_head = V1.mean(0)
    for k in ('eye_left', 'eye_right'):
        p = np.array(Lf[k]); d = np.linalg.norm(V1 - p, axis=1)
        ring = (d > 0.16 * iod) & (d < 0.24 * iod)
        rim = V1[ring].mean(0); n = N[ring].mean(0); n /= np.linalg.norm(n)
        if n @ (rim - ctr_head) < 0:
            n = -n
        c = rim + n * cfg['proud'] - n * r
        J[k] = dict(mesh_centre_raw=(c / s).round(6).tolist(), mesh_radius_raw=round(r / s, 6), gaze_raw=n.round(4).tolist(),
                    iris_hex_lit=cfg['iris_outer'], iris_inner_hex_lit=cfg['iris_inner'], iris_rim_hex_lit=cfg['iris_rim'],
                    pupil=dict(r_over_iris=cfg['pupil_r'], w_over_h=cfg['pupil_w_over_h'], shape='round'),
                    lid_opening=dict(width_over_iod=cfg['open_w'], height_over_width=cfg['open_h'], tilt_deg=cfg['tilt_deg']),
                    iris_texture=E['textures']['L' if k == 'eye_left' else 'R'], centre_depth_below_rim_m=round(r - cfg['proud'], 5))
    (out / 'eyes.json').write_text(json.dumps(J, indent=1))
    print('eyes.json: radius m', round(r, 5), 'iod m (fit frame)', round(iod, 5))


if __name__ == '__main__':
    main()
