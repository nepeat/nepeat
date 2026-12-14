"""Paint the generated head (data/out/head/BEST) from real gallery portraits.

  env/run base python -m emma3d.paint.head [--out data/out/paint/head]

1. Cameras: each portrait's pose and focal length solved against the head's 3D landmarks (landmarks.json) from
   hand-picked pixels (PICKS below; picked by eye on 2x gridded crops), Levenberg-Marquardt, principal point at the
   crop centre. Reprojection error reported in px and as a fraction of the eye distance.
2. Local alignment: each portrait is warped by a smooth Gaussian-RBF field so its picked landmarks land exactly on
   the mesh's projected landmarks (eyes on eyes, nose on nose) before projection.
3. Projection onto head_mesh.glb's UVs: regions (face, cheeks, ears, top, back/neck), ONE portrait per region,
   per-texel visibility by depth, matte, facing; Poisson blend (emma3d.paint.poisson) with the face pinned; the back of
   the skull and backs of the ears keep the generated colour, tinted. Eye sockets painted as dark lid rim.
4. Colour: each portrait white-balanced to neutral on her white muzzle fur at the body texture's white level.
5. Eyes: real eye cut-outs from the sharpest frontal portrait, with iris colour and pupil shape.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import poisson as po
from . import project as pj

ROOT = Path(__file__).resolve().parents[2]
HEAD = ROOT / 'data/out/head/BEST'
DEV = 'cuda'
# hand-picked landmark pixels in each portrait's crop (x, y); right/left = HER right/left
PICKS = {
    'p24': dict(eye_right=(97, 232), eye_left=(255, 220), nose_tip=(182, 335), chin=(182, 395),
                ear_tip_left=(347, 4), ear_base_right=(55, 110), ear_base_left=(300, 100)),
    'p44': dict(eye_right=(175, 260), eye_left=(320, 242), nose_tip=(257, 350), chin=(260, 410),
                ear_tip_right=(55, 75), ear_tip_left=(395, 27), ear_base_right=(127, 160), ear_base_left=(345, 140)),
    'p43': dict(eye_right=(47, 225), eye_left=(130, 232), nose_tip=(47, 307), chin=(65, 345),
                ear_tip_right=(30, 60), ear_tip_left=(225, 40), ear_base_right=(75, 100), ear_base_left=(240, 140)),
    'p49': dict(eye_right=(137, 250), eye_left=(227, 215), nose_tip=(160, 305), chin=(170, 345),
                ear_tip_right=(70, 145), ear_tip_left=(295, 40), ear_base_right=(125, 165), ear_base_left=(280, 150)),
    'p27': dict(eye_right=(255, 225), eye_left=(390, 227), nose_tip=(330, 275), chin=(330, 330),
                ear_tip_right=(190, 75), ear_tip_left=(435, 92), ear_base_right=(220, 150), ear_base_left=(415, 155)),
    'p12': dict(eye_right=(217, 267), eye_left=(400, 237), nose_tip=(355, 355), chin=(350, 430),
                ear_tip_right=(35, 45), ear_tip_left=(452, 25), ear_base_right=(150, 150), ear_base_left=(400, 115)),
    'p9': dict(eye_right=(272, 435), eye_left=(505, 415), nose_tip=(407, 570), chin=(412, 655),
               ear_tip_right=(50, 122), ear_tip_left=(612, 55), ear_base_right=(190, 210), ear_base_left=(500, 165)),
}
WEIGHT = dict(eye_right=1.0, eye_left=1.0, nose_tip=1.0, chin=0.4, ear_tip_right=0.6, ear_tip_left=0.6,
              ear_base_right=0.5, ear_base_left=0.5)


def rodrigues(r):
    th = np.linalg.norm(r)
    if th < 1e-12:
        return np.eye(3)
    k = r / th; Kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + math.sin(th) * Kx + (1 - math.cos(th)) * Kx @ Kx


def solve_camera(L3, picks, cam):
    from scipy.optimize import least_squares
    names = [n for n in picks if n in L3]
    X = np.array([L3[n] for n in names]); x = np.array([picks[n] for n in names], float)
    w = np.sqrt(np.array([WEIGHT[n] for n in names]))
    E = np.array(cam['extrinsics_world_to_cam_opencv']); K0 = np.array(cam['intrinsics_crop_px'])
    W_, H_ = cam['crop_wh']
    r0 = cv2.Rodrigues(E[:3, :3])[0][:, 0]
    p0 = np.concatenate([r0, E[:3, 3], [math.log(K0[0, 0])]])
    def proj(p):
        Rm, t, f = rodrigues(p[:3]), p[3:6], math.exp(p[6])
        Xc = X @ Rm.T + t
        return np.stack([f * Xc[:, 0] / Xc[:, 2] + W_ / 2, f * Xc[:, 1] / Xc[:, 2] + H_ / 2], 1)
    res = lambda p: ((proj(p) - x) * w[:, None]).ravel()
    best = None
    for df in (0.6, 1.0, 1.6):   # a few focal starts (rough silhouette cameras)
        q = p0.copy(); q[6] += math.log(df)
        s = least_squares(res, q, method='lm', max_nfev=4000)
        if best is None or s.cost < best.cost:
            best = s
    p = best.x
    err = np.linalg.norm(proj(p) - x, axis=1)
    eye_d = np.linalg.norm(np.array(picks['eye_left']) - np.array(picks['eye_right']))
    V = np.eye(4); V[:3, :3] = rodrigues(p[:3]); V[:3, 3] = p[3:6]
    K = np.array([[math.exp(p[6]), 0, W_ / 2], [0, math.exp(p[6]), H_ / 2], [0, 0, 1.0]])
    return V, K, dict(per_landmark_px={n: float(e) for n, e in zip(names, err)}, rms_px=float(np.sqrt((err ** 2).mean())),
                      rms_over_eye_distance=float(np.sqrt((err ** 2).mean()) / eye_d), eye_distance_px=float(eye_d),
                      projected={n: proj(p)[i].tolist() for i, n in enumerate(names)})


def rbf_warp(img, src, dst, sigma):
    """Warp img so that points src move to dst (both (n,2), px); Gaussian RBF displacement, identity far away."""
    src, dst = np.asarray(src, np.float64), np.asarray(dst, np.float64)
    G = lambda a, b: np.exp(-((a[:, None] - b[None]) ** 2).sum(-1) / (2 * sigma ** 2))
    A = G(dst, dst) + 1e-6 * np.eye(len(dst))
    coef = np.linalg.solve(A, src - dst)                        # displacement field defined at dst: where to sample
    H_, W_ = img.shape[:2]
    yy, xx = np.mgrid[0:H_, 0:W_].astype(np.float64)
    P = np.stack([xx.ravel(), yy.ravel()], 1)
    d = np.zeros_like(P)
    for a in range(0, len(P), 200000):
        d[a:a + 200000] = G(P[a:a + 200000], dst) @ coef
    m = (P + d).astype(np.float32).reshape(H_, W_, 2)
    return cv2.remap(img, m[..., 0], m[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=str(ROOT / 'data/out/paint/head'))
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--mesh', default=str(HEAD / 'head_mesh.glb'))
    ap.add_argument('--landmarks', default=str(HEAD / 'landmarks.json'))
    ap.add_argument('--ba', default=None, help='ba.json from headfit: use its bundle-adjusted cameras')
    ap.add_argument('--compare-mesh', default=None, help='also render this (unfitted) mesh with its own painted texture in the sheet')
    a = ap.parse_args()
    import nvdiffrast.torch as dr
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    lmj = json.loads(Path(a.landmarks).read_text())
    L3 = {k: np.array(v['xyz']) for k, v in lmj['landmarks_raw'].items()}
    cams = json.loads((HEAD / 'cameras.json').read_text())['cameras']
    m, v, f, uv, gen_tex = pj.load_mesh(a.mesh)
    vt, ft, uvt = torch.tensor(v, device=DEV), torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
    ctx = dr.RasterizeCudaContext()
    R = a.res
    P, N, chart = pj.uv_atlas(ctx, vt, ft, uvt, R)
    chart_np = chart.cpu().numpy()
    sel = chart.flatten()
    Pf, Nf = P.reshape(-1, 3)[sel], N.reshape(-1, 3)[sel]
    # outward normals: away from the head centre
    ctr = torch.tensor(np.mean([L3['eye_left'], L3['eye_right'], L3['nape']], 0), dtype=torch.float32, device=DEV)
    Nf = Nf * torch.sign(((Pf - ctr) * Nf).sum(1, keepdim=True) + 1e-9)
    # regions in the head frame (z up, nose -y, her left +x)
    x, y, z = Pf.unbind(1)
    eye_z = float((L3['eye_left'][2] + L3['eye_right'][2]) / 2)
    mid_x = float((L3['eye_left'][0] + L3['eye_right'][0]) / 2)
    reg = torch.full((len(Pf),), 6, dtype=torch.long, device=DEV)  # 6 = back of skull / neck (generated)
    NAMES = ['face', 'cheek_R', 'cheek_L', 'ear_R', 'ear_L', 'top', 'back']
    front = Nf[:, 1] < -0.35
    reg[front & ((x - mid_x).abs() < 0.12)] = 0
    reg[front & (x - mid_x <= -0.12)] = 1
    reg[front & (x - mid_x >= 0.12)] = 2
    reg[(Nf[:, 2] > 0.55) & (Nf[:, 1] < 0.4) & (z > eye_z)] = 5
    def near_ear(side):
        tip, base = torch.tensor(L3['ear_tip_' + side], dtype=torch.float32, device=DEV), torch.tensor(L3['ear_base_' + side], dtype=torch.float32, device=DEV)
        seg = tip - base; t = ((Pf - base) @ seg / (seg @ seg)).clamp(0, 1)
        return ((Pf - (base + t[:, None] * seg)).norm(dim=1) < 0.07) & (z > float(base[2]) - 0.03)
    reg[near_ear('right') & (Nf[:, 1] < 0.3)] = 3
    reg[near_ear('left') & (Nf[:, 1] < 0.3)] = 4
    # cameras
    views, cam_report = {}, {}
    for pid, picks in PICKS.items():
        V, K, rep = solve_camera(L3, {k_: tuple(map(float, p)) for k_, p in picks.items()}, cams[pid])
        if a.ba:   # bundle-adjusted camera; landmark residuals against the FITTED mesh landmarks
            bc_ = json.loads(Path(a.ba).read_text())['cameras'][pid]
            V, K = np.array(bc_['V']), np.array(bc_['K'])
            names = [n for n in picks if n in L3]
            Xc = np.stack([L3[n] for n in names]) @ V[:3, :3].T + V[:3, 3]
            pr = np.stack([K[0, 0] * Xc[:, 0] / Xc[:, 2] + K[0, 2], K[1, 1] * Xc[:, 1] / Xc[:, 2] + K[1, 2]], 1)
            e_ = np.linalg.norm(pr - np.array([picks[n] for n in names], float), axis=1)
            ed_ = float(np.linalg.norm(np.subtract(picks['eye_left'], picks['eye_right'])))
            rep = dict(per_landmark_px={n: float(x_) for n, x_ in zip(names, e_)}, rms_px=float(np.sqrt((e_ ** 2).mean())),
                       rms_over_eye_distance=float(np.sqrt((e_ ** 2).mean()) / ed_), eye_distance_px=ed_,
                       projected={n: pr[i].tolist() for i, n in enumerate(names)}, camera='bundle adjusted (ba.json)')
        img = cv2.cvtColor(cv2.imread(str(HEAD / 'portraits' / f'{pid}_crop.jpg')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        alpha = cv2.imread(str(HEAD / 'portraits' / f'{pid}_alpha.png'), cv2.IMREAD_GRAYSCALE)
        if alpha.shape[:2] != img.shape[:2]:
            alpha = cv2.resize(alpha, (img.shape[1], img.shape[0]))
        # landmark-driven local warp: picked pixels -> where the mesh's landmarks project
        src = [picks[n] for n in rep['projected']]; dst = [rep['projected'][n] for n in rep['projected']]
        sig = 0.6 * rep['eye_distance_px']
        img_w = rbf_warp(img, src, dst, sig)
        alpha_w = rbf_warp(alpha.astype(np.float32) / 255, src, dst, sig)
        moves = np.linalg.norm(np.array(src) - np.array(dst), axis=1)
        rep['warp_max_px'] = float(moves.max()); rep['warp_mean_px'] = float(moves.mean())
        rep['warp_max_over_eye_distance'] = float(moves.max() / rep['eye_distance_px'])
        cam_report[pid] = dict(picks={k_: list(p) for k_, p in picks.items()}, V=V.tolist(), K=K.tolist(), crop_wh=cams[pid]['crop_wh'],
                               photo=cams[pid]['photo'], crop_xyxy=cams[pid]['crop_xyxy'], **rep)
        views[pid] = dict(V=torch.tensor(V, dtype=torch.float32, device=DEV), K=torch.tensor(K, dtype=torch.float32, device=DEV),
                          img=torch.tensor(img_w, device=DEV), alpha=torch.tensor(alpha_w, device=DEV), wh=cams[pid]['crop_wh'], raw=img)
        print(f"{pid}: rms {rep['rms_px']:.1f} px = {rep['rms_over_eye_distance']:.3f} eye distances; warp max {rep['warp_max_px']:.1f} px "
              f"({rep['warp_max_over_eye_distance']:.2f} eye d); per landmark " + ', '.join(f'{k_} {e:.0f}' for k_, e in rep['per_landmark_px'].items()), flush=True)
    (out / 'cameras_refined.json').write_text(json.dumps(dict(frame='head raw frame (landmarks.json)', model='pinhole, principal point at crop centre, K in crop px, V world->camera OpenCV',
                                                               picks_note='hand-picked on 2x gridded crops, +-3-5 px; chin least certain', cameras=cam_report), indent=1))
    # white balance: her white muzzle fur -> the body texture's neutral white level
    body = cv2.cvtColor(cv2.imread(str(ROOT / 'data/out/paint/albedo_4k.png')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    bpx = body.reshape(-1, 3)[::7]; bl = bpx.mean(1); bc = (bpx.max(1) - bpx.min(1)) / np.maximum(bpx.max(1), 1e-3)
    white_level = float(bpx[(bl > np.quantile(bl, 0.85)) & (bc < 0.12)].mean())
    for pid, vw in views.items():
        px = vw['img'][(vw['alpha'] > 0.9)]
        lum = px.mean(1); chroma = (px.max(1).values - px.min(1).values) / px.max(1).values.clamp_min(1e-3)
        wsel = (lum > torch.quantile(lum, 0.85)) & (chroma < torch.quantile(chroma, 0.3))
        g = white_level / px[wsel].mean(0)
        vw['img'] = (vw['img'] * g).clamp(0, 1); vw['gain'] = g
    # per-portrait projection
    S, C = [], []
    order = list(views)
    for pid in order:
        vw = views[pid]
        W_, H_ = vw['wh']
        Xc = pj.to_cam(vt, vw['V'])
        z_ = Xc[:, 2:3]
        u = Xc[:, :2] / z_ * torch.stack([vw['K'][0, 0], vw['K'][1, 1]]) + torch.stack([vw['K'][0, 2], vw['K'][1, 2]])
        clip = torch.cat([(u[:, :1] / W_ * 2 - 1) * z_, (u[:, 1:2] / H_ * 2 - 1) * z_, ((z_ - 0.05) / 1000 * 2 - 1) * z_, z_], 1)[None].contiguous()   # far plane far: BA cameras can sit far with long focal
        rast, _ = dr.rasterize(ctx, clip, ft, (H_, W_))
        depth, _ = dr.interpolate(z_[None].contiguous(), rast, ft)
        Xt = pj.to_cam(Pf, vw['V']); zt = Xt[:, 2]
        ut = Xt[:, :2] / zt[:, None] * torch.stack([vw['K'][0, 0], vw['K'][1, 1]]) + torch.stack([vw['K'][0, 2], vw['K'][1, 2]])
        g = torch.stack([ut[:, 0] / W_ * 2 - 1, ut[:, 1] / H_ * 2 - 1], 1)[None, None]
        samp = lambda im, mode='bilinear': F.grid_sample(im.permute(2, 0, 1)[None], g, mode=mode, align_corners=False)[0, :, 0].T
        dz = samp(depth[0], 'nearest')[:, 0]
        cov = samp((rast[0, ..., 3:] > 0).float(), 'nearest')[:, 0]
        inside = (ut[:, 0] >= 0) & (ut[:, 0] < W_) & (ut[:, 1] >= 0) & (ut[:, 1] < H_)
        vis = inside & (cov > 0.5) & (zt <= dz * 1.01 + 0.01)
        al = samp(vw['alpha'][..., None])[:, 0]
        cam = -vw['V'][:3, :3].T @ vw['V'][:3, 3]
        cos = (Nf * F.normalize(cam[None] - Pf, dim=1)).sum(1)
        sc = vis.float() * (al > 0.9).float() * ((cos - 0.25) / 0.75).clamp(0, 1) ** 2
        S.append(sc); C.append(samp(vw['img']))
        vw['rast_clip'] = clip
    S = torch.stack(S, 1); C = torch.stack(C, 1)
    # one portrait per region (best mean score x sqrt coverage); the back keeps the generated colour
    gen = F.interpolate(torch.tensor(gen_tex, device=DEV).permute(2, 0, 1)[None], (R, R), mode='bilinear', antialias=True)[0].permute(1, 2, 0)
    gen_f = gen.reshape(-1, 3)[sel]
    col = gen_f.clone(); have = torch.zeros(len(Pf), dtype=torch.bool, device=DEV); src_id = torch.full((len(Pf),), -1, dtype=torch.long, device=DEV)
    choice = {}
    for r_ in range(6):
        mk = reg == r_
        if not mk.any():
            continue
        cover = (S[mk] > 0).float().mean(0); score = S[mk].mean(0) * cover.sqrt()
        k = int(score.argmax())
        if NAMES[r_] in ('cheek_R', 'cheek_L') and 'face' in choice:   # one portrait across face and cheeks where possible
            kf = order.index(choice['face']['portrait'])
            if float(score[kf]) >= 0.6 * float(score[k]) and float(cover[kf]) > 0.6:
                k = kf
        choice[NAMES[r_]] = dict(portrait=order[k], coverage=float(cover[k]))
        ok = mk & (S[:, k] > 0)
        col[ok] = C[ok, k]; have[ok] = True; src_id[ok] = k
        # texels of the region its portrait misses: next best portrait that sees them
        rest = mk & ~ok
        if rest.any():
            kk = S[rest].argmax(1); ok2 = S[rest].max(1).values > 0
            idx = torch.nonzero(rest)[:, 0][ok2]
            col[idx] = C[idx, kk[ok2]]; have[idx] = True; src_id[idx] = kk[ok2]
    print('choices', choice, flush=True)
    # generated parts tinted to the painted colour (global gain from overlap of generated vs painted)
    tint = ((col[have] * gen_f[have]).sum(0) + 1e-3) / ((gen_f[have] ** 2).sum(0) + 1e-3)
    col[~have] = (gen_f[~have] * tint).clamp(0, 1)
    # neck: match the head's colour near the cut plane to the body texture's neck ring, per angular sector, fading upward
    try:
        col = match_neck(col, Pf, lmj)
    except Exception as e_:  # noqa: BLE001
        print('neck match skipped:', e_, flush=True)
    # eye sockets: dark lid rim instead of a flat picture of an eye
    for side in ('left', 'right'):
        c3 = torch.tensor(L3['eye_' + side], dtype=torch.float32, device=DEV); rr = float(lmj['landmarks_raw']['eye_' + side]['radius'])
        d = (Pf - c3).norm(dim=1) / rr
        rim = torch.tensor([0.10, 0.085, 0.075], device=DEV)
        w = ((1.1 - d) / 0.15).clamp(0, 1)          # socket inside the opening, a thin rim at its edge
        col = col * (1 - w[:, None]) + rim * w[:, None]
        src_id[d < 1.0] = -2
    # assemble, Poisson blend across region and island seams (face pinned)
    regmap = np.full((R, R), 255, np.uint8)
    rid = torch.where(have, reg * 10 + src_id.clamp_min(0), torch.full_like(reg, 99))
    regmap.ravel()[sel.cpu().numpy()] = rid.cpu().numpy().astype(np.uint8)
    tex = np.zeros((R * R, 3), np.float32); tex[sel.cpu().numpy()] = col.cpu().numpy(); tex = tex.reshape(R, R, 3)
    unbl = np.where(chart_np[..., None], tex, pj.push_pull(torch.tensor(tex, device=DEV), chart.float()).cpu().numpy())
    cv2.imwrite(str(out / 'head_albedo_4k_unblended.png'), cv2.cvtColor((unbl.clip(0, 1) * 255).astype(np.uint8), cv2.COLOR_RGB2BGR))
    seam = po.island_seam_pairs(P.cpu().numpy(), chart_np)
    po.FACE = 0
    face_ids = regmap.copy(); face_ids[(regmap // 10 == 0) & (regmap != 255)] = 0
    face_ids[(regmap // 10 != 0) & (regmap != 255)] = regmap[(regmap // 10 != 0) & (regmap != 255)]
    blended, res, nb = po.solve(tex, face_ids.astype(np.int64), chart_np, seam[:2], length=120.0, face_pull=0.02)
    full = np.where(chart_np[..., None], blended, pj.push_pull(torch.tensor(blended, device=DEV), chart.float()).cpu().numpy())
    a8 = (full.clip(0, 1) * 255).round().astype(np.uint8)
    cv2.imwrite(str(out / 'head_albedo_4k.png'), cv2.cvtColor(a8, cv2.COLOR_RGB2BGR))
    print(f'poisson: {seam[2]} islands, {nb} border edges, residual {res:.1e}', flush=True)
    # source map
    pal = {-1: (90, 0, 90), -2: (20, 20, 20)}
    rng = np.random.default_rng(2)
    for k in range(len(order)):
        pal[k] = tuple(int(c) for c in rng.integers(60, 255, 3))
    sm = np.zeros((R * R, 3), np.uint8); sids = src_id.cpu().numpy(); selnp = sel.cpu().numpy()
    smv = np.zeros((len(sids), 3), np.uint8)
    for k_, c_ in pal.items():
        smv[sids == k_] = c_
    sm[selnp] = smv
    cv2.imwrite(str(out / 'source_map.png'), cv2.cvtColor(sm.reshape(R, R, 3), cv2.COLOR_RGB2BGR))
    (out / 'source_map_legend.json').write_text(json.dumps(dict(colours={('generated (tinted)' if k_ == -1 else 'eye socket rim' if k_ == -2 else order[k_]): list(c_) for k_, c_ in pal.items()},
                                                                 regions=choice, tint_on_generated=tint.tolist(), white_level=white_level), indent=1))
    # textured glb
    from PIL import Image
    m.visual.material.baseColorTexture = Image.fromarray(a8)
    m.export(str(out / 'head_textured.glb'))
    # close-up sheet: real portrait | textured head | generated head, each from the refined camera at crop size
    texA = torch.tensor(a8, dtype=torch.float32, device=DEV) / 255
    genT = torch.tensor(gen_tex, device=DEV)
    rows = []
    for pid in order:
        vw = views[pid]; W_, H_ = vw['wh']
        rast, db = dr.rasterize(ctx, vw['rast_clip'], ft, (H_, W_))
        t, td = dr.interpolate(uvt[None], rast, ft, rast_db=db, diff_attrs='all')
        tiles = [torch.tensor(vw['raw'], device=DEV) * vw['gain']]
        for T_ in (texA, genT):
            c = dr.texture(T_[None].contiguous(), t, td, filter_mode='linear-mipmap-linear')[0]
            c = torch.where(rast[0, ..., 3:] > 0, c, torch.full_like(c, 0.1))
            tiles.append(dr.antialias(c[None].contiguous(), rast, vw['rast_clip'], ft)[0])
        row = (np.concatenate([x_.clamp(0, 1).cpu().numpy() for x_ in tiles], 1) * 255).astype(np.uint8)
        for (x0, txt) in ((0, pid + ' real (white-balanced)'), (W_, 'painted head'), (2 * W_, 'generated head')):
            cv2.putText(row, txt, (x0 + 6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 0), 1)
        for n_, p_ in PICKS[pid].items():
            cv2.circle(row, (int(p_[0]), int(p_[1])), 3, (0, 255, 0), -1)
            q = cam_report[pid]['projected'][n_]
            cv2.circle(row, (int(q[0]) + W_, int(q[1])), 3, (255, 0, 0), -1)
        rows.append(row)
    Wm = max(r_.shape[1] for r_ in rows)
    sheet = np.concatenate([np.pad(r_, ((0, 0), (0, Wm - r_.shape[1]), (0, 0))) for r_ in rows], 0)
    cv2.imwrite(str(out / 'closeup_sheet.jpg'), cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    eyes_and_mismatch(out, cam_report, lmj, views, src='p27')
    print('done', flush=True)


def match_neck(col, Pf, lmj, band=0.06, fade=0.25, sectors=8):
    """Per angular sector around the neck axis: gain so the head's texels within 'band' (raw) of the cut plane match the
    body albedo's texels at the same ring (body canonical frame), fading to 1 over 'fade' raw units up the head."""
    import trimesh
    sc, tr = lmj['to_body_canonical']['scale'], np.array(lmj['to_body_canonical']['translation_m'])
    cp = np.array(lmj['cut_plane_raw']['point']); nrm = np.array(lmj['cut_plane_raw']['normal_toward_body'])
    ctr = np.array(lmj['neck_raw']['center'])
    body = trimesh.load(str(ROOT / 'data/out/asset/emma_rest.glb'), force='mesh', process=False)
    T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float32)
    bv = np.asarray(body.vertices, np.float32) @ T.T                     # canonical
    buv = np.asarray(body.visual.uv, np.float32)
    btex = cv2.cvtColor(cv2.imread(str(ROOT / 'data/out/paint/albedo_4k.png')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    bc = btex[np.clip(((1 - buv[:, 1]) * btex.shape[0]).astype(int), 0, btex.shape[0] - 1), np.clip((buv[:, 0] * btex.shape[1]).astype(int), 0, btex.shape[1] - 1)]
    cp_c, ctr_c = sc * cp + tr, sc * ctr + tr
    dist_b = (bv - cp_c) @ nrm
    ring_b = (np.abs(dist_b) < 0.01) & (np.linalg.norm(bv - ctr_c, axis=1) < 3 * lmj['neck_canonical_m']['radius_est'])
    u_ = np.cross(nrm, [0, 0, 1.0]); u_ /= np.linalg.norm(u_); w_ = np.cross(nrm, u_)
    ang = lambda p, c: np.arctan2((p - c) @ w_, (p - c) @ u_)
    sb = ((ang(bv[ring_b], ctr_c) + np.pi) / (2 * np.pi) * sectors).astype(int) % sectors
    P = Pf.cpu().numpy(); C = col.cpu().numpy()
    dist_h = (P - cp) @ nrm                                              # negative = head side
    ring_h = dist_h > -band
    sh = ((ang(P, ctr) + np.pi) / (2 * np.pi) * sectors).astype(int) % sectors
    gains = np.ones((sectors, 3), np.float32)
    for s_ in range(sectors):
        a_, b_ = bc[ring_b][sb == s_], C[ring_h & (sh == s_)]
        if len(a_) > 20 and len(b_) > 200:
            gains[s_] = np.clip(np.median(a_, 0) / np.maximum(np.median(b_, 0), 1e-3), 0.8, 1.25)
    wgt = np.clip(1 + dist_h / fade, 0, 1)[:, None]                      # 1 at the cut, 0 at 'fade' up the head
    g = 1 + (gains[sh] - 1) * wgt
    print('neck gains per sector', np.round(gains, 2).tolist(), flush=True)
    return torch.tensor(np.clip(C * g, 0, 1), device=col.device)


def eyes_and_mismatch(out, cam_report, lmj, views, src='p24'):
    """Real eye cut-outs from the sharpest frontal portrait + where the mesh's features sit relative to hers."""
    img = cv2.cvtColor(cv2.imread(str(HEAD / 'portraits' / f'{src}_crop.jpg')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    g = views[src]['gain'].cpu().numpy()
    img = np.clip(img * g, 0, 1)
    picks = PICKS[src]
    ed = float(np.linalg.norm(np.subtract(picks['eye_left'], picks['eye_right'])))
    eyes = dict(source_portrait=src, photo=cam_report[src]['photo'], white_balance_gain=g.tolist(), eye_distance_px=ed)
    for side in ('left', 'right'):
        cx, cy = picks['eye_' + side]
        r = int(round(0.24 * ed))
        x0, y0 = int(cx - r), int(cy - r)
        patch = img[max(y0, 0):y0 + 2 * r, max(x0, 0):x0 + 2 * r]
        hh, ww = patch.shape[:2]
        yy, xx = np.mgrid[0:hh, 0:ww]
        rr = np.hypot(xx - (cx - max(x0, 0)), yy - (cy - max(y0, 0))) / r
        lum = patch.mean(-1)
        hsv = cv2.cvtColor((patch * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)
        # iris: saturated, mid-bright pixels inside 0.85 r; pupil: the dark blob near the centre
        pupil = (lum < 0.18) & (rr < 0.7)
        disc = (rr < 0.8) & ~pupil & (lum > 0.15) & (lum < 0.85)
        sat = hsv[..., 1].astype(np.float32)
        iris = disc & (sat >= np.percentile(sat[disc], 60)) if disc.sum() > 20 else disc   # the coloured iris, not lid or rim
        iris_rgb = np.median(patch[iris], 0) if iris.sum() > 20 else np.array([np.nan] * 3)
        raw_patch = patch / np.maximum(g, 1e-6)                          # undo the fur-referenced white balance
        iris_raw = np.median(np.clip(raw_patch[iris], 0, 1), 0) if iris.sum() > 20 else np.array([np.nan] * 3)
        hexc = lambda c: '#%02x%02x%02x' % tuple(int(x_ * 255) for x_ in np.nan_to_num(c))
        info = dict(radius_px=r, iris_rgb_photo=[float(c) for c in iris_raw], iris_hex_photo=hexc(iris_raw),
                    iris_rgb_fur_balanced=[float(c) for c in iris_rgb], iris_hex_fur_balanced=hexc(iris_rgb),
                    iris_note='use iris_hex_photo: an eye is not white fur, so the fur-referenced white balance should not darken it')
        ys, xs = np.nonzero(pupil)
        if len(xs) > 10:
            el = cv2.fitEllipse(np.stack([xs, ys], 1).astype(np.float32))
            (ex, ey), (a1, a2), ang = el
            info['pupil'] = dict(centre_px=[float(ex), float(ey)], axes_px=[float(a1), float(a2)], angle_deg=float(ang),
                                 width_over_height=float(min(a1, a2) / max(a1, a2)), diameter_over_iris=float(max(a1, a2) / (1.7 * r)))
        # lids: where the iris disc is covered (rows inside 0.85 r with almost no iris pixels)
        rows_iris = (iris | pupil).sum(1)
        cov_rows = np.nonzero(rows_iris > 0.15 * (rows_iris.max() + 1e-6))[0]
        if len(cov_rows):
            info['visible_opening_rows_frac'] = [float((cov_rows.min() - (cy - max(y0, 0) - r)) / (2 * r)), float((cov_rows.max() - (cy - max(y0, 0) - r)) / (2 * r))]
        a_ = np.clip((1.0 - rr) / 0.08, 0, 1)
        rgba = np.concatenate([patch, a_[..., None]], -1)
        cv2.imwrite(str(out / f'eye_{side}.png'), cv2.cvtColor((rgba * 255).astype(np.uint8), cv2.COLOR_RGBA2BGRA))
        eyes['eye_' + side] = info
    for side in ('left', 'right'):
        e3 = lmj['landmarks_raw']['eye_' + side]
        sc_, tr_ = lmj['to_body_canonical']['scale'], np.array(lmj['to_body_canonical']['translation_m'])
        eyes['eye_' + side]['mesh_centre_raw'] = e3['xyz']; eyes['eye_' + side]['mesh_radius_raw'] = e3.get('radius')
        eyes['eye_' + side]['mesh_centre_canonical_m'] = (sc_ * np.array(e3['xyz']) + tr_).round(5).tolist()
        eyes['eye_' + side]['mesh_radius_m'] = float(sc_ * e3.get('radius', 0))
    eyes['note'] = ('cut-outs: square patch of radius 0.24 x eye distance around the picked eye centre, alpha = disc; iris colour = median '
                    'of saturated mid-bright pixels inside 0.85 r; pupil = dark blob ellipse; visible_opening_rows_frac = top/bottom of the '
                    'visible eye as a fraction of the patch height (lid positions). Mesh eye positions: landmarks.json eye_* (raw head frame).')
    # systematic mismatch: mesh landmark projections minus her picks, in eye distances, mean over the frontal portraits
    mm = {}
    for pid in ('p24', 'p44', 'p27'):
        cr = cam_report[pid]
        for n, q in cr['projected'].items():
            d = (np.array(q) - np.array(PICKS[pid][n])) / cr['eye_distance_px']
            mm.setdefault(n, []).append(d)
    eyes['mesh_minus_hers_frontal_eye_distances'] = {n: dict(mean_dx=float(np.mean([d[0] for d in v])), mean_dy=float(np.mean([d[1] for d in v])),
                                                             n=len(v)) for n, v in mm.items()}
    (out / 'eyes.json').write_text(json.dumps(eyes, indent=1))
    print('mismatch (mesh - hers, eye distances, image x right / y down, frontal portraits):', json.dumps({n: (round(v['mean_dx'], 2), round(v['mean_dy'], 2)) for n, v in eyes['mesh_minus_hers_frontal_eye_distances'].items()}), flush=True)
    print('eyes:', json.dumps({k: (v.get('iris_hex_photo'), v.get('pupil', {}).get('width_over_height')) for k, v in eyes.items() if k in ('eye_left', 'eye_right')}), flush=True)


if __name__ == '__main__':
    main()
