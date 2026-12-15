"""Before / after grey sheet of the tail tip (v4.9c above v4.9d): rest and stand from her right, look_right from behind
her right shoulder, close (17 cm across) and stand wide (34 cm), each panel 1000 px.
  env/run base python -m emma3d.asset.tail_sheet_v49d DIR   (DIR holds tail_v49c_*.png, tail_v49d_*.png, tailwide_*.png)"""
import sys
from pathlib import Path

import cv2
import numpy as np

d = Path(sys.argv[1]); rows = []
for tag, lab in (('v49c', 'v4.9c (before)'), ('v49d', 'v4.9d (after): last ~12 cm re-lofted, r 29 -> 14 -> 6 mm, rounded end')):
    panels = []
    for f, cap in ((f'tail_{tag}_rest.png', 'rest, from her right'), (f'tail_{tag}_stand.png', 'stand, from her right'),
                   (f'tail_{tag}_look_right.png', 'look_right, rear 3/4'), (f'tailwide_{tag}_stand.png', 'stand, wide')):
        im = cv2.imread(str(d / f), cv2.IMREAD_UNCHANGED)
        a = im[..., 3:4].astype(np.float32) / 255
        rgb = (im[..., :3] * a + 96 * (1 - a)).astype(np.uint8)
        cv2.putText(rgb, cap, (16, 40), 0, 1.0, (255, 255, 255), 2)
        panels.append(rgb)
    bar = np.zeros((50, 4000, 3), np.uint8); cv2.putText(bar, lab, (12, 36), 0, 1.1, (255, 255, 255), 2)
    rows += [bar, np.hstack(panels)]
cv2.imwrite(str(d / 'tail_tip_v49c_v49d.jpg'), np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 90])
