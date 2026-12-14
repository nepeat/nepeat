"""Round 2 driver: progressive SELECTION (select.py) with held-out perceptual scoring.

  env/run base python -m emma3d.refine.progressive --run data/out/refine/<run> [--warp-max 0.06]
      needs <run>/registrations.json (run.py --stage register); writes heldout_crops.npz, select_metrics.json,
      refined_select.ply, evidence_select.npz
  env/run trellis python -m emma3d.refine.lpips_eval <run>/heldout_crops.npz <run>/lpips.json
  env/run base python -m emma3d.refine.progressive --run ... --report      # curve, sheets, turntable

Sightings are fed generator inputs first (the views the asset was built to explain), then in time order. Held-out
frames are whole clips the generator never saw; every colouring of the geometry is scored on the SAME warped frames
(the warp depends on geometry only) after its own per-frame gain fit. Headline metrics are perceptual: LPIPS and
DINOv2 patch distance (lower is better) and sharpness = gradient energy of the render / of the real frame inside her
region (1 = as sharp as the photo). PSNR is kept for reference only: it rewards blur.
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

from . import register as rg
from . import select as sl
from .fuse import Dino, checkpoints, generator_input_ids, split_holdout
from .frames import index_rows
from .splat import Splat, load_ply, render, save_ply, trellis_cam
from .viz import grid, label, line_plot, u8

ROOT = Path(__file__).resolve().parents[2]
SOBEL = torch.tensor([[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]], dtype=torch.float32)


def grad_energy(img, region):
    """Mean squared Sobel gradient of luminance inside region. img (H,W,3), region (H,W) bool."""
    lum = (img * torch.tensor([0.299, 0.587, 0.114], device=img.device)).sum(-1)[None, None]
    k = SOBEL.to(img.device)
    gx = F.conv2d(lum, k[None, None], padding=1)[0, 0]
    gy = F.conv2d(lum, k.T[None, None], padding=1)[0, 0]
    return float(((gx ** 2 + gy ** 2)[region]).mean()) if region.any() else float('nan')


def square_crop(img, region, size, fill=0.5):
    """Square crop around region (H,W bool) of img (H,W,C), fill outside the region, resized to size."""
    ys, xs = torch.nonzero(region, as_tuple=True)
    y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
    side = max(y1 - y0, x1 - x0) + 8
    cy, cx = (y0 + y1) // 2, (x0 + x1) // 2
    im = torch.where(region[..., None], img, torch.full_like(img, fill))
    pad = F.pad(im.permute(2, 0, 1), (side, side, side, side), value=fill)
    c = pad[:, cy - side // 2 + side: cy - side // 2 + 2 * side, cx - side // 2 + side: cx - side // 2 + 2 * side]
    return F.interpolate(c[None], (size, size), mode='bilinear', antialias=True)[0].permute(1, 2, 0)


def evaluate(model, rgb, hviews, dino, dev='cuda'):
    """Per held-out view: render with colours rgb at its pose, own gain fit, metrics + 256 px crops for LPIPS."""
    recs, crops = [], []
    for v in hviews:
        with torch.no_grad():
            out, al = sl._render(model, rgb, v.V[None].to(dev), v.K[None].to(dev), sl.RES)
        al = al[0]
        real = v.raw.to(dev).float()
        P = (v.mask.to(dev) > 0.5) & (v.valid.to(dev) > 0.99) & (al > 0.5) & (v.edge.to(dev) > 3)
        pred = out[0] / al.clamp_min(0.5)[..., None]
        g = sl.gain_fit(pred[None], real[None], P[None].float())[0]
        r = (pred * g).clamp(0, 1)
        mse = float(((r - real) ** 2).mean(-1)[P].mean())
        inner = P & (v.edge.to(dev) > 6)
        sharp = grad_energy(r, inner) / max(grad_energy(real, inner), 1e-8)
        rec = dict(id=v.id, psnr=10 * math.log10(1 / max(mse, 1e-10)), sharpness=sharp)
        Pm = P.float()[..., None]
        cover = F.avg_pool2d(square_crop(Pm, P, 448, 0.0)[..., 0][None, None], 14)[0, 0].flatten() > 0.5
        fa, fb = dino.tokens(square_crop(r, P, 448)), dino.tokens(square_crop(real, P, 448))
        rec['dino'] = float((1 - (fa * fb).sum(-1))[cover].mean())
        recs.append(rec)
        crops.append(dict(model=u8(square_crop(r, P, 256).cpu().numpy()), real=u8(square_crop(real, P, 256).cpu().numpy()),
                          mask=(square_crop(Pm, P, 256, 0.0)[..., 0] > 0.5).cpu().numpy(),
                          full=u8(torch.where((al > 0.5)[..., None], r, real * 0.3).cpu().numpy())))
    return recs, crops


def run(a, log):
    out = Path(a.run)
    reg = json.loads((out / 'registrations.json').read_text())
    asset = rg.prepare_asset(load_ply(reg['asset']))
    model = rg.scaled(asset.splat, reg['scale_tiles_per_unit'])
    byid = {r['id']: r for r in index_rows()}
    acc = [f for f in reg['frames'] if not f['reject']]
    gen_ids = generator_input_ids(reg['asset'])
    gen_clips = {byid[i]['clip_id'] for i in gen_ids if i in byid}
    hold = split_holdout(acc, exclude_clips=gen_clips)
    test = [f for f in acc if f['clip_id'] in hold]
    train = [f for f in acc if f['clip_id'] not in hold]
    t0 = time.time()
    normals, knn = sl.knn_normals(model.means)
    sharp_ref = float(np.median([f.get('sharpness') or 1.0 for f in acc]))
    tv = sl.prepare_views(model, train, byid, sharp_ref=sharp_ref)
    hv = sl.prepare_views(model, test, byid, sharp_ref=sharp_ref)
    wm = np.array([v.warp['warp_max'] for v in tv + hv])
    log(f'select: {len(train)} training, {len(test)} held-out ({len(hold)} clips); warp max/crop side: median '
        f'{np.median(wm):.3f}, p90 {np.percentile(wm, 90):.3f}, max {wm.max():.3f}; IoU before/after warp '
        f'{np.median([v.warp["iou_before"] for v in tv]):.3f}/{np.median([v.warp["iou_after"] for v in tv]):.3f} ({time.time() - t0:.0f} s)')
    big = lambda v: v.warp['warp_mean'] > a.warp_mean or v.warp['warp_max'] > a.warp_max
    rejected = [v.id for v in tv if big(v)]
    tv = [v for v in tv if not big(v)]
    first = [v for v in tv if v.id in gen_ids]
    rest = sorted([v for v in tv if v.id not in gen_ids], key=lambda v: v.rec['ts_ms'])
    order = first + rest
    log(f'  {len(rejected)} training sightings rejected for large warps (mean > {a.warp_mean} or max > {a.warp_max} of the crop side); '
        f'{len(first)} generator inputs go first')
    patches = sl.surface_patches(model.means, normals, a.patches)
    dino = Dino()
    ks = sorted({0, len(first)} | {len(first) + k for k in checkpoints(len(rest))})
    state = sl.init_state(model, a.patches)
    curve, all_crops, prev = [], {}, 0
    for k in ks:
        state = sl.add_sightings(state, model, normals, knn, order[prev:k], log=log, patches=patches, margin=a.margin)
        prev = k
        recs, crops = evaluate(model, state.rgb, hv, dino)
        all_crops[k] = crops
        m = lambda key: float(np.mean([r[key] for r in recs]))
        curve.append(dict(sightings=k, dino=m('dino'), sharpness=m('sharpness'), psnr=m('psnr'),
                          measured_gaussians=float((state.label >= 0).float().mean()), per_frame=recs))
        log(f'  after {k:3d}: DINO {m("dino"):.4f}  sharpness {m("sharpness"):.3f}  (PSNR {m("psnr"):.2f})  ({time.time() - t0:.0f} s)')
    np.savez_compressed(out / 'heldout_crops.npz', real=np.stack([c['real'] for c in all_crops[0]]),
                        mask=np.stack([c['mask'] for c in all_crops[0]]),
                        **{f'm_{k}': np.stack([c['model'] for c in cs]) for k, cs in all_crops.items()})
    np.savez_compressed(out / 'heldout_full.npz', **{f'k{k}': np.stack([c['full'] for c in cs]) for k, cs in all_crops.items()},
                        real=np.stack([u8(v.raw.float().numpy()) for v in hv]))
    raw = asset.splat
    sh0 = (state.rgb - 0.5) / 0.28209479177387814
    save_ply(Splat(raw.means + asset.offset, raw.quats, raw.log_scales, raw.opacity, sh0, None), out / 'refined_select.ply')
    np.savez_compressed(out / 'evidence_select.npz', patch=patches.cpu().numpy(), patch_best=state.pbest.cpu().numpy(), label=state.label.cpu().numpy(), best_score=state.best.cpu().numpy(),
                        sources=np.array([v.id for v in state.views]), rgb=state.rgb.cpu().numpy(),
                        gen_rgb=state.gen_rgb.cpu().numpy(), offset=state.offset.cpu().numpy())
    meta = dict(asset=reg['asset'], n_train=len(train), n_heldout=len(test), heldout_clips=sorted(hold),
                generator_inputs=sorted(gen_ids), first=[v.id for v in first], order=[v.id for v in order],
                warp_rejected=rejected, warp_max=a.warp_max, warp_mean=a.warp_mean, patches=a.patches, margin=a.margin,
                warps={v.id: v.warp for v in tv + hv}, curve=curve, seconds=round(time.time() - t0))
    (out / 'select_metrics.json').write_text(json.dumps(meta, indent=1))
    turntable(out, asset, model.rgb.detach(), state)
    return meta


def turntable(out, asset, gen_rgb, state, seconds=10, fps=24, res=512):
    import imageio
    raw = asset.splat
    sp = Splat(raw.means + asset.offset, raw.quats, raw.log_scales, raw.opacity, raw.sh0, None)
    rng = np.random.default_rng(0)
    pal = torch.tensor(rng.uniform(0.25, 1.0, (max(len(state.views), 1), 3)), dtype=torch.float32, device=raw.means.device)
    src = torch.where((state.label >= 0)[:, None], pal[state.label.clamp_min(0)], torch.tensor([0.35, 0.0, 0.35], device=raw.means.device))
    frames = []
    for y in np.linspace(0, 2 * np.pi, seconds * fps, endpoint=False):
        V, K = trellis_cam(y, res=res)
        row = []
        for cols, name in ((gen_rgb, 'generated (base)'), (state.rgb, 'refined: selected sightings'), (src, 'source sighting per Gaussian (purple = generated)')):
            rgb, _, _ = render(sp, V, K, res, res, colors=cols, bg=(0, 0, 0))
            row.append(label(rgb.clamp(0, 1).cpu().numpy(), name))
        frames.append(np.concatenate(row, 1))
    imageio.mimsave(out / 'turntable_select.mp4', frames, fps=fps, quality=8)
    cv2.imwrite(str(out / 'turntable_select_sheet.jpg'), cv2.cvtColor(np.concatenate([frames[i] for i in range(0, len(frames), len(frames) // 4)], 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])


def report(a, log):
    out = Path(a.run)
    meta = json.loads((out / 'select_metrics.json').read_text())
    lp = json.loads((out / 'lpips.json').read_text()) if (out / 'lpips.json').exists() else {}
    curve = meta['curve']
    for c in curve:
        v = lp.get(str(c['sightings']))
        c['lpips'] = float(np.mean(v)) if v else None
        if v:
            for r, x in zip(c['per_frame'], v):
                r['lpips'] = x
    base, fin = curve[0], curve[-1]
    better = lambda key, lower=True: sum((b[key] < g[key]) == lower for g, b in zip(base['per_frame'], fin['per_frame']) if key in b and key in g)
    verdict = dict(lpips_base=base['lpips'], lpips_refined=fin['lpips'], dino_base=base['dino'], dino_refined=fin['dino'],
                   sharp_base=base['sharpness'], sharp_refined=fin['sharpness'],
                   frames_lpips_better=better('lpips') if base['lpips'] is not None else None, frames_dino_better=better('dino'),
                   frames_sharper=better('sharpness', lower=False), n_frames=len(base['per_frame']))
    verdict['beats_base_on_numbers'] = bool(fin['lpips'] is not None and fin['lpips'] < base['lpips'] and fin['dino'] < base['dino']
                                            and fin['sharpness'] >= base['sharpness'] * 0.97)
    meta['curve'], meta['verdict'] = curve, verdict
    (out / 'progress_select.json').write_text(json.dumps(meta, indent=1))
    xl = [c['sightings'] for c in curve]
    plots = [line_plot({'LPIPS': ([c['lpips'] for c in curve], (31, 119, 180))}, xl, 'held-out LPIPS (lower is better)')] if curve[0]['lpips'] is not None else []
    plots += [line_plot({'DINOv2 distance': ([c['dino'] for c in curve], (214, 39, 40))}, xl, 'held-out DINOv2 patch distance (lower is better)'),
              line_plot({'render / real': ([c['sharpness'] for c in curve], (44, 160, 44))}, xl, 'held-out sharpness: gradient energy render / real (1 = photo)')]
    cv2.imwrite(str(out / 'progress_select.png'), cv2.cvtColor(np.concatenate(plots, 1), cv2.COLOR_RGB2BGR))
    full = np.load(out / 'heldout_full.npz')
    k0, k1 = f'k{curve[0]["sightings"]}', f'k{curve[-1]["sightings"]}'
    tiles = []
    for i, (g, b) in enumerate(zip(base['per_frame'], fin['per_frame'])):
        t = lambda r, n: f"{n}\nLPIPS {r.get('lpips', float('nan')):.3f} DINO {r['dino']:.3f}\nsharp {r['sharpness']:.2f}"
        tiles += [label(full['real'][i], 'real, held out\n' + g['id'][3:15]), label(full[k0][i], t(g, 'generated')), label(full[k1][i], t(b, 'refined'))]
    sheet = grid([cv2.resize(u8(t), (320, 320), interpolation=cv2.INTER_AREA) for t in tiles], 6)
    cv2.imwrite(str(out / 'heldout_select_sheet.jpg'), cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])
    log('report:', json.dumps(verdict))
    for c in curve:
        log(f"  {c['sightings']:3d}: LPIPS {c['lpips'] if c['lpips'] is None else round(c['lpips'], 4)}  DINO {c['dino']:.4f}  sharp {c['sharpness']:.3f}  PSNR {c['psnr']:.2f}  measured {c['measured_gaussians']:.3f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--run', required=True)
    ap.add_argument('--warp-max', type=float, default=0.12, help='reject a sighting whose warp moves any point more than this fraction of the crop side')
    ap.add_argument('--warp-mean', type=float, default=0.035, help='... or moves her on average more than this')
    ap.add_argument('--patches', type=int, default=150, help='surface patches; one sighting is chosen per patch')
    ap.add_argument('--margin', type=float, default=0.3, help='a new sighting takes a patch only if it scores this much better')
    ap.add_argument('--report', action='store_true')
    a = ap.parse_args()
    out = Path(a.run)
    logf = open(out / 'log.txt', 'a')

    def log(*x):
        s = ' '.join(str(y) for y in x)
        print(s, flush=True); logf.write(s + '\n'); logf.flush()

    log(f'== {time.strftime("%F %T")} progressive selection {"report" if a.report else "run"}')
    (report if a.report else run)(a, log)


if __name__ == '__main__':
    main()
