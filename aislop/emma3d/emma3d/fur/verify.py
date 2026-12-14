"""Check a furred splat against reality (held-out food-camera frames) and against the eye (turntables).

  env/run base python -m emma3d.fur.verify --posture walk --fur data/out/fur/walk/fur.ply
writes to data/out/fur/<posture>/: verify.json, verify.md (held-out table, base vs fur), deficit.png (the measured
deficit and where it is), offsets.png (held-out offsets base vs fur), overlays.jpg (before / after silhouettes on
held-out frames), turntable_sheet.jpg (base and fur rows at four elevations), turntable.mp4 (base | fur).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
from PIL import Image, ImageDraw

from emma3d.refine.splat import load_ply, render, trellis_cam
from emma3d.refine.viz import grid, label, overlay_tiles, u8
from . import measure
from .body import REGIONS, ROOT, RID, load_body

BLUE, ORANGE = (0x25, 0x7d, 0xe0), (0xf4, 0x72, 0x30)  # categorical slots 1, 2 of the reference palette
INK, INK2, RULE = (30, 30, 30), (110, 110, 110), (225, 225, 225)


def offsets_chart(series, title, path, rng=0.06):
    """series: {name: (table, rgb)}; one row per region, median dot with p25-p75 bar, x = signed offset (tiles)."""
    regs = [r for r in REGIONS if any(r in t for t, _ in series.values())]
    W, rowh, L, Rt, T = 820, 34, 110, 40, 60
    H = T + rowh * len(regs) + 50
    im = Image.new('RGB', (W, H), 'white'); d = ImageDraw.Draw(im)
    X = lambda v: L + (W - L - Rt) * (np.clip(v, -rng, rng) + rng) / (2 * rng)
    d.text((L, 10), title, fill=INK)
    for k in np.linspace(-rng, rng, 7):
        d.line([(X(k), T - 6), (X(k), H - 44)], fill=RULE if abs(k) > 1e-9 else INK2, width=1)
        d.text((X(k) - 14, H - 40), f'{k:+.2f}', fill=INK2)
    d.text((L, H - 22), 'signed outline offset, tiles  (+ = her real outline lies beyond the model)', fill=INK2)
    for j, (name, (t, c)) in enumerate(series.items()):
        d.line([(W - 260 + 120 * j, 34), (W - 240 + 120 * j, 34)], fill=c, width=3)
        d.ellipse([W - 254 + 120 * j, 30, W - 246 + 120 * j, 38], fill=c)
        d.text((W - 234 + 120 * j, 28), name, fill=INK)
    for i, r in enumerate(regs):
        y0 = T + rowh * i
        d.text((10, y0 + 10), r, fill=INK)
        for j, (name, (t, c)) in enumerate(series.items()):
            if r not in t:
                continue
            y = y0 + 10 + 12 * j
            d.line([(X(t[r]['p25']), y), (X(t[r]['p75']), y)], fill=c, width=2)
            d.ellipse([X(t[r]['median']) - 4, y - 4, X(t[r]['median']) + 4, y + 4], fill=c)
    im.save(path)


def label_tile(region_map, alpha):
    pal = np.array([[150, 150, 150], [230, 60, 60], [250, 230, 0], [50, 110, 255], [60, 220, 60], [255, 130, 0],
                    [200, 60, 230], [0, 220, 220], [255, 255, 255]], np.uint8)
    t = pal[region_map] * (alpha[..., None] > 0.5)
    return t.astype(np.uint8)


def render_overlay(splat, region, s, crop, pose, res=320):
    a, lab, _, _ = measure.render_labels(splat, region, s, crop, pose, res)
    from emma3d.refine import register as rg
    sp = rg.scaled(splat, s)
    V = torch.tensor(crop['Vw'], dtype=torch.float32, device='cuda')[None] @ rg.pose_mats(torch.tensor([pose], dtype=torch.float32, device='cuda'))
    K = rg.k_at(torch.tensor(crop['K'], dtype=torch.float32, device='cuda')[None], res, 640)
    with torch.no_grad():
        rgb, al = rg.render_views(sp, V, K, res)
    img = cv2.resize(crop['img'], (res, res), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    m = cv2.resize(crop['mask'].astype(np.float32) / 255, (res, res), interpolation=cv2.INTER_AREA)
    v = cv2.resize(crop['valid'].astype(np.float32), (res, res), interpolation=cv2.INTER_AREA) > 0.99
    return img, m, v, rgb[0].cpu().numpy(), al[0].cpu().numpy(), lab


def turntable(base, fur, out_dir, centre, res=320):
    els = [-10, 15, 35, 65]
    rows = []
    for el in els:
        for name, sp in (('base', base), ('fur', fur)):
            tiles = []
            for k in range(8):
                V, K = trellis_cam(2 * math.pi * k / 8, math.radians(el), r=1.7, fov_deg=40, res=res)
                V = V @ torch.tensor([[1, 0, 0, -centre[0]], [0, 1, 0, -centre[1]], [0, 0, 1, -centre[2]], [0, 0, 0, 1.]], device='cuda')
                with torch.no_grad():
                    rgb, _, _ = render(sp, V, K, res, res, bg=[1, 1, 1])
                tiles.append(label(rgb.cpu().numpy(), f'{name} el {el} az {45 * k}', color=(40, 40, 40)))
            rows.append(np.concatenate(tiles, 1))
    sheet = np.concatenate(rows, 0)
    cv2.imwrite(str(out_dir / 'turntable_sheet.jpg'), cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])
    import imageio.v2 as imageio
    w = imageio.get_writer(str(out_dir / 'turntable.mp4'), fps=24, quality=8, macro_block_size=8)
    for k in range(144):
        V, K = trellis_cam(2 * math.pi * k / 144, math.radians(25), r=1.5, fov_deg=40, res=512)
        V = V @ torch.tensor([[1, 0, 0, -centre[0]], [0, 1, 0, -centre[1]], [0, 0, 1, -centre[2]], [0, 0, 0, 1.]], device='cuda')
        fr = []
        for name, sp in (('base', base), ('fur', fur)):
            with torch.no_grad():
                rgb, _, _ = render(sp, V, K, 512, 512, bg=[1, 1, 1])
            fr.append(label(rgb.cpu().numpy(), name, color=(40, 40, 40)))
        w.append_data(np.concatenate(fr, 1))
    w.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--posture', required=True, choices=['walk', 'loaf'])
    ap.add_argument('--fur', required=True)
    ap.add_argument('--base', help='default data/out/gen/BEST/<posture>/*.ply')
    ap.add_argument('--no-video', action='store_true')
    ap.add_argument('--frames', choices=['verify', 'measure'], default='verify',
                    help="'measure' scores the measurement frames instead (for tuning; writes nothing)")
    a = ap.parse_args()
    base_p = Path(a.base) if a.base else next((ROOT / 'data/out/gen/BEST' / a.posture).glob('*.ply'))
    out = Path(a.fur).parent
    b = load_body(base_p, a.posture)
    z = np.load(Path(a.fur).with_suffix('.fur.npz'))
    from emma3d.refine import register as rg
    fur_full = load_ply(a.fur)
    fur_rc = rg.Splat(fur_full.means - b.asset.offset, fur_full.quats, fur_full.log_scales, fur_full.opacity, fur_full.sh0, fur_full.shN)
    reg_fur = torch.cat([b.region, torch.tensor(z['region'], dtype=torch.long, device='cuda')])
    meas, ver = measure.split(a.posture)
    if a.frames == 'measure':
        ver = meas
    crops = measure.crops_for(ver)
    zones = measure.zone_maps(b.asset.splat, b.region, b.s, ver, crops)   # one partition (the base's) for both
    st_b = measure.run(b.asset.splat, b.region, b.s, ver, crops, zones)
    st_f = measure.run(fur_rc, reg_fur, b.s, ver, crops, zones)
    Tb, Tf = measure.table(st_b, b.length), measure.table(st_f, b.length)
    iou_b = np.array([s['iou'] for s in st_b]); iou_f = np.array([s['iou'] for s in st_f])
    rows = []
    for r in REGIONS:
        if r in Tb and r in Tf:
            zb = [s['regions'][r]['zone_iou'] for s in st_b if 'zone_iou' in s['regions'].get(r, {})]
            zf = [s['regions'][r]['zone_iou'] for s in st_f if 'zone_iou' in s['regions'].get(r, {})]
            rows.append(dict(region=r, offset_base=Tb[r]['median'], offset_fur=Tf[r]['median'],
                             zone_iou_base=float(np.median(zb)), zone_iou_fur=float(np.median(zf)),
                             zone_iou_mean_base=float(np.mean(zb)), zone_iou_mean_fur=float(np.mean(zf))))
    res = dict(n_frames=len(ver), clips=sorted({f['clip_id'] for f in ver}), iou_base_median=float(np.median(iou_b)),
               iou_fur_median=float(np.median(iou_f)), iou_frames_better=int((iou_f > iou_b).sum()),
               tail_area_ratio_base=measure.tail_ratio(st_b), tail_area_ratio_fur=measure.tail_ratio(st_f), regions=rows,
               table_base=Tb, table_fur=Tf)
    if a.frames == 'measure':
        print(json.dumps({r['region']: [round(r['zone_iou_mean_base'], 4), round(r['zone_iou_mean_fur'], 4), round(r['zone_iou_base'], 4), round(r['zone_iou_fur'], 4)] for r in rows}),
              'IoU', res['iou_base_median'], res['iou_fur_median'], res['iou_frames_better'], len(ver))
        return
    (out / 'verify.json').write_text(json.dumps(res, indent=1))
    md = [f'### {a.posture}: held-out check on {len(ver)} frames from {len(res["clips"])} clips (not used for the measurement)', '',
          f'silhouette IoU median: base {res["iou_base_median"]:.4f} -> fur {res["iou_fur_median"]:.4f}; fur better on {res["iou_frames_better"]}/{len(ver)} frames. '
          f'Tail zone area real/render: base {res["tail_area_ratio_base"][0]:.2f} -> fur {res["tail_area_ratio_fur"][0]:.2f} ({res["tail_area_ratio_fur"][1]} frames).', '',
          'Offsets: median signed outline offset in tiles (+ = her outline beyond the model). Zone IoU: silhouette IoU inside the pixels '
          'nearest to that region of the base render (same partition for base and fur).', '',
          '| region | offset base | offset fur | zone IoU base (median / mean) | zone IoU fur (median / mean) |', '|---|---|---|---|---|']
    for r in rows:
        md.append(f"| {r['region']} | {r['offset_base']:+.4f} | {r['offset_fur']:+.4f} | {r['zone_iou_base']:.3f} / {r['zone_iou_mean_base']:.3f} | {r['zone_iou_fur']:.3f} / {r['zone_iou_mean_fur']:.3f} |")
    (out / 'verify.md').write_text('\n'.join(md) + '\n')
    print('\n'.join(md))
    # pictures: measured deficit (measurement frames) and held-out offsets
    dj = json.loads((out / 'deficit.json').read_text())
    offsets_chart({'base': (dj['table'], BLUE)}, f'{a.posture}: deficit of the base, {len(dj["frames"])} measurement frames (median, p25-p75 of per-frame medians)', out / 'deficit_chart.png')
    offsets_chart({'base': (Tb, BLUE), 'fur': (Tf, ORANGE)}, f'{a.posture}: held-out offsets, {len(ver)} frames', out / 'offsets.png')
    # overlays on held-out frames: one or two per view, best-registered first
    pick, seen = [], {}
    for i in np.argsort([-f['hard_iou'] for f in ver]):
        v = ver[i]['view']
        if seen.get(v, 0) < 2:
            pick.append(i); seen[v] = seen.get(v, 0) + 1
    tiles, dtiles = [], []
    for i in pick[:10]:
        f, c = ver[i], crops[i]
        img, m, v, rgb_b, al_b, lab = render_overlay(b.asset.splat, b.region, b.s, c, f['pose'])
        _, _, _, rgb_f, al_f, _ = render_overlay(fur_rc, reg_fur, b.s, c, f['pose'])
        tb, tf = overlay_tiles(img, m, v, rgb_b, al_b), overlay_tiles(img, m, v, rgb_f, al_f)
        tiles += [label(img, f"{f['view']} IoU {st_b[i]['iou']:.3f} -> {st_f[i]['iou']:.3f}"), label(tb[2], 'base'), label(tf[2], 'fur'), label(tf[1], 'fur render')]
        if len(dtiles) < 12:
            dtiles += [label(img, f['view']), label(label_tile(lab, al_b), 'regions'), label(tb[2], 'base vs real')]
    cv2.imwrite(str(out / 'overlays.jpg'), cv2.cvtColor(grid(tiles, 4), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])
    ch = cv2.cvtColor(cv2.imread(str(out / 'deficit_chart.png')), cv2.COLOR_BGR2RGB)
    ex = grid(dtiles, 6)
    ch = cv2.resize(ch, (ex.shape[1], int(ch.shape[0] * ex.shape[1] / ch.shape[1])))
    cv2.imwrite(str(out / 'deficit.png'), cv2.cvtColor(np.concatenate([ch, ex], 0), cv2.COLOR_RGB2BGR))
    if not a.no_video:
        base_raw = load_ply(base_p)
        op = torch.sigmoid(base_raw.opacity) > 0.5
        centre = base_raw.means[op].median(0).values.cpu().numpy()
        turntable(base_raw, fur_full, out, centre)


if __name__ == '__main__':
    main()
