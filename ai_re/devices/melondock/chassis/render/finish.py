"""Put the backdrop and labels on the raw renders: uv run render/finish.py RAW_DIR MESH_DIR OUT_DIR"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow", "numpy", "matplotlib"]
# ///
import json
import sys
from pathlib import Path

import numpy as np
from matplotlib import font_manager
from PIL import Image, ImageDraw, ImageFont

raw, mesh, out = (Path(p) for p in sys.argv[1:4])
placeholder = json.loads((mesh / "scene.json").read_text())["placeholder"]
out.mkdir(parents=True, exist_ok=True)
FONT = font_manager.findfont("DejaVu Sans")
# Label text, its place and the point it names, all as fractions of the picture.
LABELS = json.loads((Path(__file__).parent / "labels.json").read_text())

for f in sorted(raw.glob("*.png")):
    im = Image.open(f).convert("RGBA")
    w, h = im.size
    v = np.linspace(0, 1, h)[:, None]
    u = np.linspace(-1, 1, w)[None, :]
    glow = np.clip(1 - .35 * (u ** 2 + (1.6 * (v - .55)) ** 2), 0, 1)[..., None]
    back = np.array([196, 205, 207]) * glow + np.array([232, 236, 234]) * .12
    page = Image.fromarray(np.clip(back, 0, 255).astype(np.uint8)).convert("RGBA")
    page.alpha_composite(im)
    d = ImageDraw.Draw(page)
    font = ImageFont.truetype(FONT, round(w / 80))
    for text, (tx, ty), (px, py) in LABELS.get(f.stem, []):
        box = d.multiline_textbbox((tx * w, ty * h), text, font=font, anchor="mm", align="center")
        pad = w / 200
        d.line([(tx * w, ty * h), (px * w, py * h)], fill=(25, 30, 32, 255), width=max(2, w // 900))
        r = w / 420
        d.ellipse([px * w - r, py * h - r, px * w + r, py * h + r], fill=(25, 30, 32, 255))
        d.rounded_rectangle([box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad], pad, fill=(250, 251, 250, 235))
        d.multiline_text((tx * w, ty * h), text, font=font, fill=(25, 30, 32), anchor="mm", align="center")
    if placeholder:
        d.text((w * .985, h * .975), "Preview: placeholder circuit board", font=font, fill=(60, 66, 68), anchor="rs")
    page.convert("RGB").save(out / f"{f.stem}.jpg", quality=88, optimize=True)
    print(f.stem, w, h, (out / f"{f.stem}.jpg").stat().st_size // 1024, "KB")
