"""Refine a generated splat of Emma with her food-camera sightings.

  env/run base python -m emma3d.refine.run --asset data/out/gen/BEST --posture loaf-eating --out data/out/refine/<run>
stages (all by default; each caches its result in the run directory):
  register   scale + heading offset on a subset, then every frame -> registrations.json, overlays/, rejected.jpg
  fuse       hold out whole clips (~15%), fuse the rest chronologically (0, 5, 10, 20, 40, 80, ... sightings),
             held-out masked PSNR + DINOv2 feature distance after each step -> progress.json/png, refined.ply, evidence.npz
             (also writes the turntable and the held-out comparison sheet)
  promote    copy the run's deliverables to data/out/refine/BEST/ (not part of the default)
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

from . import register as rg
from .frames import index_rows, load_crop
from .splat import load_ply
from .viz import grid, label, overlay_tiles, u8

ROOT = Path(__file__).resolve().parents[2]


def find_ply(asset):
    p = Path(asset)
    if p.is_dir():
        if (p / 'best.json').exists():
            b = json.loads((p / 'best.json').read_text())
            for k in ('splat', 'ply', 'splat_ply'):
                if isinstance(b.get(k), str) and (p / b[k]).exists():
                    return p / b[k]
        for name in ('splat.ply', 'best.ply'):
            if (p / name).exists():
                return p / name
        plys = sorted(p.glob('*.ply'))
        if plys:
            return plys[0]
    return p


def select_rows(postures):
    rows = [r for r in index_rows() if r['posture'] in postures and r.get('ts_ms')]
    rows.sort(key=lambda r: r['ts_ms'])
    return rows


def calib_subset(rows, per_view=5):
    import collections
    byv = collections.defaultdict(list)
    for r in sorted(rows, key=lambda r: -r['sharpness']):
        if not r['clipped_by_frame_edge']:
            byv[r['view']].append(r)
    sub = []
    for v in byv.values():
        sub += v[:per_view]
    return sub


def overlay(R: rg.Registrar, crop, pose, res=320, text=''):
    t = rg.make_target(crop, res)
    V = torch.tensor(crop['Vw'], dtype=torch.float32, device='cuda')[None] @ rg.pose_mats(torch.tensor([pose], dtype=torch.float32, device='cuda'))
    K = rg.k_at(torch.tensor(crop['K'], dtype=torch.float32, device='cuda')[None], res, 640)
    with torch.no_grad():
        rgb, al = rg.render_views(R.sp, V, K, res)
    valid = (rg.make_target(crop, res, band_px=0).weight > 0).cpu().numpy()
    tiles = overlay_tiles(t.img.cpu().numpy(), t.mask.cpu().numpy(), valid, rgb[0].cpu().numpy(), al[0].cpu().numpy())
    tiles = [u8(t) for t in tiles]
    tiles[0] = label(tiles[0], text)
    return np.concatenate(tiles, 1)


def accept(rec, a):
    why = []
    if rec['hard_iou'] < a.min_iou: why.append(f"IoU {rec['hard_iou']:.2f}")
    if abs(rec['yaw_vs_label_deg']) > a.max_yaw_dev: why.append(f"yaw {rec['yaw_vs_label_deg']:+.0f} vs label")
    if max(abs(x) for x in rec['tilt_deg']) > a.max_tilt: why.append('tilt')
    if rec['photo'] > a.max_photo: why.append(f"photo {rec['photo']:.3f}")
    if rec['mask_valid_frac'] < 0.6: why.append('mostly off-sensor')
    return why


def stage_register(a, out, asset, rows, log):
    import cv2
    crops = {r['id']: load_crop(r) for r in rows}
    sub = calib_subset(rows)
    t0 = time.time()
    raw = out / 'registrations_raw.json'
    if raw.exists() and not a.redo:
        z = json.loads(raw.read_text())
        s, phi0, table, recs = z['s'], z['phi0'], z['table'], z['recs']
        log('register: reusing', raw)
    else:
        s, phi0, table = rg.calibrate(asset, sub, [crops[r['id']] for r in sub], log=log, **({'scales': a.scales} if a.scales else {}))
        recs = rg.register_frames(asset, s, phi0, rows, [crops[r['id']] for r in rows], log=log)
        raw.write_text(json.dumps(dict(s=s, phi0=phi0, table=table, recs=recs)))
    R = rg.Registrar(asset, s)
    (out / 'overlays').mkdir(parents=True, exist_ok=True)
    rej_tiles = []
    for r, rec in zip(rows, recs):
        c = crops[r['id']]
        rec['mask_valid_frac'] = float(((c['mask'] > 127) & c['valid']).sum() / max((c['mask'] > 127).sum(), 1))
        rec.update(clip_id=r['clip_id'], ts_ms=r['ts_ms'], view=r['view'], lighting=r['lighting'], posture=r['posture'],
                   generator_input=r.get('generator_input', False), sharpness=r.get('sharpness_native'))
        rec['reject'] = accept(rec, a)
        txt = f"{r['view']} {r['posture']}\nIoU {rec['hard_iou']:.3f} photo {rec['photo']:.3f}\nyaw-label {rec['yaw_vs_label_deg']:+.0f}"
        if rec['reject']:
            txt += '\nREJECT ' + ', '.join(rec['reject'])
        ov = overlay(R, c, rec['pose'], text=txt)
        cv2.imwrite(str(out / 'overlays' / f"{'rej_' if rec['reject'] else ''}{r['id']}.jpg"), cv2.cvtColor(ov, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])
        if rec['reject']:
            rej_tiles.append(cv2.resize(ov, (ov.shape[1] // 2, ov.shape[0] // 2), interpolation=cv2.INTER_AREA))
    if rej_tiles:
        cv2.imwrite(str(out / 'rejected.jpg'), cv2.cvtColor(grid(rej_tiles, 3), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])
    acc = [x for x in recs if not x['reject']]
    reg = dict(asset=str(a.asset_ply), scale_tiles_per_unit=s, phi0_deg=math.degrees(phi0), calib_table=table,
               calib_subset=[r['id'] for r in sub], thresholds=dict(min_iou=a.min_iou, max_yaw_dev=a.max_yaw_dev, max_photo=a.max_photo, max_tilt=a.max_tilt),
               n_frames=len(recs), n_accepted=len(acc), seconds=round(time.time() - t0), frames=recs)
    (out / 'registrations.json').write_text(json.dumps(reg, indent=1))
    log(f'register: {len(acc)}/{len(recs)} accepted, s={s:.4f}, phi0={math.degrees(phi0):.0f} deg, {time.time() - t0:.0f} s')
    return reg


def promote(out, log):
    """Copy a finished run's deliverables to data/out/refine/BEST/ with a best.json pointing back at it."""
    import shutil
    best = ROOT / 'data/out/refine/BEST'
    if best.exists():
        shutil.rmtree(best)
    best.mkdir(parents=True)
    for name in ('refined.ply', 'refined_free.ply', 'evidence.npz', 'progress.json', 'progress.png', 'turntable.mp4',
                 'turntable_sheet.jpg', 'heldout_sheet.jpg', 'rejected.jpg', 'registrations.json', 'aligned_poses.json'):
        if (out / name).exists():
            shutil.copy2(out / name, best / name)
    shutil.copytree(out / 'overlays', best / 'overlays')
    prog = json.loads((out / 'progress.json').read_text())
    reg = json.loads((out / 'registrations.json').read_text())
    c = prog['curve']
    (best / 'best.json').write_text(json.dumps(dict(
        run=str(out.resolve().relative_to(ROOT)), asset=reg['asset'], splat='refined.ply', mode=prog['mode'],
        scale_tiles_per_unit=reg['scale_tiles_per_unit'], frames_registered=reg['n_accepted'], frames_total=reg['n_frames'],
        n_train=prog['n_train'], n_heldout=prog['n_heldout'],
        heldout_generated=dict((k, c[0][k]) for k in ('psnr', 'psnr_lowpass', 'dino')),
        heldout_refined=dict((k, c[-1][k]) for k in ('psnr', 'psnr_lowpass', 'dino')),
        measured_fraction=prog['measured_fraction'],
        ply_frame='same as the generator .ply (TRELLIS y-up, asset units); only colours (f_dc) and, for carved '
                  'Gaussians, opacity differ from the generated splat'), indent=1))
    log(f'promoted {out} -> {best}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--asset', required=True)
    ap.add_argument('--posture', nargs='+', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--stage', nargs='+', default=['register', 'fuse'])
    ap.add_argument('--min-iou', type=float, default=0.85)
    ap.add_argument('--max-yaw-dev', type=float, default=50)
    ap.add_argument('--max-photo', type=float, default=0.45)
    ap.add_argument('--redo', action='store_true', help='recompute cached stage results')
    ap.add_argument('--max-tilt', type=float, default=20)
    ap.add_argument('--scales', type=float, nargs='+', help='scale grid (tiles per asset unit) for the calibration subset')
    ap.add_argument('--lam0', type=float, default=1.0, help='prior weight of the generated colour, in pixel samples at 384 px')
    ap.add_argument('--mode', choices=['free', 'detail'], default='detail', help='free per-Gaussian colours, or a smooth increment field that keeps generated fine texture')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    a.asset_ply = find_ply(a.asset).resolve()
    logf = open(out / 'log.txt', 'a')

    def log(*x):
        s = ' '.join(str(y) for y in x)
        print(s, flush=True); logf.write(s + '\n'); logf.flush()

    log(f'== {time.strftime("%F %T")} asset {a.asset_ply} postures {a.posture}')
    asset = rg.prepare_asset(load_ply(a.asset_ply))
    rows = select_rows(a.posture)
    from .fuse import generator_input_ids
    have = {r['id'] for r in rows}
    gin = generator_input_ids(a.asset_ply)
    extra = [r for r in index_rows() if r['id'] in gin and r['id'] not in have and r.get('ts_ms')]
    for r in rows + extra:
        r['generator_input'] = r['id'] in gin
    rows = sorted(rows + extra, key=lambda r: r['ts_ms'])
    log(f'{len(rows)} frames ({len(extra)} generator inputs outside {a.posture}); generator inputs: {sorted(gin)}')
    if 'register' in a.stage:
        stage_register(a, out, asset, rows, log)
    if 'fuse' in a.stage or 'render' in a.stage:
        from . import fuse
        fuse.stage(a, out, asset, rows, log)
    if 'promote' in a.stage:
        promote(out, log)


if __name__ == '__main__':
    main()
