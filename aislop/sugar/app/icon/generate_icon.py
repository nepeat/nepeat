#!/usr/bin/env python3
"""Render the Sugar app icon.

Writes the 1024x1024 opaque sRGB AppIcon.png into the asset catalog and the
matching vector source AppIcon.svg next to this script. Geometry, palette and
shading live here so the PNG and SVG cannot drift apart.

Usage: python3 generate_icon.py
Requires Pillow (PIL).
"""

import argparse
import math
from pathlib import Path

from PIL import Image, ImageCms, ImageDraw

HERE = Path(__file__).resolve().parent
CATALOG = HERE.parent / "Assets.xcassets" / "AppIcon.appiconset"

GOLD_TOP = (0xFF, 0xE2, 0x4F)
GOLD_BOTTOM = (0xFF, 0xC6, 0x12)
GRADIENT_ANGLE = 20.0

TOP_FACE = (0xFF, 0xFD, 0xF4)
LEFT_FACE = (0xF6, 0xEC, 0xD6)
RIGHT_FACE = (0xDF, 0xCB, 0xA0)
EDGE = (0xAE, 0x86, 0x1E)
EDGE_ALPHA = 200
EDGE_WIDTH = 10
SHADOW = (0x6E, 0x48, 0x00)
SHADOW_ALPHA = 120

# Sugar cubes on a unit lattice: (i, j) on the ground plane, k = stack height.
# Two cubes side by side with a third resting across their seam.
CUBES = [(0, 0, 0), (1, 0, 0), (0.5, 0, 1)]
CUBE_SIZE = 232
# Optical centre of the cube group in the 1024 space (slightly high so the
# shadow below the cubes balances the tile).
CENTER = (512, 498)


def hexcolor(rgb):
    return "#%02x%02x%02x" % rgb


def cube_geometry(cubes, size, center):
    """Face polygons for every cube in 1024 space, plus the shadow footprint."""
    w = size * math.cos(math.radians(30))
    h = size * math.sin(math.radians(30))
    ox, oy = center

    def center_of(i, j, k):
        return (ox + (i - j) * w, oy + (i + j) * h - k * size)

    faces = []
    footprint = []
    for i, j, k in cubes:
        cx, cy = center_of(i, j, k)
        top = [(cx, cy - h), (cx + w, cy), (cx, cy + h), (cx - w, cy)]
        left = [(cx - w, cy), (cx, cy + h), (cx, cy + h + size), (cx - w, cy + size)]
        right = [(cx, cy + h), (cx + w, cy), (cx + w, cy + size), (cx, cy + h + size)]
        faces.append((i, j, k, top, left, right))
        if k == 0:
            footprint.append((cx, cy + h + size))
    # Painter's order: lower cubes first, then back-to-front.
    faces.sort(key=lambda f: (f[2], f[0] + f[1]))

    # Centre the bounding box of the cubes on the requested point.
    xs = [p[0] for f in faces for poly in f[3:] for p in poly]
    ys = [p[1] for f in faces for poly in f[3:] for p in poly]
    dx = center[0] - (min(xs) + max(xs)) / 2
    dy = center[1] - (min(ys) + max(ys)) / 2
    shifted = []
    for i, j, k, top, left, right in faces:
        shifted.append((i, j, k, [(x + dx, y + dy) for x, y in top],
                        [(x + dx, y + dy) for x, y in left],
                        [(x + dx, y + dy) for x, y in right]))
    footprint = [(x + dx, y + dy) for x, y in footprint]
    xs = [x for x, _ in footprint]
    ys = [y for _, y in footprint]
    shadow = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, (max(xs) - min(xs)) / 2 + w * 0.72, size * 0.42)
    return shifted, shadow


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


def render_png(faces, footprint, size, supersample=4):
    scale = size / 1024 * supersample
    big = size * supersample
    base = gradient(big).convert("RGBA")

    cx, cy, rx, ry = footprint
    tile = 256
    mask = Image.new("L", (tile, tile), 0)
    mp = mask.load()
    for y in range(tile):
        for x in range(tile):
            dx = (x + 0.5) / tile * 2 - 1
            dy = (y + 0.5) / tile * 2 - 1
            d = math.hypot(dx, dy)
            mp[x, y] = int(round(SHADOW_ALPHA * max(0.0, 1 - d) ** 1.6))
    mask = mask.resize((max(1, int(round(2 * rx * scale))), max(1, int(round(2 * ry * scale)))), Image.BICUBIC)
    shadow_layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    tint = Image.new("RGBA", mask.size, SHADOW + (255,))
    tint.putalpha(mask)
    shadow_layer.alpha_composite(tint, (int(round((cx - rx) * scale)), int(round((cy - ry) * scale))))
    base.alpha_composite(shadow_layer)

    layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    line = max(1, int(round(EDGE_WIDTH * scale)))
    edge = EDGE + (EDGE_ALPHA,)
    for _, _, _, top, left, right in faces:
        scale_poly = lambda poly: [(x * scale, y * scale) for x, y in poly]
        draw.polygon(scale_poly(left), fill=LEFT_FACE)
        draw.polygon(scale_poly(right), fill=RIGHT_FACE)
        draw.polygon(scale_poly(top), fill=TOP_FACE)
        for poly in (left, right, top):
            draw.line(scale_poly(poly + [poly[0]]), fill=edge, width=line, joint="curve")
    base.alpha_composite(layer)
    img = base.convert("RGB").resize((size, size), Image.LANCZOS)
    srgb = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    # Fixed profile date so rebuilds are byte-identical.
    srgb[24:36] = b"\x07\xea\x01\x02\x00\x00\x00\x00\x00\x00\x00\x00"
    return img, bytes(srgb)


def render_svg(faces, footprint, size):
    rad = math.radians(GRADIENT_ANGLE)
    x1, y1 = 0.5 - math.sin(rad) / 2, 0.5 - math.cos(rad) / 2
    x2, y2 = 0.5 + math.sin(rad) / 2, 0.5 + math.cos(rad) / 2
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}">',
        "  <title>Sugar</title>",
        "  <defs>",
        f'    <linearGradient id="gold" x1="{x1:.4f}" y1="{y1:.4f}" x2="{x2:.4f}" y2="{y2:.4f}">',
        f'      <stop offset="0" stop-color="{hexcolor(GOLD_TOP)}"/>',
        f'      <stop offset="1" stop-color="{hexcolor(GOLD_BOTTOM)}"/>',
        "    </linearGradient>",
        f'    <radialGradient id="shadow" cx="0.5" cy="0.5" r="0.5">',
        f'      <stop offset="0" stop-color="{hexcolor(SHADOW)}" stop-opacity="{SHADOW_ALPHA / 255:.3f}"/>',
        f'      <stop offset="0.45" stop-color="{hexcolor(SHADOW)}" stop-opacity="{SHADOW_ALPHA / 255 * 0.42:.3f}"/>',
        f'      <stop offset="1" stop-color="{hexcolor(SHADOW)}" stop-opacity="0"/>',
        "    </radialGradient>",
        "  </defs>",
        f'  <rect width="{size}" height="{size}" fill="url(#gold)"/>',
    ]
    cx, cy, rx, ry = footprint
    parts.append(f'  <ellipse cx="{cx:.2f}" cy="{cy:.2f}" rx="{rx:.2f}" ry="{ry:.2f}" fill="url(#shadow)"/>')
    stroke = f'stroke="{hexcolor(EDGE)}" stroke-opacity="{EDGE_ALPHA / 255:.3f}" stroke-width="{EDGE_WIDTH}" stroke-linejoin="round"'
    for _, _, _, top, left, right in faces:
        for poly, fill in ((left, LEFT_FACE), (right, RIGHT_FACE), (top, TOP_FACE)):
            pts = " ".join(f"{x:.2f},{y:.2f}" for x, y in poly)
            parts.append(f'  <polygon points="{pts}" fill="{hexcolor(fill)}" {stroke}/>')
    parts.append("</svg>")
    return "\n".join(parts) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", type=int, default=1024)
    args = parser.parse_args()

    faces, footprint = cube_geometry(CUBES, CUBE_SIZE, CENTER)
    img, srgb = render_png(faces, footprint, args.size)
    CATALOG.mkdir(parents=True, exist_ok=True)
    img.save(CATALOG / "AppIcon.png", "PNG", optimize=True, icc_profile=srgb)
    (HERE / "AppIcon.svg").write_text(render_svg(faces, footprint, 1024), encoding="utf-8")
    print(f"wrote {CATALOG / 'AppIcon.png'} ({img.size[0]}x{img.size[1]}, {img.mode})")
    print(f"wrote {HERE / 'AppIcon.svg'}")


if __name__ == "__main__":
    main()
