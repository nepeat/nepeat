"""Phase 1b: paint like a texture artist from photo references: few large anatomical regions, ONE keyframe each,
a local image alignment per (region, keyframe), and blending only in a wide 3D feather at region borders.

  env/run base python -m emma3d.paint.regions [--mesh ...] [--reg data/out/refine/best_walk] [--res 4096] [--out data/out/paint]

Regions: emma3d.fur.body's region labels for this asset (body frame: x nose, y her left, z up, tiles), split by side
and by limb: left / right flank, back and top, chest and ruff, face, top of head, each ear, each leg (outer side),
tail (each side), hindquarters (each side); belly, paws' soles and inner legs are filled.
Per region: the keyframe with the best (frontal x footprint x sharpness x coverage) score, with a preference for the
keyframe a neighbouring region already uses when it is nearly as good. Then a rigid ECC alignment (cv2.findTransformECC, rotation + translation; affine was unstable) that
moves the real crop so the region's interior structure lands on the generated render of that region (accepted only if
small and if it raises the correlation). Texels of a region that its keyframe does not see are filled.
Borders: one colour offset per region (least squares on border pairs) and a 3D feather of width --feather tiles.
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import time
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from . import project as pj

ROOT = Path(__file__).resolve().parents[2]
DEV = 'cuda'
NAMES = ['filled', 'flank_L', 'flank_R', 'back_top', 'chest', 'face', 'head_top', 'ear_L', 'ear_R',
         'leg_FL', 'leg_FR', 'leg_HL', 'leg_HR', 'tail_L', 'tail_R', 'hind_L', 'hind_R']
NID = {n: i for i, n in enumerate(NAMES)}


def label_regions(Pb, Nb):
    """Pb, Nb: texel points / normals in the body frame (tiles)."""
    from emma3d.fur import body as fb
    r0 = fb._regions_walk(Pb, Nb)
    R = fb.RID
    x, y, z = Pb.unbind(1)
    L = y > 0
    out = torch.zeros_like(r0)
    side = lambda a, b: torch.where(L, NID[a], NID[b])
    m = r0 == R['back']
    out[m] = torch.where(Nb[m, 2] > 0.6, NID['back_top'], side('flank_L', 'flank_R')[m])
    out[r0 == R['chest']] = NID['chest']
    out[r0 == R['head']] = torch.where(Nb[r0 == R['head'], 0] > 0.3, NID['face'], NID['head_top'])
    f = r0 == R['face']
    out[f] = NID['face']
    ears = f & (z > 0.45)
    out[ears] = side('ear_L', 'ear_R')[ears]
    hq = r0 == R['britches']
    out[hq] = side('hind_L', 'hind_R')[hq]
    tl = r0 == R['tail']
    out[tl] = torch.where(Nb[tl, 1] > 0, NID['tail_L'], NID['tail_R'])
    lg = (r0 == R['leg']) | (r0 == R['paw'])
    front = x > -0.05
    outer = (Nb[:, 1] * torch.sign(y)) > -0.1                       # normal not pointing to the midline
    for nm, sel in (('leg_FL', front & L), ('leg_FR', front & ~L), ('leg_HL', ~front & L), ('leg_HR', ~front & ~L)):
        out[lg & sel & outer] = NID[nm]
    out[lg & ~outer] = NID['filled']                                 # inner legs
    out[(r0 == R['paw']) & (Nb[:, 2] < -0.5)] = NID['filled']        # soles
    out[r0 == R['belly']] = NID['filled']
    return out


def region_mask_in_view(ctx, kf, f, face_region, rid):
    """Pixels of the keyframe crop covered by mesh faces of region rid (visible ones)."""
    import nvdiffrast.torch as dr
    z = kf.Xc[:, 2:3]
    u = kf.Xc[:, :2] / z.clamp_min(1e-6) * torch.stack([kf.K[0, 0], kf.K[1, 1]]) + torch.stack([kf.K[0, 2], kf.K[1, 2]])
    clip = torch.cat([(u / pj.CROP * 2 - 1) * z, ((z - 0.02) / 19.98 * 2 - 1) * z, z], 1)[None].contiguous()
    rast, _ = dr.rasterize(ctx, clip, f, (pj.CROP, pj.CROP))
    tri = rast[0, ..., 3].long() - 1
    return (tri >= 0) & (face_region[tri.clamp_min(0)] == rid)


def ecc_align(template, image, mask, max_t=0.04, max_s=0.1, max_rot=10):
    """Rigid (rotation + translation) warp W with image(W(x)) ~ template(x) on mask; identity if ECC fails, moves too far, or does not help."""
    g = lambda im: cv2.GaussianBlur(cv2.cvtColor((im * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY).astype(np.float32) / 255, (0, 0), 2)
    t, i = g(template), g(image)
    msk = (mask * 255).astype(np.uint8)
    W = np.eye(2, 3, dtype=np.float32)
    ncc = lambda a, b: float(np.corrcoef(a[mask > 0], b[mask > 0])[0, 1]) if mask.sum() > 100 else 0.0
    before = ncc(t, i)
    try:
        _, W = cv2.findTransformECC(t, i, W, cv2.MOTION_EUCLIDEAN, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-5), msk, 5)
    except cv2.error:
        return np.eye(2, 3, dtype=np.float32), dict(ok=False, why='ecc failed', ncc_before=before)
    A = W[:, :2]; tr = W[:, 2] + A @ np.zeros(2)
    sv = np.linalg.svd(A, compute_uv=False)
    rot = math.degrees(math.atan2(A[1, 0], A[0, 0]))
    # translation measured at the mask centroid (the warp is about the image origin)
    ys, xs = np.nonzero(mask)
    c = np.array([xs.mean(), ys.mean()])
    shift = np.linalg.norm(A @ c + W[:, 2] - c) / template.shape[0]
    warped = cv2.warpAffine(i, W, (i.shape[1], i.shape[0]), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
    after = ncc(t, warped)
    ok = shift < max_t and abs(sv[0] - 1) < max_s and abs(sv[1] - 1) < max_s and abs(rot) < max_rot and after > before + 0.01
    info = dict(ok=bool(ok), shift=float(shift), scale=[float(x) for x in sv], rot_deg=float(rot), ncc_before=before, ncc_after=after)
    return (W if ok else np.eye(2, 3, dtype=np.float32)), info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', default=str(ROOT / 'data/out/gen/BEST/walk/emma_walk_mesh.glb'))
    ap.add_argument('--reg', default=str(ROOT / 'data/out/refine/best_walk'))
    ap.add_argument('--res', type=int, default=4096)
    ap.add_argument('--feather', type=float, default=0.04, help='border feather width, tiles')
    ap.add_argument('--gen-albedo', default=None, help='generated albedo on the mesh UVs (default: the mesh texture)')
    ap.add_argument('--ids', default=None, help='json list of sighting ids to paint from (default: the generator conditioning frames)')
    ap.add_argument('--edge-min', type=float, default=8.0, help='px: texels projecting closer than this to her mask edge are not painted')
    ap.add_argument('--no-extras', action='store_true', help='texture only (skip close-ups, turntable, glb)')
    ap.add_argument('--posed', default=None, help='rig npz bound to this mesh (same vertex order): project each keyframe onto the mesh posed to it (data/out/rig/poses.jsonl)')
    ap.add_argument('--export-mesh', default=None, help='mesh with the same vertex order / UVs to write emma_textured.glb from (e.g. canonical emma_rest.glb)')
    ap.add_argument('--out', default=str(ROOT / 'data/out/paint'))
    a = ap.parse_args()
    import nvdiffrast.torch as dr
    from scipy.spatial import cKDTree
    from emma3d.fur import body as fb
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
    Rb = fb.body_rot(math.radians(reg['phi0_deg']))
    m, v, f, uv, gen_tex = pj.load_mesh(a.mesh)
    if a.gen_albedo:
        gen_tex = cv2.cvtColor(cv2.imread(a.gen_albedo), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    v_model = (torch.tensor(v, device=DEV) - a0.offset) * s
    f_t, uv_t = torch.tensor(f, device=DEV), torch.tensor(uv, device=DEV)
    ctx = dr.RasterizeCudaContext()
    R = a.res
    P, N, chart = pj.uv_atlas(ctx, v_model, f_t, uv_t, R)
    sel = chart.flatten()
    Pf, Nf = P.reshape(-1, 3)[sel], N.reshape(-1, 3)[sel]
    Pb, Nb = Pf @ Rb.T, Nf @ Rb.T
    reg_lab = label_regions(Pb, Nb)
    # per-face region (majority of its vertices' labels) for region masks in the image
    vn = pj.vertex_normals(v_model, f_t)
    face_region = label_regions(((v_model[f_t].mean(1)) @ Rb.T), F.normalize(vn[f_t].mean(1), dim=1) @ Rb.T)
    log('region shares: ' + ', '.join(f'{n} {float((reg_lab == i).float().mean()):.3f}' for i, n in enumerate(NAMES)))
    rows = {r_['id']: r_ for r_ in index_rows()}
    gin = generator_input_ids(reg['asset'])
    want = set(json.loads(Path(a.ids).read_text())) if a.ids else gin
    krecs = [r_ for r_ in reg['frames'] if r_['id'] in want]
    if a.posed:
        from emma3d.rig.pose import Posed
        PO = Posed(a.posed)
        missing = [r_['id'] for r_ in krecs if r_['id'] not in PO.rows]
        if missing:
            log(f'no rig pose for {missing}: those keyframes stay rigid')
        vw = {r_['id']: torch.tensor(PO.vertices(r_['id'], frame='world'), device=DEV) for r_ in krecs if r_['id'] in PO.rows}
        assert all(x.shape[0] == len(v) for x in vw.values()), 'rig mesh and paint mesh differ'
        kfs = [pj.Keyframe(r_, rows[r_['id']], v_model, f_t, ctx, v_world=vw.get(r_['id'])) for r_ in krecs]
        log('posed keyframes: ' + ', '.join(f"{k.view} q={PO.quality(k.id).get('iou_posed', float('nan')):.2f}/{PO.quality(k.id).get('iou_rigid', float('nan')):.2f}" for k in kfs if k.id in PO.rows))
    else:
        vw = {}
        kfs = [pj.Keyframe(r_, rows[r_['id']], v_model, f_t, ctx) for r_ in krecs]
    def texels(k):
        """Chart texels' 3D points / normals as this keyframe sees the mesh (posed if it has a rig pose)."""
        if k.id not in vw:
            return Pf, Nf
        Pk, Nk, _ = pj.uv_atlas(ctx, vw[k.id], f_t, uv_t, R)
        return Pk.reshape(-1, 3)[sel], Nk.reshape(-1, 3)[sel]
    sharp_ref = float(np.median([k.sharp for k in kfs]))
    for k in kfs:
        k.q = float(np.clip(k.sharp / sharp_ref, 0.4, 1.3))
        k.edge_min = a.edge_min
    whites = torch.stack([k.white() for k in kfs]); target = whites.mean()
    for k, w in zip(kfs, whites):
        k.img = (k.img * (target / w)).clamp(0, 1)
    S = torch.stack([k.project(*texels(k))[1] for k in kfs], 1)       # (T,K) scores
    # choose one keyframe per region, largest regions first, preferring a neighbour's keyframe when within 15 %
    Kn = len(kfs)
    choice, info = {}, {}
    order = sorted(range(1, len(NAMES)), key=lambda i: -int((reg_lab == i).sum()))
    cent = {i: Pb[reg_lab == i].mean(0) for i in order if (reg_lab == i).any()}
    for i in order:
        msk = reg_lab == i
        if not msk.any():
            continue
        sc = S[msk]
        cover = (sc > 0).float().mean(0)
        score = sc.mean(0) * cover.sqrt()
        best = int(score.argmax())
        near = sorted([j for j in choice], key=lambda j: float((cent[j] - cent[i]).norm()))[:3]
        for j in near:
            kj = choice[j]
            if float(score[kj]) >= 0.85 * float(score[best]) and float(cover[kj]) > 0.3:
                best = kj; break
        choice[i] = best
        info[NAMES[i]] = dict(keyframe=kfs[best].id, view=kfs[best].view, coverage=float(cover[best]),
                              score=float(score[best]), best_alone=kfs[int(score.argmax())].view)
    log('choices: ' + ', '.join(f'{n}->{d["view"]}({d["coverage"]:.2f})' for n, d in info.items()))
    # per (region, keyframe) local alignment and sampling
    gen_t = torch.tensor(gen_tex, device=DEV)
    col = torch.zeros(len(Pf), 3, device=DEV)
    have = torch.zeros(len(Pf), dtype=torch.bool, device=DEV)
    for i, kidx in choice.items():
        k = kfs[kidx]
        msk = reg_lab == i
        rmask = region_mask_in_view(ctx, k, f_t, face_region, i) & k.mask
        gen_r, cov = pj.render_tex(ctx, k, f_t, uv_t, gen_t)
        W, inf = ecc_align(gen_r.cpu().numpy(), k.img.cpu().numpy(), cv2.dilate(rmask.cpu().numpy().astype(np.uint8), np.ones((9, 9), np.uint8)))
        info[NAMES[i]]['align'] = inf
        Pk, _ = texels(k)
        Xc = pj.to_cam(Pk[msk], k.V)
        u = Xc[:, :2] / Xc[:, 2:3].clamp_min(1e-6) * torch.stack([k.K[0, 0], k.K[1, 1]]) + torch.stack([k.K[0, 2], k.K[1, 2]])
        Wt = torch.tensor(W, device=DEV)
        u2 = u @ Wt[:, :2].T + Wt[:, 2]                                 # image(W(x)) ~ template(x)
        c = pj.sample(k.img, u2, pj.CROP)
        ok = S[msk, kidx] > 0
        idx = torch.nonzero(msk)[:, 0]
        col[idx[ok]] = c[ok]; have[idx[ok]] = True
    log('alignment: ' + ', '.join(f"{n}:{'ok' if d['align'].get('ok') else 'id'}" for n, d in info.items()))
    # per-region colour offsets from border pairs (3D nearest neighbours across regions)
    lab_h = torch.where(have, reg_lab, torch.zeros_like(reg_lab))
    sub = torch.arange(0, len(Pf), 13, device=DEV)
    pts = Pb[sub].cpu().numpy(); lab_s = lab_h[sub].cpu().numpy(); col_s = col[sub].cpu().numpy()
    tree = cKDTree(pts)
    d, nn = tree.query(pts, k=12, workers=8)
    pairs = [(a_, b_) for a_ in range(len(pts)) for b_ in nn[a_, 1:] if lab_s[a_] > 0 and lab_s[b_] > 0 and lab_s[a_] != lab_s[b_]][:400000]
    nreg = len(NAMES)
    if pairs:
        pa, pb = np.array(pairs).T
        M = np.zeros((len(pa), nreg)); M[np.arange(len(pa)), lab_s[pa]] = 1; M[np.arange(len(pa)), lab_s[pb]] = -1
        diff = col_s[pb] - col_s[pa]
        off = np.linalg.solve(M.T @ M + 1e-2 * len(pa) / nreg * np.eye(nreg), M.T @ diff)
    else:
        off = np.zeros((nreg, 3))
    off = np.clip(off, -0.12, 0.12)                                 # a level, not a repaint
    col = (col + torch.tensor(off, dtype=torch.float32, device=DEV)[lab_h]).clamp(0, 1)
    # 3D feather at region borders: blend toward the nearest other region's colour within --feather
    tree_all = cKDTree(pts)
    Pq = Pb.cpu().numpy()
    dd, ii = tree_all.query(Pq, k=24, workers=8)
    lab_q = lab_h.cpu().numpy()
    other = lab_s[ii] != lab_q[:, None]
    has = other.any(1) & (lab_q > 0)
    first = np.where(has, other.argmax(1), 0)
    dist = np.where(has, dd[np.arange(len(Pq)), first], np.inf)
    nbcol = col_s[ii[np.arange(len(Pq)), first]] + off[lab_s[ii[np.arange(len(Pq)), first]]]
    w_own = torch.tensor(np.clip(0.5 + 0.5 * dist / a.feather, 0.5, 1.0), dtype=torch.float32, device=DEV)[:, None]
    nb = torch.tensor(nbcol, dtype=torch.float32, device=DEV).clamp(0, 1)
    blend_ok = torch.tensor(has & (lab_s[ii[np.arange(len(Pq)), first]] > 0), device=DEV)[:, None]
    col = torch.where(blend_ok & have[:, None], w_own * col + (1 - w_own) * nb, col)
    log(f'offsets per region {np.round(off, 3).tolist()}; feather {a.feather} tiles')
    # fill + gutter, as phase 1
    gen = F.interpolate(gen_t.permute(2, 0, 1)[None], (R, R), mode='bilinear', antialias=True, align_corners=False)[0].permute(1, 2, 0)
    real = torch.zeros(R * R, 3, device=DEV); real[sel] = col; real = real.view(R, R, 3)
    wseen = torch.zeros(R * R, device=DEV); wseen[sel] = have.float(); wseen = wseen.view(R, R)
    resid = pj.push_pull(pj.blur_masked(real, wseen > 0, 32 * R / 4096) - pj.blur_masked(gen, chart, 32 * R / 4096), wseen)
    albedo = torch.where((wseen > 0)[..., None], real, (gen + resid).clamp(0, 1))
    albedo = torch.where(chart[..., None], albedo, pj.push_pull(albedo, chart.float()))
    # keep phase 1 beside it
    for name in ('albedo_4k.png', 'source_map.png', 'source_map_legend.json', 'own_view.json', 'emma_textured.glb', 'turntable.mp4', 'turntable_sheet.jpg'):
        p = out / name
        if p.exists() and not (out / name.replace('.', '_v1.', 1)).exists():
            shutil.copy2(p, out / name.replace('.', '_v1.', 1))
    if (out / 'closeups').exists() and not (out / 'closeups_v1').exists():
        shutil.copytree(out / 'closeups', out / 'closeups_v1')
    a8 = (albedo.clamp(0, 1).cpu().numpy() * 255).round().astype(np.uint8)
    cv2.imwrite(str(out / 'albedo_4k.png'), cv2.cvtColor(a8, cv2.COLOR_RGB2BGR))
    rng = np.random.default_rng(5)
    pal = (rng.uniform(0.25, 1.0, (nreg, 3)) * 255).astype(np.uint8); pal[0] = (90, 0, 90)
    sm = np.zeros(R * R, np.int64) - 1; sm[sel.cpu().numpy()] = torch.where(have, reg_lab, torch.zeros_like(reg_lab)).cpu().numpy()
    smi = np.zeros((R * R, 3), np.uint8); smi[sm >= 0] = pal[sm[sm >= 0]]
    cv2.imwrite(str(out / 'source_map.png'), cv2.cvtColor(smi.reshape(R, R, 3), cv2.COLOR_RGB2BGR))
    ri = np.full(R * R, 255, np.uint8); ri[sm >= 0] = sm[sm >= 0]
    np.save(out / 'region_index.npy', ri.reshape(R, R))             # NAMES index per texel, 255 = outside the charts
    (out / 'source_map_legend.json').write_text(json.dumps(dict(
        regions={n: dict(colour=pal[i].tolist(), **({k_: v_ for k_, v_ in info[n].items()} if n in info else {})) for i, n in enumerate(NAMES)},
        filled=dict(colour=[90, 0, 90], meaning='not painted from a keyframe: generated albedo + diffused real colour residual'),
        filled_share=float((~have).float().mean()), outside_charts=[0, 0, 0]), indent=1))
    if a.no_extras:
        log('done (texture only)'); return
    # gate + close-ups + turntable + glb
    from emma3d.refine.fuse import Dino
    from emma3d.refine.progressive import grad_energy, square_crop
    dino = Dino()
    (out / 'closeups').mkdir(exist_ok=True)
    v1 = cv2.cvtColor(cv2.imread(str(out / 'albedo_4k_v1.png')), cv2.COLOR_BGR2RGB) if (out / 'albedo_4k_v1.png').exists() else None
    tex_v1 = torch.tensor(v1, dtype=torch.float32, device=DEV) / 255 if v1 is not None else None
    rows_out = []
    for k in kfs:
        rec = dict(id=k.id, view=k.view)
        imgs = {}
        for name, tex in (('generated', gen_t), ('v1_per_texel', tex_v1), ('v1b_regions', albedo)):
            if tex is None:
                continue
            rgb, cov = pj.render_tex(ctx, k, f_t, uv_t, tex)
            P_ = cov & k.mask & k.valid & (k.edge > 3)
            g = ((rgb * k.img)[P_].sum(0) + 0.05) / ((rgb * rgb)[P_].sum(0) + 0.05)
            r = (rgb * g).clamp(0, 1)
            Pm = P_.float()[..., None]
            cover = F.avg_pool2d(square_crop(Pm, P_, 448, 0.0)[..., 0][None, None], 14)[0, 0].flatten() > 0.5
            fa, fb_ = dino.tokens(square_crop(r, P_, 448)), dino.tokens(square_crop(k.img, P_, 448))
            inner = P_ & (k.edge > 8)
            rec[name] = dict(psnr=10 * math.log10(1 / max(float(((r - k.img) ** 2).mean(-1)[P_].mean()), 1e-10)),
                             dino=float((1 - (fa * fb_).sum(-1))[cover].mean()),
                             sharpness=grad_energy(r, inner) / max(grad_energy(k.img, inner), 1e-8))
            imgs[name] = torch.where(cov[..., None], r, k.img * 0.25)
        rows_out.append(rec)
        tile = np.concatenate([k.img.cpu().numpy(), imgs['v1b_regions'].cpu().numpy(), imgs['generated'].cpu().numpy()], 1)
        tile = (tile.clip(0, 1) * 255).astype(np.uint8)
        for x0, txt in ((0, 'real (warped, white-balanced)'), (pj.CROP, 'painted v1b (regions)'), (2 * pj.CROP, 'generated albedo')):
            cv2.putText(tile, txt, (x0 + 12, 36), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 0), 2)
        cv2.imwrite(str(out / 'closeups' / f'{k.id}.jpg'), cv2.cvtColor(tile, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
        log(f"gate {k.view}: v1b PSNR {rec['v1b_regions']['psnr']:.1f} DINO {rec['v1b_regions']['dino']:.3f} sharp {rec['v1b_regions']['sharpness']:.2f}"
            + (f" | v1 DINO {rec['v1_per_texel']['dino']:.3f}" if 'v1_per_texel' in rec else '') + f" | gen DINO {rec['generated']['dino']:.3f}")
    (out / 'own_view.json').write_text(json.dumps(dict(version='v1b regions' + (' (posed keyframes)' if a.posed else ''), posed=a.posed, mesh=a.mesh, res=R, regions=info, keyframes=rows_out), indent=1))
    from PIL import Image
    import trimesh
    if a.export_mesh:
        m = trimesh.load(a.export_mesh, force='mesh', process=False)
    m.visual.material.baseColorTexture = Image.fromarray(a8)
    m.export(str(out / 'emma_textured.glb'))
    pj.turntable(out, ctx, torch.tensor(v, device=DEV), f_t, uv_t, albedo, gen_t)
    log('done')


if __name__ == '__main__':
    main()
