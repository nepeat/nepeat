"""Make photographic cutouts from selected emmanet detections and the reaction SAM masks."""

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps


def prepare(work, data, runtime, picks, dest):
    chosen = {p["id"]: p for p in picks}
    sources = {}
    for line in (work / "samples.jsonl").open():
        row = json.loads(line)
        for c in row["candidates"]:
            if c["id"] in chosen:
                sources[c["id"]] = row, c
    if set(sources) != set(chosen):
        raise ValueError("selection contains IDs absent from this scan")
    inputs, masks = work / "portraits", work / "masks"
    for d in (inputs, masks, dest):
        d.mkdir(exist_ok=True, parents=True)
    paths = []
    for token, (row, c) in sources.items():
        im = (
            ImageOps.exif_transpose(Image.open(row["path"]))
            .convert("RGB")
            .crop(c["rect"])
        )
        im.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
        path = inputs / f"{token}.png"
        im.save(path)
        if not any(masks.glob(f"{token}_mask*.png")):
            paths.append(path)
    if paths:
        subprocess.run(
            [
                runtime,
                "image",
                *paths,
                "--models",
                data / "onnx",
                "--out",
                masks,
                "--sam-fp16",
                "--id-fp16",
            ],
            check=True,
        )
    for token, pick in chosen.items():
        photo = Image.open(inputs / f"{token}.png").convert("RGB")
        if "coat_box" in pick:
            box = tuple(round(v * n) for v, n in zip(pick["coat_box"], photo.size * 2))
            photo.crop(box).save(dest / "coat.jpg", quality=96)
        # The box is relative to the full, padded detection crop and keeps the whiskers and ears.
        rect = [round(t * n) for t, n in zip(pick["box"], photo.size * 2)]
        color = photo.crop(rect)
        eyes = [
            tuple(round(v * (n - 1)) for v, n in zip(point, color.size))
            for point in pick["eyes"]
        ]
        matching = []
        for path in masks.glob(f"{token}_mask*.png"):
            with Image.open(path) as src:
                matte = src.convert("L").crop(rect)
            if all(matte.getpixel(point) > 127 for point in eyes):
                matching.append(matte)
        if not matching:
            raise ValueError(
                f"no segmentation mask contains both marked eyes for {pick['name']}"
            )
        matte = max(matching, key=lambda m: np.asarray(m).mean())
        alpha = matte.filter(ImageFilter.GaussianBlur(0.75))
        a = np.asarray(alpha) / 255
        h, w = a.shape
        y, x = np.mgrid[:h, :w]
        # Fade chest fur into the bodywork, including any edge that touches the source crop.
        bottom = np.clip((h - 0.5 - y) / (h * 0.215), 0, 1)
        edge = np.minimum.reduce(
            [
                (x + 0.5) / (w * 0.085),
                (w - 0.5 - x) / (w * 0.085),
                (y + 0.5) / (h * 0.045),
                bottom,
            ]
        )
        a *= np.clip(edge, 0, 1)
        color.putalpha(Image.fromarray(np.uint8(a * 255)))
        color.thumbnail((440, 440), Image.Resampling.LANCZOS)
        color.save(dest / (pick["name"] + ".png"), optimize=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--work", type=Path, default=Path("work"))
    p.add_argument("--data", type=Path, required=True)
    p.add_argument("--runtime", type=Path, required=True)
    p.add_argument("--selection", type=Path, default=Path("selection.json"))
    p.add_argument("--out", type=Path, default=Path("portraits"))
    a = p.parse_args()
    prepare(a.work, a.data, a.runtime, json.loads(a.selection.read_text()), a.out)
