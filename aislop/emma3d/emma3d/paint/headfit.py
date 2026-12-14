"""Fit the generated head to HER landmark geometry, then sculpt the mesh to it.

  env/run base python -m emma3d.paint.headfit [--out data/out/paint/head]

1. Bundle adjustment over all portraits: per-portrait camera (rotation, translation, focal) and ONE rigid set of skull
   landmarks (eye centres, nose tip, chin, ear bases) shared by every portrait; ear tips free per portrait (ears move),
   their median is the neutral compromise. Gauge: eye midpoint and eye distance pinned to the generated head's (the head
   keeps its size and place on the body), weak priors toward landmarks.json for the rest.
2. Sculpt: Gaussian-RBF deformation of head_mesh.glb driven by the landmark displacements, with the neck ring / cut
   plane and the back of the skull held fixed (zero-displacement anchors). Topology and UVs untouched.
Writes head_mesh_fit.glb, landmarks_fit.json (landmarks.json schema; neck and cut plane unchanged), ba.json, sculpt_views.jpg.
"""
from __future__ import annotations

import argparse
import copy
import json
import math
from pathlib import Path

import cv2
import numpy as np

from .head import HEAD, PICKS, WEIGHT, rodrigues, solve_camera

ROOT = Path(__file__).resolve().parents[2]
PRIOR = 0.015   # raw units (~5 mm on the body) per coordinate: the generated skull is a prior, not free
SKULL = ['eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_base_right', 'ear_base_left']
TIPS = ['ear_tip_right', 'ear_tip_left']


def bundle(L3, cams):
    from scipy.optimize import least_squares
    pids = [p for p in PICKS if p in cams]
    init = {p: solve_camera(L3, {k: tuple(map(float, v)) for k, v in PICKS[p].items()}, cams[p]) for p in pids}
    x0 = []
    for p in pids:
        V, K, _ = init[p]
        x0 += list(cv2.Rodrigues(V[:3, :3])[0][:, 0]) + list(V[:3, 3]) + [math.log(K[0, 0])]
    nc = 7 * len(pids)
    x0 += list(np.concatenate([L3[n] for n in SKULL]))
    tip_index = {}
    for p in pids:
        for t in TIPS:
            if t in PICKS[p]:
                tip_index[(p, t)] = len(x0); x0 += list(L3[t])
    x0 = np.array(x0, float)
    S0 = np.stack([L3[n] for n in SKULL])
    mid0 = (L3['eye_left'] + L3['eye_right']) / 2; d0 = np.linalg.norm(L3['eye_left'] - L3['eye_right'])

    def unpack(x):
        S = x[nc:nc + 3 * len(SKULL)].reshape(-1, 3)
        return S

    def res(x):
        S = unpack(x); out = []
        for i, p in enumerate(pids):
            q = x[7 * i:7 * i + 7]; Rm, t, f = rodrigues(q[:3]), q[3:6], math.exp(q[6])
            W_, H_ = cams[p]['crop_wh']
            for n, uv in PICKS[p].items():
                X = S[SKULL.index(n)] if n in SKULL else x[tip_index[(p, n)]:tip_index[(p, n)] + 3]
                Xc = Rm @ X + t
                pr = np.array([f * Xc[0] / Xc[2] + W_ / 2, f * Xc[1] / Xc[2] + H_ / 2])
                out += list((pr - np.array(uv)) * math.sqrt(WEIGHT[n]))
                out.append(max(0.0, 0.3 - Xc[2]) * 1e4)                 # in front of the camera (no mirror solutions)
            out.append((q[6] - x0[7 * i + 6]) / 0.05)                    # focal stays at its single-view solve
            out += list((q[:3] - x0[7 * i:7 * i + 3]) / math.radians(6))   # and the view direction near it (no tilt/depth trade)
        mid = (S[0] + S[1]) / 2
        out += list((mid - mid0) / 0.002)
        out += [(np.linalg.norm(S[1] - S[0]) - d0) / 0.002]
        out += list(((S - S0) / PRIOR).ravel())                        # shape prior: depth is weakly observed
        # bilateral symmetry about the plane through the eye midpoint, normal = eye axis (a cat's skull is symmetric)
        ax = (S[1] - S[0]) / np.linalg.norm(S[1] - S[0])
        out += [((S[2] - mid) @ ax) / 0.004, ((S[3] - mid) @ ax) / 0.004]
        er, el = S[4] - mid, S[5] - mid
        out += list(((er - 2 * (er @ ax) * ax) - el) / 0.01)
        for (p, t), j in tip_index.items():
            out += list((x[j:j + 3] - L3[t]) / PRIOR)
        return np.array(out)

    sol = least_squares(res, x0, method='lm', max_nfev=4000)
    x = sol.x
    S = unpack(x)
    report, camsout = {}, {}
    for i, p in enumerate(pids):
        q = x[7 * i:7 * i + 7]; Rm, t, f = rodrigues(q[:3]), q[3:6], math.exp(q[6])
        W_, H_ = cams[p]['crop_wh']
        errs, proj = {}, {}
        for n, uv in PICKS[p].items():
            X = S[SKULL.index(n)] if n in SKULL else x[tip_index[(p, n)]:tip_index[(p, n)] + 3]
            Xc = Rm @ X + t
            pr = [f * Xc[0] / Xc[2] + W_ / 2, f * Xc[1] / Xc[2] + H_ / 2]
            errs[n] = float(np.hypot(pr[0] - uv[0], pr[1] - uv[1])); proj[n] = pr
        ed = float(np.linalg.norm(np.subtract(PICKS[p]['eye_left'], PICKS[p]['eye_right'])))
        e = np.array(list(errs.values()))
        report[p] = dict(rms_px=float(np.sqrt((e ** 2).mean())), rms_over_eye_distance=float(np.sqrt((e ** 2).mean()) / ed),
                         skull_rms_px=float(np.sqrt(np.mean([errs[n] ** 2 for n in errs if n in SKULL]))),
                         per_landmark_px=errs, before_rms_over_eye_distance=float(init[p][2]['rms_over_eye_distance']))
        V = np.eye(4); V[:3, :3] = Rm; V[:3, 3] = t
        camsout[p] = dict(V=V.tolist(), K=[[f, 0, W_ / 2], [0, f, H_ / 2], [0, 0, 1]], crop_wh=cams[p]['crop_wh'])
    tips = {t: np.median(np.stack([x[j:j + 3] for (p, tt), j in tip_index.items() if tt == t]), 0) for t in TIPS}
    fit = {n: S[i] for i, n in enumerate(SKULL)}; fit.update(tips)
    return fit, report, camsout


def sculpt(v, L3, fit, lmj, sigma=0.2, keep=0.03):
    """Gaussian-RBF displacement field through the landmark moves, zero at the neck side and the back of the skull."""
    ctr = np.array(lmj['neck_raw']['center']); ax = np.array(lmj['neck_raw']['axis_toward_body'])
    nape = np.array(L3['nape'])
    anchor = ((v - ctr) @ ax > -keep) | (v[:, 1] > nape[1] - keep)
    rng = np.random.default_rng(0)
    A = v[anchor][rng.choice(anchor.sum(), min(400, anchor.sum()), replace=False)]
    names = [n for n in fit]
    C = np.concatenate([np.stack([L3[n] for n in names]), A])
    D = np.concatenate([np.stack([fit[n] - L3[n] for n in names]), np.zeros_like(A)])
    G = lambda a, b: np.exp(-((a[:, None] - b[None]) ** 2).sum(-1) / (2 * sigma ** 2))
    W = np.linalg.solve(G(C, C) + 1e-6 * np.eye(len(C)), D)
    dv = np.concatenate([G(v[i:i + 20000], C) @ W for i in range(0, len(v), 20000)])
    dv[anchor] = 0.0
    return v + dv, dv, anchor


def render_bare(v, f, views, res=320):
    """Grey Lambert render of a mesh in the head frame from a few directions (front, three-quarter, profile)."""
    import torch
    import nvdiffrast.torch as dr
    ctx = dr.RasterizeCudaContext()
    vt, ft = torch.tensor(v, dtype=torch.float32, device='cuda'), torch.tensor(f, dtype=torch.int32, device='cuda')
    fn = torch.linalg.cross(vt[ft[:, 1].long()] - vt[ft[:, 0].long()], vt[ft[:, 2].long()] - vt[ft[:, 0].long()])
    vn = torch.zeros_like(vt)
    for k in range(3):
        vn.index_add_(0, ft[:, k].long(), fn)
    vn = torch.nn.functional.normalize(vn, dim=1)
    c = vt.mean(0)
    tiles = []
    for az in views:
        a = math.radians(az)
        eye = c + 1.6 * torch.tensor([math.sin(a), -math.cos(a), 0.15], device='cuda')   # az 0 = in front (nose is -y)
        fwd = torch.nn.functional.normalize(c - eye, dim=0); rt = torch.nn.functional.normalize(torch.linalg.cross(fwd, torch.tensor([0., 0, 1], device='cuda')), dim=0)
        dn = torch.linalg.cross(fwd, rt); Rm = torch.stack([rt, dn, fwd])
        Xc = (vt - eye) @ Rm.T
        fpx = res * 1.4
        u = Xc[:, :2] / Xc[:, 2:3] * fpx + res / 2
        clip = torch.cat([(u / res * 2 - 1) * Xc[:, 2:3], ((Xc[:, 2:3] - 0.1) / 5 * 2 - 1) * Xc[:, 2:3], Xc[:, 2:3]], 1)[None].contiguous()
        rast, _ = dr.rasterize(ctx, clip, ft, (res, res))
        n_, _ = dr.interpolate(vn[None], rast, ft)
        shade = (n_[0] @ (-fwd)).abs().clamp(0, 1) * 0.8 + 0.15
        img = torch.where(rast[0, ..., 3] > 0, shade, torch.full_like(shade, 0.05))
        tiles.append((img.cpu().numpy() * 255).astype(np.uint8))
    return np.concatenate(tiles, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=str(ROOT / 'data/out/paint/head'))
    a = ap.parse_args()
    import trimesh
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    lmj = json.loads((HEAD / 'landmarks.json').read_text())
    L3 = {k: np.array(v['xyz']) for k, v in lmj['landmarks_raw'].items()}
    cams = json.loads((HEAD / 'cameras.json').read_text())['cameras']
    fit, report, camsout = bundle(L3, cams)
    for p, r in report.items():
        print(f"{p}: rms {r['rms_px']:.1f} px = {r['rms_over_eye_distance']:.3f} eye d (before {r['before_rms_over_eye_distance']:.3f}); skull-only rms {r['skull_rms_px']:.1f} px", flush=True)
    ed = np.linalg.norm(L3['eye_left'] - L3['eye_right'])
    moves = {n: dict(raw=(fit[n] - L3[n]).tolist(), mm=float(np.linalg.norm(fit[n] - L3[n]) * lmj['to_body_canonical']['scale'] * 1000),
                     over_eye_distance=float(np.linalg.norm(fit[n] - L3[n]) / ed)) for n in fit}
    print('landmark moves (mm):', {n: round(m['mm'], 1) for n, m in moves.items()}, flush=True)
    # sculpt the mesh (raw frame = glb file @ T.T); write back in the file's y-up frame
    T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float32)
    m = trimesh.load(str(HEAD / 'head_mesh.glb'), force='mesh', process=False)
    v_file = np.asarray(m.vertices, np.float64)
    v = v_file @ T.T
    v2, dv, anchor = sculpt(v, L3, fit, lmj)
    print(f'sculpt: max vertex move {np.abs(dv).max():.4f} raw ({np.linalg.norm(dv, axis=1).max() * lmj["to_body_canonical"]["scale"] * 1000:.1f} mm), '
          f'{int(anchor.sum())} vertices held (neck side + back of skull)', flush=True)
    m2 = m.copy()
    m2.vertices = v2 @ T                                     # raw -> file
    m2.export(str(out / 'head_mesh_fit.glb'))
    # landmarks_fit.json (same schema), canonical metres via the same similarity
    lf = copy.deepcopy(lmj)
    sc, tr = lmj['to_body_canonical']['scale'], np.array(lmj['to_body_canonical']['translation_m'])
    for n, p in fit.items():
        lf['landmarks_raw'][n]['xyz'] = [round(float(c), 5) for c in p]
        if 'landmarks_canonical_m' in lf and n in lf['landmarks_canonical_m']:
            lf['landmarks_canonical_m'][n]['xyz'] = [round(float(c), 5) for c in sc * p + tr]
    lf['notes'] = lf.get('notes', []) + ['FIT (paint track, emma3d/paint/headfit.py): skull landmarks from a bundle adjustment over 7 gallery portraits, '
                                         'ear tips = median per-portrait fit; nape, throat, neck and cut plane unchanged; head_mesh_fit.glb sculpted to these.']
    lf['fit_moves'] = moves
    (out / 'landmarks_fit.json').write_text(json.dumps(lf, indent=1))
    (out / 'ba.json').write_text(json.dumps(dict(report=report, cameras=camsout, moves=moves), indent=1))
    sheet = np.concatenate([render_bare(v, np.asarray(m.faces), (0, 40, 90)), render_bare(v2, np.asarray(m.faces), (0, 40, 90))], 0)
    cv2.putText(sheet, 'original (front, 3/4, profile)', (6, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, 255, 1)
    cv2.putText(sheet, 'fitted to her landmarks', (6, 336), cv2.FONT_HERSHEY_SIMPLEX, 0.5, 255, 1)
    cv2.imwrite(str(out / 'sculpt_views.jpg'), sheet)
    print('done', flush=True)


if __name__ == '__main__':
    main()
