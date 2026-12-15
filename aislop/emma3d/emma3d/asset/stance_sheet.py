"""Before / after side sheet against IMG_3207 (level, her right; body ruler scale 1.2762 px/mm): per pose, row 1 the
v4.9 bare envelope, row 2 the v4.9b one, each as photo | render | overlay with her matte (green) and the render
outline (magenta). Both rows share one placement, found on the BEFORE stand render (feet on her floor line, rump on her
rump, as fur/side_sheet.py does), so the after row shows how the pose moved, not a re-fit. Prints the dorsal height
gap (her matte top - render top, mm) over the hip and the shoulder joints, and IoU.

  env/run base python -m emma3d.asset.stance_sheet --before PFX_A --after PFX_B --poses stand,alert,look_right --out DIR
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from emma3d.fur.side_sheet import floor_rump

ROOT = Path(__file__).resolve().parents[2]
PPM = 1.2762


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--before', required=True)
    ap.add_argument('--after', required=True)
    ap.add_argument('--poses', default='stand,alert,look_right')
    ap.add_argument('--out', required=True)
    ap.add_argument('--scale', type=float, default=2.0)
    ap.add_argument('--labels', default='v4.9 (before),v4.9b (after)')
    a = ap.parse_args()
    s = a.scale; ppm = PPM * s
    idx = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()}
    e = idx['ph_IMG_3207_jpg']
    img = cv2.imread(e['source_image'])
    if img.shape[1] != e['image_wh'][0]:
        img = cv2.resize(img, tuple(e['image_wh']), interpolation=cv2.INTER_AREA)
    from emma3d.paint.mv_views import full_mask
    mk = full_mask(e, img.shape)
    ph = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
    pm = cv2.resize(mk, None, fx=s, fy=s, interpolation=cv2.INTER_NEAREST) > 127
    H_, W_ = ph.shape[:2]
    infoA, infoB = (json.loads(Path(p + '.json').read_text()) for p in (a.before, a.after))
    poses = a.poses.split(',')
    # one placement for everything, from the before stand render
    R0 = cv2.imread(f'{a.before}_stand.png', cv2.IMREAD_UNCHANGED)
    (pcx, pby), (rcx, rby) = floor_rump(pm, ppm), floor_rump(R0[..., 3] > 127, ppm)
    M = np.float32([[1, 0, pcx - rcx], [0, 1, pby - rby]])
    k = infoA['k_px_per_m']
    def col(y, info):     # world y -> sheet column
        return info['W'] / 2 + (info['YC'] - y) * k + (pcx - rcx)
    def top_mm(m, c):
        c = int(round(c)); rows = np.nonzero(m[:, max(c - 3, 0):c + 4].any(1))[0]
        return (pby - rows.min()) / ppm if len(rows) else float('nan')
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rep = {}
    for p in poses:
        rows, masks = [], []
        for tag, pfx, info in (('before', a.before, infoA), ('after', a.after, infoB)):
            R = cv2.imread(f'{pfx}_{p}.png', cv2.IMREAD_UNCHANGED)
            Rw = cv2.warpAffine(R, M, (W_, H_), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0, 0))
            al = Rw[..., 3:].astype(np.float32) / 255
            rr = (Rw[..., :3] * al + 118 * (1 - al)).astype(np.uint8)
            rm = al[..., 0] > 0.5
            J = info['poses'][p]
            ch, cs_ = col(J['hip_y'], info), col(J['shoulder_y'], info)
            rep.setdefault(p, {})[tag] = {
                'rump_gap_mm': round(top_mm(pm, ch) - top_mm(rm, ch), 1),
                'rear_gap_mm': round(top_mm(pm, col(J['hip_y'] + 0.03, info)) - top_mm(rm, col(J['hip_y'] + 0.03, info)), 1),
                'withers_gap_mm': round(top_mm(pm, cs_) - top_mm(rm, cs_), 1),
                'iou': round(float((pm & rm).sum() / max((pm | rm).sum(), 1)), 3)}
            rows.append((rr, rm, ch, cs_)); masks.append(rm)
        ys, xs = np.nonzero(pm | masks[0] | masks[1])
        pad = int(30 * s)
        x0, x1 = max(0, xs.min() - pad), min(W_, xs.max() + pad); y0, y1 = max(0, ys.min() - pad), min(H_, ys.max() + pad)
        blocks = []
        for (rr, rm, ch, cs_), tag, lab in zip(rows, ('before', 'after'), a.labels.split(',')):
            P_, Q_ = ph[y0:y1, x0:x1].copy(), rr[y0:y1, x0:x1].copy()
            ov = cv2.addWeighted(P_, 0.5, Q_, 0.5, 0)
            for I in (P_, Q_, ov):
                cv2.line(I, (0, int(pby) - y0), (I.shape[1], int(pby) - y0), (0, 0, 255), 1)
                for c_, nm in ((ch, 'hip'), (cs_, 'shoulder')):
                    cv2.line(I, (int(c_) - x0, 0), (int(c_) - x0, I.shape[0]), (255, 160, 0), 1)
                for m_, colr in ((pm[y0:y1, x0:x1], (0, 220, 0)), (rm[y0:y1, x0:x1], (220, 0, 220))):
                    cs, _ = cv2.findContours(m_.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
                    cv2.drawContours(I, cs, -1, colr, 2)
            bar = np.zeros((48, P_.shape[1] * 3, 3), np.uint8)
            cv2.putText(bar, f"{p}: {lab}  | IMG_3207 photo | bare envelope (no fur) | overlay   green: her matte, magenta: render, "
                             f"orange: hip and shoulder joints, red: floor   {json.dumps(rep[p][tag])}", (10, 32), 0, 0.8, (255, 255, 255), 2)
            blocks += [bar, np.hstack([P_, Q_, ov])]
        cv2.imwrite(str(out / f'side_3207_{p}.jpg'), np.vstack(blocks), [cv2.IMWRITE_JPEG_QUALITY, 90])
    print(json.dumps(rep))


if __name__ == '__main__':
    main()
