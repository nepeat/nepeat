"""Fur hue gate on the final body and neck albedo tiles: fur is never blue or green, but white-balancing photos lit
by a window or a screen leaves such casts (IMG_1532 has a green laptop screen beside her), and the hair shader's
dark-end calibration amplifies them. Darks and mids get b* >= 2.5 (fading to 0 at L 70) and a hue no greener than
about 73 degrees (a* >= 0.30 b*, full below L 68, none above 80). White fur that is yellow-green (L > 70, b* > 8 and
a* < 0.25 b*) gets b* pulled to at most 8 + 0.3 (b* - 8) and a* >= 0.2 b*; ordinary cream whites stay as they are.
Reads the *.preblue.png backups, writes in place.

  env/run base python -m emma3d.paint.hue_gate
"""
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
D = ROOT / 'data/out/paint/head2/final49'


def main():
    for f in ('albedo_body46b_4k.png', 'albedo_neck46b_4k.png'):
        bk = D / f.replace('.png', '.preblue.png')
        if not bk.exists():
            bk.write_bytes((D / f).read_bytes())
        a = cv2.imread(str(bk), cv2.IMREAD_UNCHANGED); bgr = a[..., :3].astype(np.float32) / 255
        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB); L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]
        used = bgr.sum(2) > 0.02
        bfloor = np.interp(L, [0, 45, 70, 101], [2.5, 2.5, 0.0, -50.0]).astype(np.float32)
        B2 = np.where(used & (B < bfloor), bfloor, B)
        w = np.interp(L, [0, 68, 80, 101], [1.0, 1.0, 0.0, 0.0]).astype(np.float32)
        afloor = 0.30 * np.maximum(B2, 0)
        A2 = np.where(used & (A < afloor), A + (afloor - A) * w, A)
        yg = used & (L > 70) & (B2 > 8) & (A2 < 0.25 * B2)          # yellow-green whites
        B2 = np.where(yg, 8 + 0.3 * (B2 - 8), B2); A2 = np.where(yg, np.maximum(A2, 0.2 * B2), A2)
        print(f, 'yellow-green whites', int(yg.sum()), 'share of used', round(float(yg.sum() / used.sum()), 3))
        ch = used & ((np.abs(A2 - A) > 0.05) | (np.abs(B2 - B) > 0.05))
        lab[..., 1] = A2; lab[..., 2] = B2
        out = np.clip(cv2.cvtColor(lab, cv2.COLOR_LAB2BGR), 0, 1)
        res = a.copy(); res[..., :3] = np.where(ch[..., None], (out * 255 + 0.5).astype(np.uint8), a[..., :3])
        cv2.imwrite(str(D / f), res)
        print(f, 'texels changed', int(ch.sum()), 'share of used', round(float(ch.sum() / used.sum()), 3))


if __name__ == '__main__':
    main()
