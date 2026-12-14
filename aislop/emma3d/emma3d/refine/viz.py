"""Pictures: registration overlays, sheets, labelled tiles, a tiny line plot (no matplotlib in base)."""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image, ImageDraw


def u8(x):
    return (np.clip(x, 0, 1) * 255).astype(np.uint8) if x.dtype != np.uint8 else x


def label(img, text, color=(255, 255, 0)):
    im = Image.fromarray(u8(img)).convert('RGB')
    d = ImageDraw.Draw(im)
    for k, line in enumerate(text.split('\n')):
        d.text((5, 4 + 12 * k), line, fill=(0, 0, 0))
        d.text((4, 3 + 12 * k), line, fill=color)
    return np.asarray(im)


def overlay_tiles(img, mask, valid, rgb, alpha):
    """img (H,W,3) 0..1, mask/alpha (H,W) 0..1, rgb render. -> [real, render over real, silhouette agreement]."""
    comp = rgb + (1 - alpha[..., None]) * img * 0.35
    m, a = mask > 0.5, alpha > 0.5
    diff = img * 0.25
    diff = np.where((m & a)[..., None], [0.1, 0.75, 0.1], diff)
    diff = np.where((m & ~a)[..., None], [0.9, 0.15, 0.1], diff)
    diff = np.where((~m & a)[..., None], [0.2, 0.35, 1.0], diff)
    diff = np.where((~valid)[..., None], diff * 0.3, diff)
    return [img, comp, diff]


def grid(tiles, cols, bg=30):
    h, w = tiles[0].shape[:2]
    rows = (len(tiles) + cols - 1) // cols
    out = np.full((rows * h, cols * w, 3), bg, np.uint8)
    for k, t in enumerate(tiles):
        out[(k // cols) * h:(k // cols + 1) * h, (k % cols) * w:(k % cols + 1) * w] = u8(t)[..., :3]
    return out


def line_plot(series, xlabels, title, size=(760, 420), ylabel=''):
    """series: {name: (ys, colour)} plotted against positions 0..n-1 labelled xlabels."""
    W, H = size
    im = Image.new('RGB', size, (255, 255, 255))
    d = ImageDraw.Draw(im)
    L, Rm, T, B = 70, 150, 40, 50
    ys = [y for v, _ in series.values() for y in v if y is not None and np.isfinite(y)]
    lo, hi = min(ys), max(ys)
    pad = (hi - lo) * 0.1 or 0.5
    lo, hi = lo - pad, hi + pad
    n = len(xlabels)
    X = lambda i: L + (W - L - Rm) * i / max(n - 1, 1)
    Y = lambda y: T + (H - T - B) * (1 - (y - lo) / (hi - lo))
    d.text((L, 12), title, fill=(0, 0, 0))
    d.line([(L, T), (L, H - B), (W - Rm, H - B)], fill=(0, 0, 0))
    for k in range(5):
        y = lo + (hi - lo) * k / 4
        d.line([(L - 4, Y(y)), (W - Rm, Y(y))], fill=(225, 225, 225))
        d.text((8, Y(y) - 6), f'{y:.3g}', fill=(60, 60, 60))
    for i, xl in enumerate(xlabels):
        d.text((X(i) - 6, H - B + 8), str(xl), fill=(60, 60, 60))
    d.text((L + (W - L - Rm) // 2 - 40, H - 20), 'sightings fused', fill=(0, 0, 0))
    d.text((8, T - 20), ylabel, fill=(0, 0, 0))
    for k, (name, (v, col)) in enumerate(series.items()):
        pts = [(X(i), Y(y)) for i, y in enumerate(v) if y is not None]
        if len(pts) > 1:
            d.line(pts, fill=col, width=3)
        for p in pts:
            d.ellipse([p[0] - 4, p[1] - 4, p[0] + 4, p[1] + 4], fill=col)
        d.line([(W - Rm + 12, T + 18 * k + 6), (W - Rm + 32, T + 18 * k + 6)], fill=col, width=3)
        d.text((W - Rm + 38, T + 18 * k), name, fill=(0, 0, 0))
    return np.asarray(im)
