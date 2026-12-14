"""Phase 1: paint the mesh's UV texture from the generator's conditioning keyframes.

  env/run base python -m emma3d.paint.project [--mesh data/out/gen/BEST/walk/emma_walk_mesh.glb] [--reg data/out/refine/best_walk]
                                              [--res 4096] [--out data/out/paint]

Per keyframe (a food-camera frame the generator was conditioned on; rigid floor pose from emma3d.refine registration):
  crop camera (1024 px virtual pinhole crop) -> mesh rasterised in it (nvdiffrast) -> silhouette warp of the real crop
  onto the mesh outline (refine.align) -> white balance to neutral on her white fur.
Per texel (UV atlas rasterised once: 3D point + normal per texel):
  visible (depth test), inside her warped mask, score = cos(normal, view) x footprint^2 x distance from the mask edge
  x frame sharpness. Scores are smoothed over the atlas, the texel takes ONE keyframe (argmax), never an average.
  Seams: one colour offset per keyframe, fitted so neighbouring texels from different keyframes agree.
  Unseen texels: generated albedo + the seen-minus-generated residual diffused in by push-pull (low frequency only),
  so the generator's detail stays and its colour is pulled to hers. source_map.png says which keyframe or 'filled'.
Gate: the textured mesh rendered from each keyframe's own camera vs that (warped) frame, generated albedo alongside.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
DEV = 'cuda'
CROP = 1024
T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float32)


def load_mesh(path):
    """GLB (y-up) -> vertices in the generator's z-up asset frame (as emma3d.gen.render.TexMesh), faces, uv (v flipped to
    image rows), the baked base-colour texture (float RGB)."""
    import trimesh
    m = trimesh.load(str(path), force='mesh', process=False)
    v = np.asarray(m.vertices, np.float32) @ T_UP.T
    uv = np.asarray(m.visual.uv, np.float32).copy(); uv[:, 1] = 1 - uv[:, 1]
    tex = np.asarray(m.visual.material.baseColorTexture.convert('RGB'), np.float32) / 255
    return m, v, np.asarray(m.faces, np.int32), uv, tex


def vertex_normals(v, f):
    vn = torch.zeros_like(v)
    fn = torch.linalg.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    for k in range(3):
        vn.index_add_(0, f[:, k].long(), fn)
    return F.normalize(vn, dim=1)


def uv_atlas(ctx, v, f, uv, res):
    """Rasterise the UV layout: per texel the 3D point, normal and a chart mask."""
    import nvdiffrast.torch as dr
    clip = torch.cat([uv * 2 - 1, torch.zeros_like(uv[:, :1]), torch.ones_like(uv[:, :1])], 1)[None].contiguous()
    rast, _ = dr.rasterize(ctx, clip, f, (res, res))
    P, _ = dr.interpolate(v[None], rast, f)
    N, _ = dr.interpolate(vertex_normals(v, f)[None], rast, f)
    return P[0], F.normalize(N[0], dim=-1), rast[0, ..., 3] > 0


def to_cam(X, V):
    return X @ V[:3, :3].T + V[:3, 3]


def raster_view(ctx, Xc, f, K, res, near=0.02, far=20.0):
    """Rasterise camera-frame vertices with pinhole K (gsplat pixel convention) at res x res: coverage and depth."""
    import nvdiffrast.torch as dr
    z = Xc[:, 2:3]
    u = Xc[:, :2] / z.clamp_min(1e-6) * torch.stack([K[0, 0], K[1, 1]]) + torch.stack([K[0, 2], K[1, 2]])
    ndc = u / res * 2 - 1
    zn = (z - near) / (far - near) * 2 - 1
    clip = torch.cat([ndc * z, zn * z, z], 1)[None].contiguous()
    rast, _ = dr.rasterize(ctx, clip, f, (res, res))
    depth, _ = dr.interpolate(z[None].contiguous(), rast, f)
    return rast[0, ..., 3] > 0, depth[0, ..., 0]


def sample(img, u, res, mode='bilinear'):
    g = (u / res * 2 - 1)[None, None]
    return F.grid_sample(img.permute(2, 0, 1)[None], g, mode=mode, align_corners=False)[0, :, 0].T


def push_pull(val, w, levels=9):
    """Fill where w == 0 from weighted neighbours, coarse to fine (val (H,W,C), w (H,W))."""
    vs, ws = [val * w[..., None]], [w]
    for _ in range(levels):
        vs.append(F.avg_pool2d(vs[-1].permute(2, 0, 1)[None], 2)[0].permute(1, 2, 0))
        ws.append(F.avg_pool2d(ws[-1][None, None], 2)[0, 0])
    out = vs[-1] / ws[-1].clamp_min(1e-8)[..., None]
    for lv in range(levels - 1, -1, -1):
        up = F.interpolate(out.permute(2, 0, 1)[None], size=ws[lv].shape, mode='bilinear', align_corners=False)[0].permute(1, 2, 0)
        cur = vs[lv] / ws[lv].clamp_min(1e-8)[..., None]
        a = ws[lv].clamp(0, 1)[..., None]
        out = a * cur + (1 - a) * up
    return out


def blur_masked(x, m, sigma):
    """Normalised Gaussian blur of x (H,W,C) restricted to mask m (H,W)."""
    k = int(3 * sigma) * 2 + 1
    t = torch.arange(k, device=x.device, dtype=torch.float32) - k // 2
    g = torch.exp(-t ** 2 / (2 * sigma ** 2)); g = g / g.sum()
    def conv(y):
        y = F.conv2d(y, g.view(1, 1, 1, -1).expand(y.shape[1], 1, 1, k), padding=(0, k // 2), groups=y.shape[1])
        return F.conv2d(y, g.view(1, 1, -1, 1).expand(y.shape[1], 1, k, 1), padding=(k // 2, 0), groups=y.shape[1])
    mf = m.float()[None, None]
    num = conv((x * m[..., None]).permute(2, 0, 1)[None])
    den = conv(mf)
    return (num / den.clamp_min(1e-6))[0].permute(1, 2, 0) * m[..., None]


class Keyframe:
    def __init__(self, rec, row, v_model, f, ctx, v_world=None):
        """v_world: this sighting's POSED mesh vertices on the tile floor (rig track); then the rigid pose is not used."""
        from emma3d.refine import align
        from emma3d.refine import register as rg
        from emma3d.refine.frames import load_crop
        self.id, self.rec = rec['id'], rec
        c = load_crop(row, CROP)
        Vw = torch.tensor(c['Vw'], dtype=torch.float32, device=DEV)
        if v_world is None:
            self.V = Vw @ rg.pose_mats(torch.tensor([rec['pose']], dtype=torch.float32, device=DEV))[0]
            self.Xc = to_cam(v_model, self.V)
        else:
            self.V = Vw
            self.Xc = to_cam(v_world, Vw)
        self.K = torch.tensor(c['K'], dtype=torch.float32, device=DEV)
        cov, self.depth = raster_view(ctx, self.Xc, f, self.K, CROP)
        img = torch.tensor(c['img'], dtype=torch.float32, device=DEV) / 255
        mask = torch.tensor(c['mask'], dtype=torch.float32, device=DEV) / 255
        valid = torch.tensor(c['valid'], dtype=torch.float32, device=DEV)
        D, st = align.silhouette_warp(mask[None], valid[None], cov.float()[None])
        self.warp = {k: float(v[0]) for k, v in st.items()}
        self.img = align.apply(img.permute(2, 0, 1)[None], D)[0].permute(1, 2, 0)
        self.mask = align.apply(mask[None, None], D)[0, 0] > 0.5
        self.valid = align.apply(valid[None, None], D)[0, 0] > 0.99
        self.cov = cov
        self.edge = torch.tensor(cv2.distanceTransform(self.mask.cpu().numpy().astype(np.uint8), cv2.DIST_L2, 5), device=DEV)
        self.sharp = float(row.get('sharpness_native') or 1.0)
        self.edge_min = 0.0
        self.view = row.get('view')

    def white(self):
        px = self.img[self.mask & self.valid & (self.edge > 6)]
        lum = px.mean(1)
        chroma = (px.max(1).values - px.min(1).values) / px.max(1).values.clamp_min(1e-3)
        sel = (lum > torch.quantile(lum, 0.8)) & (chroma < torch.quantile(chroma, 0.5))
        return px[sel].mean(0)

    def project(self, P, N):
        """Per texel: colour, score."""
        Xc = to_cam(P, self.V)
        z = Xc[:, 2]
        u = Xc[:, :2] / z.clamp_min(1e-6)[:, None] * torch.stack([self.K[0, 0], self.K[1, 1]]) + torch.stack([self.K[0, 2], self.K[1, 2]])
        inside = (u[:, 0] >= 0) & (u[:, 0] < CROP) & (u[:, 1] >= 0) & (u[:, 1] < CROP)
        dz = sample(self.depth[..., None], u, CROP, 'nearest')[:, 0]
        vis = inside & (z <= dz * 1.01 + 0.003) & (sample(self.cov.float()[..., None], u, CROP, 'nearest')[:, 0] > 0.5)
        m = sample((self.mask & self.valid).float()[..., None], u, CROP, 'nearest')[:, 0] > 0.5
        e = sample(self.edge[..., None], u, CROP, 'nearest')[:, 0]
        cam = -self.V[:3, :3].T @ self.V[:3, 3]
        d = F.normalize(cam[None] - P, dim=1)
        cos = (N * d).sum(1)
        fp = self.K[0, 0] / z.clamp_min(1e-3)
        s = vis.float() * m.float() * ((cos - 0.2) / 0.8).clamp(0, 1) ** 2 * (fp / 1000) ** 2 * (e / 12).clamp(0, 1) * self.q \
            * (e > self.edge_min).float()   # never paint from the mask's fringe (background leaks in there)
        return sample(self.img, u, CROP), s


def render_tex(ctx, kf, f, uvt, tex):
    """Textured mesh in a keyframe's camera at CROP: rgb, coverage."""
    import nvdiffrast.torch as dr
    z = kf.Xc[:, 2:3]
    u = kf.Xc[:, :2] / z.clamp_min(1e-6) * torch.stack([kf.K[0, 0], kf.K[1, 1]]) + torch.stack([kf.K[0, 2], kf.K[1, 2]])
    clip = torch.cat([(u / CROP * 2 - 1) * z, ((z - 0.02) / 19.98 * 2 - 1) * z, z], 1)[None].contiguous()
    rast, db = dr.rasterize(ctx, clip, f, (CROP, CROP))
    t, td = dr.interpolate(uvt[None], rast, f, rast_db=db, diff_attrs='all')
    col = dr.texture(tex[None].contiguous(), t, td, filter_mode='linear-mipmap-linear')
    return col[0], rast[0, ..., 3] > 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', default=str(ROOT / 'data/out/gen/BEST/walk/emma_walk_mesh.glb'))
    ap.add_argument('--asset-frame', default=None, help='asset_frame.json of a rest mesh (not used for the generated mesh)')
    ap.add_argument('--reg', default=str(ROOT / 'data/out/refine/best_walk'))
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--smooth', type=float, default=64.0, help='label smoothing sigma, texels at 4096')
    ap.add_argument('--head-boost', type=float, default=3.0)
    ap.add_argument('--out', default=str(ROOT / 'data/out/paint'))
    a = ap.parse_args()
    import nvdiffrast.torch as dr
    from emma3d.refine import register as rg
    from emma3d.refine.frames import index_rows
    from emma3d.refine.fuse import generator_input_ids
    from emma3d.refine.splat import load_ply
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    log = lambda *x: print(f'[{time.time() - t0:5.0f}s]', *x, flush=True)
    reg = json.loads((Path(a.reg) / 'registrations.json').read_text())
    a0 = rg.prepare_asset(load_ply(reg['asset']))
    s = reg['scale_tiles_per_unit']
    m, v, f, uv, gen_tex = load_mesh(a.mesh)
    v_model = (torch.tensor(v, device=DEV) - a0.offset) * s
    f_t, uv_t = torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
    ctx = dr.RasterizeCudaContext()
    P, N, chart = uv_atlas(ctx, v_model, f_t, uv_t, a.res)
    sel = chart.flatten()
    Pf, Nf = P.reshape(-1, 3)[sel], N.reshape(-1, 3)[sel]
    log(f'mesh {len(v)} verts / {len(f)} faces, atlas {a.res}^2 with {int(sel.sum())} chart texels')
    rows = {r['id']: r for r in index_rows()}
    gin = generator_input_ids(reg['asset'])
    recs = [x for x in reg['frames'] if x['id'] in gin]
    kfs = [Keyframe(r_, rows[r_['id']], v_model, f_t, ctx) for r_ in recs]
    sharp_ref = float(np.median([k.sharp for k in kfs]))
    for k in kfs:
        k.q = float(np.clip(k.sharp / sharp_ref, 0.4, 1.3))
    whites = torch.stack([k.white() for k in kfs])
    target = whites.mean()
    for k, w in zip(kfs, whites):
        k.gain = target / w
        k.img = (k.img * k.gain).clamp(0, 1)
    log(f'{len(kfs)} keyframes; mesh IoU after warp ' + ', '.join(f"{k.warp['iou_after']:.2f}" for k in kfs) + f'; white target {float(target):.3f}')
    # project
    cols, scores = [], []
    for k in kfs:
        c, sc = k.project(Pf, Nf)
        cols.append(c.half()); scores.append(sc)
    S = torch.stack(scores, 1)                                        # (T,K)
    # her face: in the head region prefer keyframes that look at her front (sharp, unoccluded face)
    phi = math.radians(reg['phi0_deg'])
    fwd = torch.tensor([math.cos(phi), math.sin(phi), 0.0], device=DEV)
    t_ = Pf @ fwd
    head = (t_ > torch.quantile(t_[::97], 0.85)) & (Pf[:, 2] > torch.quantile(Pf[::97, 2], 0.5))
    front = torch.tensor([1.0 if (k.view or '').startswith('front') else 0.0 for k in kfs], device=DEV)
    S = S * (1 + a.head_boost * head.float()[:, None] * front[None])
    log(f'head region: {float(head.float().mean()):.3f} of chart texels; front keyframes ' + str([k.view for k in kfs if (k.view or '').startswith('front')]))
    R = a.res
    Smap = torch.zeros(R * R, len(kfs), device=DEV); Smap[sel] = S
    Ssm = blur_masked(Smap.view(R, R, -1), chart, a.smooth * R / 4096).reshape(-1, len(kfs))[sel]
    Ssm = Ssm * (S > 0)                                               # only keyframes that really see the texel
    best, lab = Ssm.max(1)
    seen = best > 0
    C = torch.stack(cols, 1)                                          # (T,K,3)
    col = C[torch.arange(len(lab), device=DEV), lab].float()
    log(f'seen texels {float(seen.float().mean()):.3f} of the atlas; per keyframe share ' +
        ', '.join(f'{float(((lab == j) & seen).float().mean()):.3f}' for j in range(len(kfs))))
    # seam levelling: one offset per keyframe, from 4-neighbour texel pairs with different labels
    labmap = torch.full((R, R), -1, dtype=torch.long, device=DEV); labmap.view(-1)[sel] = torch.where(seen, lab, torch.full_like(lab, -1))
    colmap = torch.zeros(R * R, 3, device=DEV); colmap[sel] = col; colmap = colmap.view(R, R, 3)
    A, b = [], []
    Kn = len(kfs)
    for dy, dx in ((0, 1), (1, 0)):
        l1, l2 = labmap[:R - dy, :R - dx], labmap[dy:, dx:]
        c1, c2 = colmap[:R - dy, :R - dx], colmap[dy:, dx:]
        mm = (l1 >= 0) & (l2 >= 0) & (l1 != l2)
        i1, i2, d = l1[mm], l2[mm], (c2[mm] - c1[mm])                  # want o[i1] - o[i2] = c2 - c1
        A.append(torch.stack([i1, i2], 1)); b.append(d)
    pairs, diff = torch.cat(A), torch.cat(b)
    M = torch.zeros(len(pairs), Kn, device=DEV)
    M[torch.arange(len(pairs)), pairs[:, 0]] = 1; M[torch.arange(len(pairs)), pairs[:, 1]] = -1
    reg_ = 1e-2 * len(pairs) / Kn
    off = torch.linalg.solve(M.T @ M + reg_ * torch.eye(Kn, device=DEV), M.T @ diff)   # (K,3), ridge keeps the mean near 0
    col = (col + off[lab]).clamp(0, 1)
    log('seam offsets ' + str(off.cpu().numpy().round(3).tolist()) + f' from {len(pairs)} seam pairs')
    # fill: generated albedo + diffused (real - generated) residual where unseen, then dilate into the gutter
    gen = F.interpolate(torch.tensor(gen_tex, device=DEV).permute(2, 0, 1)[None], (R, R), mode='bilinear', antialias=True, align_corners=False)[0].permute(1, 2, 0)
    gen_lo = blur_masked(gen, chart, 32 * R / 4096)
    real = torch.zeros(R * R, 3, device=DEV); real[sel] = col; real = real.view(R, R, 3)
    wseen = torch.zeros(R * R, device=DEV); wseen[sel] = seen.float(); wseen = wseen.view(R, R)
    real_lo = blur_masked(real, wseen > 0, 32 * R / 4096)
    resid = push_pull(real_lo - gen_lo, wseen)
    filled = (gen + resid).clamp(0, 1)
    albedo = torch.where((wseen > 0)[..., None], real, filled)
    albedo = torch.where(chart[..., None], albedo, push_pull(albedo, chart.float()))   # gutter
    srcmap = torch.full((R, R), -2, dtype=torch.long, device=DEV)
    srcmap.view(-1)[sel] = torch.where(seen, lab, torch.full_like(lab, -1))
    # save texture + source map
    a8 = (albedo.clamp(0, 1).cpu().numpy() * 255).round().astype(np.uint8)
    cv2.imwrite(str(out / 'albedo_4k.png'), cv2.cvtColor(a8, cv2.COLOR_RGB2BGR))
    rng = np.random.default_rng(3)
    pal = (rng.uniform(0.3, 1.0, (Kn, 3)) * 255).astype(np.uint8)
    sm = np.zeros((R, R, 3), np.uint8); smn = srcmap.cpu().numpy()
    for j in range(Kn):
        sm[smn == j] = pal[j]
    sm[smn == -1] = (90, 0, 90)
    cv2.imwrite(str(out / 'source_map.png'), cv2.cvtColor(sm, cv2.COLOR_RGB2BGR))
    # per-keyframe projection layers for hand painting: RGBA, alpha = that keyframe's confidence (before selection)
    (out / 'layers').mkdir(exist_ok=True)
    smax = S.max(0).values.clamp_min(1e-8)
    for j, k in enumerate(kfs):
        lay = torch.zeros(R * R, 4, device=DEV)
        lay[sel, :3] = (C[:, j].float() + off[j]).clamp(0, 1)
        lay[sel, 3] = (S[:, j] / smax[j]).clamp(0, 1).sqrt()
        l8 = (lay.view(R, R, 4).cpu().numpy() * 255).round().astype(np.uint8)
        cv2.imwrite(str(out / 'layers' / f'{j}_{k.view}_{k.id[3:]}.png'), cv2.cvtColor(l8, cv2.COLOR_RGBA2BGRA))
    legend = dict(colours={k.id: pal[j].tolist() for j, k in enumerate(kfs)}, filled=[90, 0, 90], outside_charts=[0, 0, 0],
                  shares={k.id: float(((lab == j) & seen).float().mean()) for j, k in enumerate(kfs)},
                  filled_share=float((~seen).float().mean()), note='share = fraction of chart texels')
    (out / 'source_map_legend.json').write_text(json.dumps(legend, indent=1))
    # gate: own view, painted vs generated
    from emma3d.refine.fuse import Dino
    from emma3d.refine.progressive import grad_energy, square_crop
    dino = Dino()
    gen_t = torch.tensor(gen_tex, device=DEV)
    rows_out = []
    (out / 'closeups').mkdir(exist_ok=True)
    gen_R = gen
    for j, k in enumerate(kfs):
        rec = dict(id=k.id, view=k.view, warp_iou=k.warp['iou_after'])
        imgs = {}
        single = torch.zeros(R * R, 3, device=DEV); single[sel] = torch.where((S[:, j] > 0)[:, None], C[:, j].float(), gen_R.reshape(-1, 3)[sel])
        single = single.view(R, R, 3)
        for name, tex in (('generated', gen_t), ('single_keyframe', single), ('painted', albedo)):
            rgb, cov = render_tex(ctx, k, f_t, uv_t, tex)
            P_ = cov & k.mask & k.valid & (k.edge > 3)
            g = ((rgb * k.img)[P_].sum(0) + 0.05) / ((rgb * rgb)[P_].sum(0) + 0.05)   # same per-frame gain fit for every texture
            r = (rgb * g).clamp(0, 1)
            mse = float(((r - k.img) ** 2).mean(-1)[P_].mean())
            inner = P_ & (k.edge > 8)
            Pm = P_.float()[..., None]
            cover = F.avg_pool2d(square_crop(Pm, P_, 448, 0.0)[..., 0][None, None], 14)[0, 0].flatten() > 0.5
            fa, fb = dino.tokens(square_crop(r, P_, 448)), dino.tokens(square_crop(k.img, P_, 448))
            rec[name] = dict(psnr=10 * math.log10(1 / max(mse, 1e-10)), dino=float((1 - (fa * fb).sum(-1))[cover].mean()),
                             sharpness=grad_energy(r, inner) / max(grad_energy(k.img, inner), 1e-8))
            imgs[name] = torch.where(cov[..., None], r, k.img * 0.25)
        rows_out.append(rec)
        tile = np.concatenate([k.img.cpu().numpy(), imgs['painted'].cpu().numpy(), imgs['generated'].cpu().numpy()], 1)
        tile = (tile.clip(0, 1) * 255).astype(np.uint8)
        for x0, txt in ((0, 'real (warped, white-balanced)'), (CROP, 'painted texture'), (2 * CROP, 'generated albedo (gain-matched)')):
            cv2.putText(tile, txt, (x0 + 12, 36), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 0), 2)
        cv2.imwrite(str(out / 'closeups' / f'{k.id}.jpg'), cv2.cvtColor(tile, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
        log(f"gate {k.id[3:22]} ({k.view}): single PSNR {rec['single_keyframe']['psnr']:.1f} DINO {rec['single_keyframe']['dino']:.3f} | painted PSNR {rec['painted']['psnr']:.1f} DINO {rec['painted']['dino']:.3f} sharp {rec['painted']['sharpness']:.2f}"
            f" | generated PSNR {rec['generated']['psnr']:.1f} DINO {rec['generated']['dino']:.3f} sharp {rec['generated']['sharpness']:.2f}")
    (out / 'own_view.json').write_text(json.dumps(dict(mesh=a.mesh, reg=a.reg, res=R, keyframes=rows_out), indent=1))
    # textured glb (y-up, original vertices / uvs) and a turntable
    from PIL import Image
    import trimesh
    m.visual.material.baseColorTexture = Image.fromarray(a8)
    m.export(str(out / 'emma_textured.glb'))
    turntable(out, ctx, torch.tensor(v, device=DEV), f_t, uv_t, albedo, gen_t)
    log('done')


def turntable(out, ctx, v_asset, f, uvt, albedo, gen, W=900, H=700, n=144):
    """Viewer-like framing (30 deg elevation, 40 deg vertical fov, 2.6 x radius), painted | generated, 900x700 each."""
    import imageio
    import nvdiffrast.torch as dr
    c = (v_asset.max(0).values + v_asset.min(0).values) / 2
    radius = float(((v_asset.max(0).values - v_asset.min(0).values) / 2).norm())
    fy = (H / 2) / math.tan(math.radians(20))
    frames = []
    for i in range(n):
        az, el = 2 * math.pi * i / n, math.radians(30)
        eye = c + radius * 2.6 * torch.tensor([math.cos(el) * math.sin(az), math.cos(el) * math.cos(az), math.sin(el)], device=DEV)
        fwd = F.normalize(c - eye, dim=0); right = F.normalize(torch.linalg.cross(fwd, torch.tensor([0., 0, 1], device=DEV)), dim=0)
        down = torch.linalg.cross(fwd, right)
        Rm = torch.stack([right, down, fwd])
        Xc = (v_asset - eye) @ Rm.T
        z = Xc[:, 2:3]
        u = torch.cat([Xc[:, :1] / z * fy + W / 2, Xc[:, 1:2] / z * fy + H / 2], 1)
        clip = torch.cat([(u[:, :1] / W * 2 - 1) * z, (u[:, 1:2] / H * 2 - 1) * z, ((z - 0.01) / 10 * 2 - 1) * z, z], 1)[None].contiguous()
        rast, db = dr.rasterize(ctx, clip, f, (H, W))
        t, td = dr.interpolate(uvt[None], rast, f, rast_db=db, diff_attrs='all')
        row = []
        for tex in (albedo, gen):
            col = dr.texture(tex[None].contiguous(), t, td, filter_mode='linear-mipmap-linear')[0]
            col = torch.where(rast[0, ..., 3:] > 0, col, torch.tensor([0.106, 0.106, 0.122], device=DEV))
            col = dr.antialias(col[None].contiguous(), rast, clip, f)[0]
            row.append((col.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8))
        frames.append(np.concatenate(row, 1))
    imageio.mimsave(out / 'turntable.mp4', frames, fps=24, quality=8)
    cv2.imwrite(str(out / 'turntable_sheet.jpg'), cv2.cvtColor(np.concatenate(frames[::n // 4], 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])


if __name__ == '__main__':
    main()
