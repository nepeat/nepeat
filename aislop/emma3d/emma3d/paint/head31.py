"""Paint the grafted v3.1 head tile and her real eyes straight from the portraits.

  env/run base python -m emma3d.paint.head31

Mesh: data/out/asset/emma_rest.glb, primitive of UV tile 1002 (u in [1,2), the head in front of the neck cut).
Cameras: data/out/paint/head/cameras_refined.json (head raw frame) composed with the graft transform
head_placement.json matrix_canonical_from_head_raw (as emma3d/asset/head_refine.py does), so they see the canonical head.
Head tile: one portrait per large region (face p24, sides p49 / p43, crown best-from-above), visibility by depth, the
matte eroded (no background or fur-outline pixels), white balance that removes the cast but keeps each portrait's
brightness (the face must not go pale); Poisson blend; texels near the neck cut keep the v3 base so the neck feather
at the tile border stays intact. Eyes: p24's real eyes projected onto each eyeball sphere's UVs (catch-light inpainted),
the rest of the ball iris colour fading to dark.
Outputs: data/out/asset/albedo_head_paint_4k.png (previous kept as *_v31m.png), data/out/asset/albedo_eye_{L,R}.png,
data/out/paint/head31/ (source map, sheet, report).
"""
from __future__ import annotations

import json
import math
import shutil
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import poisson as po
from . import project as pj

ROOT = Path(__file__).resolve().parents[2]
A = ROOT / 'data/out/asset'
PH = ROOT / 'data/out/paint/head'
HB = ROOT / 'data/out/head/BEST'
OUT = ROOT / 'data/out/paint/head31'
DEV = 'cuda'
T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float32)
OPEN_R = 2.2      # photo radius on the eyeball, in units of her eye-opening radius (0.21 eye distances)
FACE_SRC, SIDE_SRC, CROWN_SRC = 'p24', ('p49', 'p43'), ('p44', 'p24', 'p12', 'p9', 'p27')


def load_prim(scene_path, name, tile):
    import trimesh
    sc = trimesh.load(str(scene_path), process=False)
    g = sc.geometry[name]
    v = np.asarray(g.vertices, np.float32) @ T_UP.T                       # glTF y-up -> canonical z-up
    uv = np.asarray(g.visual.uv, np.float32).copy(); uv[:, 0] -= tile; uv[:, 1] = 1 - uv[:, 1]
    return v, np.asarray(g.faces, np.int32), uv


def vnormals(v, f):
    vn = torch.zeros_like(v)
    fn = torch.linalg.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    for k in range(3):
        vn.index_add_(0, f[:, k].long(), fn)
    return F.normalize(vn, dim=1)


def cam_for(pid, M):
    c = json.loads((PH / 'cameras_refined.json').read_text())['cameras'][pid]
    V = np.array(c['V']) @ np.linalg.inv(M)
    return dict(V=torch.tensor(V, dtype=torch.float32, device=DEV), K=torch.tensor(np.array(c['K']), dtype=torch.float32, device=DEV),
                wh=c['crop_wh'], picks=c['picks'])


def raster(ctx, v, f, cam):
    import nvdiffrast.torch as dr
    W_, H_ = cam['wh']
    Xc = pj.to_cam(v, cam['V']); z = Xc[:, 2:3]
    u = Xc[:, :2] / z * torch.stack([cam['K'][0, 0], cam['K'][1, 1]]) + torch.stack([cam['K'][0, 2], cam['K'][1, 2]])
    clip = torch.cat([(u[:, :1] / W_ * 2 - 1) * z, (u[:, 1:2] / H_ * 2 - 1) * z, ((z - 0.001) / 100 * 2 - 1) * z, z], 1)[None].contiguous()
    rast, db = dr.rasterize(ctx, clip, f, (H_, W_))
    depth, _ = dr.interpolate(z[None].contiguous(), rast, f)
    return clip, rast, db, depth[0, ..., 0]


def proj_pts(P, cam):
    Xc = pj.to_cam(P, cam['V']); z = Xc[:, 2]
    u = Xc[:, :2] / z[:, None] * torch.stack([cam['K'][0, 0], cam['K'][1, 1]]) + torch.stack([cam['K'][0, 2], cam['K'][1, 2]])
    return u, z


def samp(img, u, wh, mode='bilinear'):
    W_, H_ = wh
    g = torch.stack([u[:, 0] / W_ * 2 - 1, u[:, 1] / H_ * 2 - 1], 1)[None, None]
    return F.grid_sample(img.permute(2, 0, 1)[None], g, mode=mode, align_corners=False)[0, :, 0].T


def remove_eyes(img, picks, scale=0.9):
    """The eye belongs on the eyeball, not on the skin: inpaint the inner eye discs (radius 0.21 x eye distance x scale),
    so the wet dark rim of the lid stays on the skin around the opening."""
    iod = float(np.linalg.norm(np.subtract(picks['eye_left'], picks['eye_right'])))
    m = np.zeros(img.shape[:2], np.uint8)
    for k in ('eye_left', 'eye_right'):
        if k in picks:
            cv2.circle(m, (int(picks[k][0]), int(picks[k][1])), int(0.21 * iod * scale), 255, -1)
    return cv2.inpaint((img * 255).astype(np.uint8), m, 7, cv2.INPAINT_TELEA).astype(np.float32) / 255


def remove_catchlights(img, picks):
    iod = float(np.linalg.norm(np.subtract(picks['eye_left'], picks['eye_right'])))
    yy, xx = np.mgrid[0:img.shape[0], 0:img.shape[1]]
    m = np.zeros(img.shape[:2], bool)
    for k in ('eye_left', 'eye_right'):
        m |= np.hypot(xx - picks[k][0], yy - picks[k][1]) < 0.19 * iod
    hl = cv2.dilate((m & (img.mean(-1) > 0.6)).astype(np.uint8), np.ones((3, 3), np.uint8))
    return cv2.inpaint((img * 255).astype(np.uint8), hl, 4, cv2.INPAINT_TELEA).astype(np.float32) / 255


def portrait(pid, ref_level=None):
    """Crop (float RGB), eroded matte; white balance removes the cast on her white fur but keeps the brightness."""
    img = cv2.cvtColor(cv2.imread(str(HB / 'portraits' / f'{pid}_crop.jpg')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    al = cv2.imread(str(HB / 'portraits' / f'{pid}_alpha.png'), cv2.IMREAD_GRAYSCALE)
    al = cv2.resize(al, (img.shape[1], img.shape[0])).astype(np.float32) / 255
    core = cv2.erode((al > 0.9).astype(np.uint8), np.ones((9, 9), np.uint8)).astype(np.float32)   # no fur outline / background
    px = img[core > 0]; lum = px.mean(1); ch = (px.max(1) - px.min(1)) / np.maximum(px.max(1), 1e-3)
    w = px[(lum > np.quantile(lum, 0.85)) & (ch < np.quantile(ch, 0.3))].mean(0)
    g = w.mean() / w                                   # cast only: mean gain 1, the portrait keeps its brightness
    if ref_level is not None:
        g = g * (ref_level / w.mean())                  # match the white level of the face portrait (not darker, not paler)
    return np.clip(img * g, 0, 1), core, g, float(w.mean())


def main():
    import nvdiffrast.torch as dr
    OUT.mkdir(parents=True, exist_ok=True)
    hp = json.loads((A / 'head_placement.json').read_text())
    M = np.array(hp['matrix_canonical_from_head_raw'])
    v, f, uv = load_prim(A / 'emma_rest.glb', 'emma_rest_1', 1)
    vt, ft, uvt = torch.tensor(v, device=DEV), torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
    ctx = dr.RasterizeCudaContext()
    R = 4096
    P, N, chart = pj.uv_atlas(ctx, vt, ft, uvt, R)
    N = None
    vn = vnormals(vt, ft)
    Nm, _ = dr.interpolate(vn[None], dr.rasterize(ctx, torch.cat([uvt * 2 - 1, torch.zeros_like(uvt[:, :1]), torch.ones_like(uvt[:, :1])], 1)[None].contiguous(), ft, (R, R))[0], ft)
    Nm = F.normalize(Nm[0], dim=-1)
    sel = chart.flatten()
    Pf, Nf = P.reshape(-1, 3)[sel], Nm.reshape(-1, 3)[sel]
    # make normals outward (away from the head centre)
    ctr = Pf.mean(0)
    Nf = Nf * torch.sign(((Pf - ctr) * Nf).sum(1, keepdim=True) + 1e-9)
    base = cv2.cvtColor(cv2.imread(str(A / 'albedo_head_paint_4k_v3.png')), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    base_t = torch.tensor(base, device=DEV)
    base_f = base_t.reshape(-1, 3)[sel]
    # regions in canonical: nose toward -y, z up, her left +x
    L = hp['landmarks_canonical_m']
    eye_mid = (np.array(L['eye_left']['xyz']) + np.array(L['eye_right']['xyz'])) / 2
    mid_x = float(eye_mid[0])
    cutp, cutn = torch.tensor(hp['cut_point'], dtype=torch.float32, device=DEV), torch.tensor(hp['cut_normal_toward_body'], dtype=torch.float32, device=DEV)
    dcut = (Pf - cutp) @ cutn                                   # > 0 body side; near 0 at the cut
    x = Pf[:, 0]
    front = Nf[:, 1] < -0.45
    reg = torch.full((len(Pf),), 9, dtype=torch.long, device=DEV)   # 9 = keep base (back of head, under the chin)
    reg[(Nf[:, 2] > 0.5) & ~front] = 3                              # crown
    reg[~front & (Nf[:, 0] > 0.35)] = 2                             # her left side
    reg[~front & (Nf[:, 0] < -0.35)] = 1                            # her right side
    reg[front] = 0                                                  # face
    neck = dcut > -0.012                                            # keep the base near the cut (neck feather)
    reg[neck] = 9
    # portraits and their composed cameras
    face_img, face_core, face_g, face_lvl = portrait(FACE_SRC)
    pids = [FACE_SRC] + [p for p in SIDE_SRC] + [p for p in CROWN_SRC if p != FACE_SRC]
    rep = dict(white_balance={}, regions={}, local_warp_note='no image warp: the composed cameras already agree with the grafted head '
               'to the head_fit.json residuals (eyes, nose, chin, ear bases 0.03-0.04 eye distances on p24/p44/p27/p12)')
    S, C = {}, {}
    for pid in pids:
        img, core, g, lvl = (face_img, face_core, face_g, face_lvl) if pid == FACE_SRC else portrait(pid, face_lvl)
        rep['white_balance'][pid] = [float(x_) for x_ in g]
        cam = cam_for(pid, M)
        if pid != FACE_SRC:                                       # p24 keeps its eyes on the skin: in register from p24,
            img = remove_eyes(img, cam['picks'])                  # and skin that pokes into the opening must not show fur
        else:
            img = remove_catchlights(img, cam['picks'])
        clip, rast, db, depth = raster(ctx, vt, ft, cam)
        u, z = proj_pts(Pf, cam)
        W_, H_ = cam['wh']
        inside = (u[:, 0] >= 0) & (u[:, 0] < W_) & (u[:, 1] >= 0) & (u[:, 1] < H_)
        dz = samp(depth[..., None], u, cam['wh'], 'nearest')[:, 0]
        vis = inside & (z <= dz * 1.003 + 0.0008)
        co = samp(torch.tensor(core, device=DEV)[..., None], u, cam['wh'], 'nearest')[:, 0] > 0.5
        camc = -cam['V'][:3, :3].T @ cam['V'][:3, 3]
        cos = (Nf * F.normalize(camc[None] - Pf, dim=1)).sum(1)
        S[pid] = (vis & co).float() * ((cos - 0.2) / 0.8).clamp(0, 1) ** 2
        for rid, nm in ((1, 'side_right'), (2, 'side_left')):
            mk_ = reg == rid
            rep.setdefault('side_diag', {})[f'{pid}/{nm}'] = dict(n=int(mk_.sum()), inside=float(inside[mk_].float().mean()), vis=float(vis[mk_].float().mean()),
                core=float(co[mk_].float().mean()), cos02=float((cos[mk_] > 0.2).float().mean()), all=float((S[pid][mk_] > 0.02).float().mean()))
        C[pid] = samp(torch.tensor(img, device=DEV), u, cam['wh'])
    col = base_f.clone(); src = torch.full((len(Pf),), -1, dtype=torch.long, device=DEV)
    order = list(S)
    def assign(rid, cands):
        mk = reg == rid
        if not mk.any():
            return
        sc = {p: float((S[p][mk]).mean() * (S[p][mk] > 0).float().mean().sqrt()) for p in cands}
        best = cands[0] if rid == 0 else max(sc, key=sc.get)
        ok = mk & (S[best] > 0.02)
        col[ok] = C[best][ok]; src[ok] = order.index(best)
        rest = mk & ~ok                                              # missed texels: the next portrait that sees them
        for p in sorted(cands, key=lambda q: -sc[q]):
            if p == best:
                continue
            ok2 = rest & (S[p] > 0.02)
            col[ok2] = C[p][ok2]; src[ok2] = order.index(p); rest &= ~ok2
        rep['regions'][['face', 'side_right', 'side_left', 'crown'][rid]] = dict(portrait=best, scores=sc,
                                                                               painted_frac=float((src[mk] >= 0).float().mean()))
    assign(0, [FACE_SRC, 'p27', 'p44'])                            # her face from p24 (indoor look, grey brow marks); holes p27/p44
    allp = list(S)                                                 # p49 / p43 see only 4-10 % of the sides: every portrait
    assign(1, allp)                                                # competes, best score first, the rest fill what it misses
    assign(2, allp)
    assign(3, [p for p in CROWN_SRC if p in S])
    # match the portrait colours to the base around the painted area's border only through Poisson (base pinned at the cut)
    tex = base.copy().reshape(-1, 3); tex[sel.cpu().numpy()] = col.cpu().numpy(); tex = tex.reshape(R, R, 3)
    regmap = np.full((R, R), 255, np.int64); rl = np.where(src.cpu().numpy() >= 0, src.cpu().numpy(), 99)
    regmap.ravel()[sel.cpu().numpy()] = rl
    chart_np = chart.cpu().numpy()
    seam = po.island_seam_pairs(P.cpu().numpy(), chart_np)
    po.FACE = 0                                                       # pin the face portrait (index 0 = p24) and the base
    pin = regmap.copy() + 1; pin[regmap == 255] = 255; pin[regmap == 0] = 0     # pin her face only; the base adapts
    blended, res, nb = po.solve(tex, pin, chart_np, seam[:2], length=200.0, face_pull=0.05)
    full = np.where(chart_np[..., None], blended, base)
    # keep the neck feather exactly: texels on the body side of (cut - 12 mm) copy the base
    nk = np.zeros(R * R, bool); nk[sel.cpu().numpy()] = neck.cpu().numpy(); nk = nk.reshape(R, R)
    full[nk] = base[nk]
    a8 = (np.clip(full, 0, 1) * 255).round().astype(np.uint8)
    cur = A / 'albedo_head_paint_4k.png'
    if cur.exists() and not (A / 'albedo_head_paint_4k_v31m.png').exists():
        shutil.copy2(cur, A / 'albedo_head_paint_4k_v31m.png')
    cv2.imwrite(str(cur), cv2.cvtColor(a8, cv2.COLOR_RGB2BGR))
    rep['poisson'] = dict(islands=seam[2], border_edges=nb, residual=res)
    # source map
    pal = {-1: (90, 0, 90)}; rng = np.random.default_rng(4)
    for k in range(len(order)):
        pal[k] = tuple(int(c) for c in rng.integers(70, 255, 3))
    smv = np.zeros((len(Pf), 3), np.uint8); s_np = src.cpu().numpy()
    for k, c in pal.items():
        smv[s_np == k] = c
    sm = np.zeros((R * R, 3), np.uint8); sm[sel.cpu().numpy()] = smv
    cv2.imwrite(str(OUT / 'source_map_head.png'), cv2.cvtColor(sm.reshape(R, R, 3), cv2.COLOR_RGB2BGR))
    rep['source_map_legend'] = {('v3 base (generated-projected head + neck feather)' if k == -1 else order[k]): list(c) for k, c in pal.items()}
    # eyes
    eyes(ctx, M, rep)
    (OUT / 'report.json').write_text(json.dumps(rep, indent=1))
    sheet(ctx, M, vt, ft, uvt, a8)
    orbit(ctx, M, vt, ft, uvt, a8)
    print(json.dumps({k: rep[k] for k in ('regions', 'poisson')}, indent=1), flush=True)


def eye_meshes():
    import trimesh
    ey = trimesh.load(str(A / 'emma_eyes.glb'), process=False)
    out = {}
    for n in ('eye_L', 'eye_R'):
        T, g = ey.graph[n]
        geo = ey.geometry[g]
        v = (np.asarray(geo.vertices) @ T[:3, :3].T + T[:3, 3]).astype(np.float32) @ T_UP.T
        uv = np.asarray(geo.visual.uv, np.float32).copy(); uv[:, 1] = 1 - uv[:, 1]
        out[n] = (v, np.asarray(geo.faces, np.int32), uv)
    return out


def eyes(ctx, M, rep, res=1024, src='p24', iod_m=0.0421):
    """Her real eye on each eyeball: p24 projected with its composed camera onto the camera-facing part of the ball
    (the balls sit deep and the camera looks down, so the eye lands above the ball's forward pole); catch-light inpainted;
    outside the photographed disc (radius 0.21 eye distances) the iris colour fades to near-black toward the back."""
    hp = json.loads((A / 'head_placement.json').read_text())
    p = math.radians(hp.get('pitch_deg', 0.0))
    gz = torch.tensor([0.0, -1.0, 0.0], device=DEV)                                # gaze: straight forward (-y); the
    # almond openings were cut facing forward (checked on the p24 render: a pitched gaze put the iris under the lower lid)
    xh = torch.tensor([1.0, 0.0, 0.0], device=DEV)
    yh = F.normalize(torch.linalg.cross(gz, xh), dim=0)                            # 'up' on the eye, perpendicular to gaze
    if yh[2] < 0:
        yh = -yh
    img, _, g, _ = portrait(src)
    cam = cam_for(src, M)
    picks = cam['picks']
    iod = float(np.linalg.norm(np.subtract(picks['eye_left'], picks['eye_right'])))
    m_per_px = iod_m / iod
    rep['eyes'] = dict(source=src, mapping='projected from the composed p24 camera onto the camera-facing part of each ball')
    for n, side in (('eye_L', 'eye_left'), ('eye_R', 'eye_right')):
        v, f, uv = eye_meshes()[n]
        # the eyeball UVs are a front (orthographic) projection: front and back hemispheres share texels, so rasterise
        # the front hemisphere only (the back of the ball then shows the same dark-rimmed colours, hidden in the socket)
        cen = v.mean(0); fd = (v[f].mean(1) - cen) @ np.array([0.0, -1.0, 0.0])
        f = f[fd > 0]
        vt, ft, uvt = torch.tensor(v, device=DEV), torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
        P, _, chart = pj.uv_atlas(ctx, vt, ft, uvt, res)
        c3 = vt.mean(0)
        rb = float((vt - c3).norm(dim=1).max())
        Pf = P.reshape(-1, 3)
        d = F.normalize(Pf - c3, dim=1)
        camc = -cam['V'][:3, :3].T @ cam['V'][:3, 3]
        front = d @ F.normalize(camc - c3, dim=0)                     # 1 = facing the p24 camera
        cx, cy = picks[side]
        r_eye = 0.21 * iod
        # catch-light removal
        x0, y0 = int(cx - 1.6 * r_eye), int(cy - 1.6 * r_eye)
        patch = img[max(y0, 0):int(cy + 1.6 * r_eye), max(x0, 0):int(cx + 1.6 * r_eye)].copy()
        lum = patch.mean(-1)
        yy, xx = np.mgrid[0:patch.shape[0], 0:patch.shape[1]]
        rr = np.hypot(xx - (cx - max(x0, 0)), yy - (cy - max(y0, 0))) / r_eye
        hl = cv2.dilate(((lum > 0.6) & (rr < 0.9)).astype(np.uint8), np.ones((3, 3), np.uint8))
        fixed = cv2.inpaint((patch * 255).astype(np.uint8), hl, 4, cv2.INPAINT_TELEA).astype(np.float32) / 255
        img2 = img.copy(); img2[max(y0, 0):max(y0, 0) + patch.shape[0], max(x0, 0):max(x0, 0) + patch.shape[1]] = fixed
        disc = (rr < 0.85) & ~hl.astype(bool)
        ip = fixed[disc & (fixed.mean(-1) > 0.15)]
        iris = np.median(ip[ip.mean(1) >= np.quantile(ip.mean(1), 0.5)], 0) if len(ip) > 20 else np.array([0.4, 0.27, 0.15])
        # photo projection with the composed p24 camera: from p24 the eye seen through the opening IS her photograph
        px, _ = proj_pts(Pf, cam)
        photo = samp(torch.tensor(img2, device=DEV), px, (img2.shape[1], img2.shape[0]))
        dimg = ((px - torch.tensor([cx, cy], dtype=torch.float32, device=DEV)).norm(dim=1) / r_eye)
        # the almond openings reach above her real eye (measured in the report): the photograph continues over every
        # part of the ball the opening shows from p24 (her upper lid there), so from the front the eye region IS the photo
        w_photo = ((OPEN_R - dimg) / 0.25).clamp(0, 1) * ((front - 0.02) / 0.08).clamp(0, 1)
        it = torch.tensor(iris, dtype=torch.float32, device=DEV)
        dark = torch.tensor([0.035, 0.028, 0.022], device=DEV)
        t = ((front - 0.1) / 0.6).clamp(0, 1)[:, None]
        colr = w_photo[:, None] * photo + (1 - w_photo[:, None]) * (dark + (it - dark) * t)
        tex = colr.view(res, res, 3)
        tex = torch.where(chart[..., None], tex, pj.push_pull(tex, chart.float()))
        e8 = (tex.clamp(0, 1).cpu().numpy() * 255).round().astype(np.uint8)
        cv2.imwrite(str(A / f'albedo_{n}.png'), cv2.cvtColor(e8, cv2.COLOR_RGB2BGR))
        rep['eyes'][n] = dict(iris_rgb=[float(c) for c in iris], iris_hex='#%02x%02x%02x' % tuple(int(c * 255) for c in iris),
                              ball_radius_m=rb, photo_disc_angular_radius_deg=float(math.degrees(math.asin(min(1.0, r_eye * m_per_px / rb)))),
                              catchlight_px=int(hl.sum()))
    rep['eyes']['wiring'] = ('albedo_eye_L.png / albedo_eye_R.png: Image Texture (sRGB) on each eyeball\'s own UVMap -> Base Color of '
                             'the eyeball material, under the existing glossy cornea; drop the procedural iris and the painted lid line')


def orbit(ctx, M, vt, ft, uvt, a8, yaws=(-70, -35, 0, 35, 70), pitches=(-25, 0, 30)):
    """Turntable of the textured head + eyes around the p24 composed camera (yaw about canonical z through the head centre)."""
    import nvdiffrast.torch as dr
    tex = torch.tensor(a8, dtype=torch.float32, device=DEV) / 255
    em = eye_meshes()
    meshes = [(vt, ft, uvt, tex)] + [(torch.tensor(v_, device=DEV), torch.tensor(f_, device=DEV), torch.tensor(uv_, device=DEV),
               torch.tensor(cv2.cvtColor(cv2.imread(str(A / f'albedo_{n}.png')), cv2.COLOR_BGR2RGB), dtype=torch.float32, device=DEV) / 255)
              for n, (v_, f_, uv_) in em.items()]
    ctr = vt.mean(0).cpu().numpy()
    base = cam_for('p24', M)
    rows = []
    for pt in pitches:
        row = []
        for yw in yaws:
            a, b = math.radians(yw), math.radians(pt)
            Rz = np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])
            Rx = np.array([[1, 0, 0], [0, math.cos(b), -math.sin(b)], [0, math.sin(b), math.cos(b)]])
            Rw = Rx @ Rz; T = np.eye(4); T[:3, :3] = Rw; T[:3, 3] = ctr - Rw @ ctr
            cam = dict(base); cam['V'] = base['V'] @ torch.tensor(T, dtype=torch.float32, device=DEV)
            vs, fs, uvs, tid, off = [], [], [], [], 0
            for i, (v_, f_, uv_, _) in enumerate(meshes):
                vs.append(v_); fs.append(f_ + off); uvs.append(uv_); tid.append(torch.full((len(f_),), i, device=DEV)); off += len(v_)
            V = torch.cat(vs); Fc = torch.cat(fs).int().contiguous(); UV = torch.cat(uvs); TID = torch.cat(tid)
            clip, rast, db, _ = raster(ctx, V, Fc, cam)
            t, td = dr.interpolate(UV[None], rast, Fc, rast_db=db, diff_attrs='all')
            tri = rast[0, ..., 3].long() - 1
            out = torch.full((cam['wh'][1], cam['wh'][0], 3), 0.1, device=DEV)
            for i, (_, _, _, t_) in enumerate(meshes):
                c = dr.texture(t_[None].contiguous(), t, td, filter_mode='linear-mipmap-linear')[0]
                out = torch.where(((tri >= 0) & (TID[tri.clamp_min(0)] == i))[..., None], c, out)
            row.append(out.clamp(0, 1).cpu().numpy())
        rows.append(np.concatenate(row, 1))
    cv2.imwrite(str(OUT / 'orbit.jpg'), cv2.cvtColor((np.concatenate(rows, 0) * 255).astype(np.uint8), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])


def sheet(ctx, M, vt, ft, uvt, a8):
    """real portrait | new head + her eyes | previous (v31m head tile + flat iris eyes), from p24 and p49 composed cameras."""
    import nvdiffrast.torch as dr
    new = torch.tensor(a8, dtype=torch.float32, device=DEV) / 255
    prev_p = A / 'albedo_head_paint_4k_v31m.png'
    prev = torch.tensor(cv2.cvtColor(cv2.imread(str(prev_p)), cv2.COLOR_BGR2RGB), dtype=torch.float32, device=DEV) / 255
    em = eye_meshes()
    etex = {n: torch.tensor(cv2.cvtColor(cv2.imread(str(A / f'albedo_{n}.png')), cv2.COLOR_BGR2RGB), dtype=torch.float32, device=DEV) / 255 for n in em}
    rows, metrics = [], {}
    SS = 2
    for pid in ('p24', 'p49'):
        cam = cam_for(pid, M)
        cam['K'] = cam['K'].clone(); cam['K'][:2] *= SS; cam['wh'] = [cam['wh'][0] * SS, cam['wh'][1] * SS]
        img, core, _, _ = portrait(pid)
        img = cv2.resize(img, tuple(cam['wh']), interpolation=cv2.INTER_CUBIC)
        core = cv2.resize(core, tuple(cam['wh']), interpolation=cv2.INTER_NEAREST)
        tiles = [torch.tensor(img, device=DEV)]
        masks = []
        for which in ('new', 'prev'):
            meshes = [(vt, ft, uvt, new if which == 'new' else prev)]
            for n, (v_, f_, uv_) in em.items():
                t_ = etex[n] if which == 'new' else torch.tensor([[[0.40, 0.29, 0.16]]], device=DEV).expand(4, 4, 3).contiguous()
                meshes.append((torch.tensor(v_, device=DEV), torch.tensor(f_, device=DEV), torch.tensor(uv_, device=DEV), t_))
            # composite meshes with a shared depth test: rasterise all in one go
            vs, fs, uvs, offs = [], [], [], 0
            tex_id = []
            for i, (v_, f_, uv_, t_) in enumerate(meshes):
                vs.append(v_); fs.append(f_ + offs); uvs.append(uv_); tex_id.append(torch.full((len(f_),), i, device=DEV)); offs += len(v_)
            V = torch.cat(vs); Fc = torch.cat(fs).int().contiguous(); UV = torch.cat(uvs); TID = torch.cat(tex_id)
            clip, rast, db, _ = raster(ctx, V, Fc, cam)
            t, td = dr.interpolate(UV[None], rast, Fc, rast_db=db, diff_attrs='all')
            tri = rast[0, ..., 3].long() - 1
            out = torch.full((cam['wh'][1], cam['wh'][0], 3), 0.1, device=DEV)
            for i, (_, _, _, t_) in enumerate(meshes):
                c = dr.texture(t_[None].contiguous(), t, td, filter_mode='linear-mipmap-linear')[0]
                m = (tri >= 0) & (TID[tri.clamp_min(0)] == i)
                out = torch.where(m[..., None], c, out)
            tiles.append(out); masks.append(((tri >= 0) & (TID[tri.clamp_min(0)] == 0)).cpu().numpy())
            eyevis = [((tri >= 0) & (TID[tri.clamp_min(0)] == j)).cpu().numpy() for j in range(3)]
        # colour on the skin: pixels the head covers in both renders and the portrait's matte; eyes excluded
        mk = masks[0] & masks[1] & (core > 0.5)
        for k in ('eye_left', 'eye_right'):
            ex, ey_ = cam['picks'][k]
            yy, xx = np.mgrid[0:mk.shape[0], 0:mk.shape[1]]
            iod = float(np.linalg.norm(np.subtract(cam['picks']['eye_left'], cam['picks']['eye_right'])))
            mk &= np.hypot(xx - ex * SS, yy - ey_ * SS) > 0.35 * iod * SS
        def lab(t):
            a = (t.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8) if torch.is_tensor(t) else (t * 255).astype(np.uint8)
            L_ = cv2.cvtColor(a, cv2.COLOR_RGB2LAB).astype(np.float32)[mk]
            ch = np.hypot(L_[:, 1] - 128, L_[:, 2] - 128)
            return dict(L=float(L_[:, 0].mean() / 2.55), chroma=float(ch.mean()), chroma_p90=float(np.quantile(ch, 0.9)))
        metrics[pid] = dict(real=lab(img), new=lab(tiles[1]), previous=lab(tiles[2]), pixels=int(mk.sum()))
        if pid == 'p24':
            iod = float(np.linalg.norm(np.subtract(cam['picks']['eye_left'], cam['picks']['eye_right'])))
            op = {}
            for i, (n, k) in enumerate((('eye_L', 'eye_left'), ('eye_R', 'eye_right'))):
                ys, xs = np.nonzero(eyevis[i + 1])
                ex, ey_ = cam['picks'][k]
                op[n] = dict(centre_offset_iod=[float((xs.mean() / SS - ex) / iod), float((ys.mean() / SS - ey_) / iod)],
                             top_above_eye_iod=float((ey_ - ys.min() / SS) / iod), bottom_below_eye_iod=float((ys.max() / SS - ey_) / iod),
                             width_iod=float((xs.max() - xs.min()) / SS / iod), height_iod=float((ys.max() - ys.min()) / SS / iod))
            metrics['eye_openings_seen_from_p24'] = op
        row = (np.concatenate([x_.clamp(0, 1).cpu().numpy() for x_ in tiles], 1) * 255).astype(np.uint8)
        for k, txt in enumerate((pid + ' real (cast-corrected)', 'v3.1 head: re-projected + her real eyes', 'previous (v3.1m head, procedural eyes)')):
            cv2.putText(row, txt, (k * cam['wh'][0] + 8, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 0), 2)
        rows.append(row)
    Wm = max(r_.shape[1] for r_ in rows)
    s = np.concatenate([np.pad(r_, ((0, 0), (0, Wm - r_.shape[1]), (0, 0))) for r_ in rows], 0)
    cv2.imwrite(str(OUT / 'closeup_sheet.jpg'), cv2.cvtColor(s, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 93])
    for i, r_ in enumerate(rows):
        cv2.imwrite(str(OUT / f'closeup_{("p24", "p49")[i]}.jpg'), cv2.cvtColor(r_, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 93])
    rp = json.loads((OUT / 'report.json').read_text()); rp['colour_on_skin_Lab'] = metrics
    (OUT / 'report.json').write_text(json.dumps(rp, indent=1))


if __name__ == '__main__':
    main()
