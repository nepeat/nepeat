"""Side-by-side sheets of renders and portraits (base venv): env/run base python -m emma3d.asset.sheets [renders dir]
head_vs_portraits.jpg: the head from p24's / p49's composed cameras beside the portrait crops."""
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def main():
    rd = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'data/out/asset/renders'
    rows = []
    for pid in ('p24', 'p49'):
        r = cv2.imread(str(rd / f'head_{pid}_camera.png'))
        if r is None:
            continue
        p = cv2.imread(str(ROOT / f'data/out/head/BEST/portraits/{pid}_crop.jpg'))
        p = cv2.resize(p, (r.shape[1], r.shape[0]), interpolation=cv2.INTER_CUBIC)
        rows.append(np.concatenate([r, p], 1))
    if rows:
        w = max(x.shape[1] for x in rows)
        rows = [cv2.copyMakeBorder(x, 0, 0, 0, w - x.shape[1], cv2.BORDER_CONSTANT, value=(40, 40, 40)) for x in rows]
        cv2.imwrite(str(rd / 'head_vs_portraits.jpg'), np.concatenate(rows, 0), [cv2.IMWRITE_JPEG_QUALITY, 92])


if __name__ == '__main__':
    main()
