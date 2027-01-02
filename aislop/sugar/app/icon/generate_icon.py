#!/usr/bin/env python3
"""Render the Sugar app icon.

Writes the 1024x1024 opaque sRGB AppIcon.png into the asset catalog and the
matching vector source AppIcon.svg next to this script. Geometry, palette and
stroke weights live here so the PNG and SVG cannot drift apart.

Usage: python3 generate_icon.py [--size 1024]
Requires Pillow (PIL).
"""

import argparse
import math
from pathlib import Path

from PIL import Image, ImageCms, ImageDraw

HERE = Path(__file__).resolve().parent
CATALOG = HERE.parent / "Assets.xcassets" / "AppIcon.appiconset"

INK = (0x14, 0x18, 0x1A)
CREAM = (0xFF, 0xFD, 0xF4)
GOLD_TOP = (0xFF, 0xE2, 0x4F)
GOLD_BOTTOM = (0xFF, 0xC6, 0x12)
GRADIENT_ANGLE = 20.0

# Catmull-Rom control points of the glucose line, in 1024 space.
CURVE = [(150, 560), (290, 610), (420, 400), (560, 590), (690, 440), (790, 430)]
STROKE = 92
DOT_RADIUS = 116
RING_RATIO = 0.60


def hexcolor(rgb):
    return "#%02x%02x%02x" % rgb


def catmull_rom(points):
    """Turn a point list into cubic Bezier segments [(p0, c1, c2, p3), ...]."""
    pts = [points[0]] + list(points) + [points[-1]]
    segments = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        segments.append((p1, c1, c2, p2))
    return segments


def sample(segments, steps=160):
    pts = []
    for p0, c1, c2, p3 in segments:
        for i in range(steps + 1):
            t = i / steps
            mt = 1 - t
            pts.append((
                mt**3 * p0[0] + 3 * mt**2 * t * c1[0] + 3 * mt * t**2 * c2[0] + t**3 * p3[0],
                mt**3 * p0[1] + 3 * mt**2 * t * c1[1] + 3 * mt * t**2 * c2[1] + t**3 * p3[1],
            ))
    return pts


def offset_segments(segments, dx, dy):
    return [tuple((p[0] + dx, p[1] + dy) for p in seg) for seg in segments]


def center_offset(segments, size):
    """Offset that puts the bounding box of the whole mark (line + dot) on center."""
    pts = sample(segments)
    end = segments[-1][3]
    xs = [p[0] for p in pts] + [end[0] - DOT_RADIUS, end[0] + DOT_RADIUS]
    ys = [p[1] for p in pts] + [end[1] - DOT_RADIUS, end[1] + DOT_RADIUS]
    half = STROKE / 2
    min_x, max_x = min(xs) - half, max(xs) + half
    min_y, max_y = min(ys) - half, max(ys) + half
    return size / 2 - (min_x + max_x) / 2, size / 2 - (min_y + max_y) / 2


def stamp(draw, pts, width, fill, scale):
    r = width * scale / 2
    last = pts[0]

    def dot(p):
        draw.ellipse((p[0] * scale - r, p[1] * scale - r, p[0] * scale + r, p[1] * scale + r), fill=fill)

    dot(last)
    for p in pts[1:]:
        distance = math.dist(last, p)
        steps = max(1, int(math.ceil(distance)))
        for i in range(1, steps + 1):
            t = i / steps
            dot((last[0] + (p[0] - last[0]) * t, last[1] + (p[1] - last[1]) * t))
        last = p


def gradient(size):
    """Diagonal gold gradient, rendered on a small tile and upscaled."""
    tile = 256
    img = Image.new("RGB", (tile, tile))
    px = img.load()
    rad = math.radians(GRADIENT_ANGLE)
    dx, dy = math.sin(rad), math.cos(rad)
    span = abs(dx) * (tile - 1) + abs(dy) * (tile - 1)
    for y in range(tile):
        for x in range(tile):
            t = min(1.0, max(0.0, (x * dx + y * dy) / span))
            px[x, y] = tuple(int(round(GOLD_TOP[i] + (GOLD_BOTTOM[i] - GOLD_TOP[i]) * t)) for i in range(3))
    return img.resize((size, size), Image.BICUBIC)


def render_png(segments, size, supersample=4):
    scale = size / 1024 * supersample
    big = size * supersample
    base = gradient(big).convert("RGBA")
    layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    pts = sample(segments)
    end = segments[-1][3]
    # Stop the stroke inside the ring so the ring stays circular.
    cut = DOT_RADIUS - STROKE * 0.15
    stamp(draw, [p for p in pts if math.dist(p, end) > cut], STROKE, INK, scale)
    draw.ellipse(
        ((end[0] - DOT_RADIUS) * scale, (end[1] - DOT_RADIUS) * scale,
         (end[0] + DOT_RADIUS) * scale, (end[1] + DOT_RADIUS) * scale),
        fill=INK,
    )
    inner = DOT_RADIUS * RING_RATIO
    draw.ellipse(
        ((end[0] - inner) * scale, (end[1] - inner) * scale,
         (end[0] + inner) * scale, (end[1] + inner) * scale),
        fill=CREAM,
    )
    base.alpha_composite(layer)
    img = base.convert("RGB").resize((size, size), Image.LANCZOS)
    srgb = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    # Fixed profile date so rebuilds are byte-identical.
    srgb[24:36] = b"\x07\xea\x01\x02\x00\x00\x00\x00\x00\x00\x00\x00"
    return img, bytes(srgb)


def render_svg(segments, size):
    first = segments[0][0]
    d = [f"M{first[0]:.2f} {first[1]:.2f}"]
    for _, c1, c2, p3 in segments:
        d.append(f"C{c1[0]:.2f} {c1[1]:.2f} {c2[0]:.2f} {c2[1]:.2f} {p3[0]:.2f} {p3[1]:.2f}")
    end = segments[-1][3]
    inner = DOT_RADIUS * RING_RATIO
    rad = math.radians(GRADIENT_ANGLE)
    x1, y1 = 0.5 - math.sin(rad) / 2, 0.5 - math.cos(rad) / 2
    x2, y2 = 0.5 + math.sin(rad) / 2, 0.5 + math.cos(rad) / 2
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}">
  <title>Sugar</title>
  <defs>
    <linearGradient id="gold" x1="{x1:.4f}" y1="{y1:.4f}" x2="{x2:.4f}" y2="{y2:.4f}">
      <stop offset="0" stop-color="{hexcolor(GOLD_TOP)}"/>
      <stop offset="1" stop-color="{hexcolor(GOLD_BOTTOM)}"/>
    </linearGradient>
  </defs>
  <rect width="{size}" height="{size}" fill="url(#gold)"/>
  <path d="{' '.join(d)}" fill="none" stroke="{hexcolor(INK)}" stroke-width="{STROKE}" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="{end[0]:.2f}" cy="{end[1]:.2f}" r="{DOT_RADIUS}" fill="{hexcolor(INK)}"/>
  <circle cx="{end[0]:.2f}" cy="{end[1]:.2f}" r="{inner:.2f}" fill="{hexcolor(CREAM)}"/>
</svg>
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", type=int, default=1024)
    args = parser.parse_args()

    segments = catmull_rom(CURVE)
    dx, dy = center_offset(segments, 1024)
    segments = offset_segments(segments, dx, dy)

    img, srgb = render_png(segments, args.size)
    CATALOG.mkdir(parents=True, exist_ok=True)
    img.save(CATALOG / "AppIcon.png", "PNG", optimize=True, icc_profile=srgb)
    (HERE / "AppIcon.svg").write_text(render_svg(segments, 1024), encoding="utf-8")
    print(f"wrote {CATALOG / 'AppIcon.png'} ({img.size[0]}x{img.size[1]}, {img.mode})")
    print(f"wrote {HERE / 'AppIcon.svg'}")


if __name__ == "__main__":
    main()
