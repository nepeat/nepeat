"""Turn a photo into a stock HP 9815A printer program. Requires Pillow."""

import argparse
from pathlib import Path

from PIL import Image, ImageFilter, ImageOps, ImageStat


# Printable subset with the same codes as ASCII in the HP printer ROM.
PALETTE = " .,:-=/()<>+ILTVAOUYXHMWZEB8#@%?"
CELL = (6, 10)  # five heated dots per cell, seven rows and three feed increments


def printer_font():
    listing = Path(__file__).with_name("src") / "printer.hex"
    data = bytearray()
    for line in listing.read_text().splitlines():
        fields = line.partition("#")[0].split()
        if fields and fields[0].endswith(":"):
            if fields.pop(0) == "602d:":
                break
        data.extend(bytes.fromhex("".join(fields)))
    result = {}
    for ch in PALETTE:
        offset = (ord(ch) - 32) * 5
        tile = Image.new("L", CELL)
        for x, column in enumerate(reversed(data[offset:offset + 5])):
            for y in range(7):
                if column & (1 << y):
                    tile.putpixel((x, y + 1), 255)
        result[ch] = tile
    return result


def features(tile):
    # Local averages preserve the slope of an ear or the position of an eye.
    mean = ImageStat.Stat(tile).mean[0]
    small = tile.resize((2, 3), Image.Resampling.BOX)
    return [mean * 5, *(value - mean for value in small.tobytes())]


def render(photo, cols, height):
    glyphs = printer_font()
    patterns = {ch: features(tile) for ch, tile in glyphs.items()}
    size = cols * CELL[0], height * CELL[1]
    gray = ImageOps.fit(photo.convert("L"), size, method=Image.Resampling.LANCZOS)
    gray = ImageOps.autocontrast(gray, cutoff=2).filter(
        ImageFilter.UnsharpMask(radius=3, percent=190, threshold=3))
    # Scale black to the densest printable glyph's average ink coverage.
    max_ink = max(ImageStat.Stat(tile).mean[0] for tile in glyphs.values())
    target = gray.point(lambda level: round(max_ink * (1 - level / 255)))
    paper = Image.new("L", size, 255)
    rows = []
    for y in range(0, size[1], CELL[1]):
        row = []
        for x in range(0, size[0], CELL[0]):
            sample = features(target.crop((x, y, x + CELL[0], y + CELL[1])))
            ch = min(patterns, key=lambda c: sum(
                (a - b) ** 2 for a, b in zip(patterns[c], sample)))
            paper.paste(ImageOps.invert(glyphs[ch]), (x, y))
            row.append(ch)
        rows.append("".join(row))
    return rows, paper


def program(rows, budget):
    # Full strips wrap every 16 characters. One NEW LINE marks each cut.
    # The last short row is flushed by END alpha itself (manual, pp. 28–29).
    strips = [[row[x:x + 16] for row in rows] for x in range(0, len(rows[0]), 16)]
    steps = 2 + sum(map(len, rows)) + len(strips) - 1 + len(rows) - 1 + 1 + 1
    assert steps <= budget
    lines = [
        f"HP 9815A   {steps} program steps   printer switch NORM",
        f"Start in PRGM at a free block of {steps} steps. Key CALL/ALPHA twice.",
        "Key each character between the bars. Use BLANK for each space.",
        "The bars and the line breaks on this sheet are not keys.",
        "",
    ]
    for strip in strips[:-1]:
        lines.extend(f"|{row}|" for row in strip)
        lines.extend(["Press NEW LINE once (blank cut line).", ""])
    for i, row in enumerate(strips[-1]):
        suffix = "  NEW LINE" if i < len(rows) - 1 else ""
        lines.append(f"|{row}|{suffix}")
    lines.extend(["Press CALL/ALPHA once to close, then END.",
                  "Switch to RUN and run from the start of the block.",
                  "Cut at the blank lines. Trim margins and align strips from left to right."])
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("prefix", type=Path, help="output prefix for .txt and .png")
    parser.add_argument("--dots", action="store_true", help="write a dithered 160 x 176 PBM for the custom bitmap ROM")
    parser.add_argument("--expanded", action="store_true", help="target option 001 (2008 steps)")
    parser.add_argument("--crop", nargs=4, type=int, metavar=("L", "T", "R", "B"),
                        help="crop coordinates after EXIF rotation")
    args = parser.parse_args()
    with Image.open(args.image) as source:
        photo = ImageOps.exif_transpose(source)
        if args.crop:
            l, t, r, b = args.crop
            if not (0 <= l < r <= photo.width and 0 <= t < b <= photo.height):
                parser.error("crop must fall inside the oriented image")
            photo = photo.crop(args.crop)
        if args.dots:
            if args.expanded:
                parser.error("--expanded applies to character portraits")
            gray = ImageOps.fit(photo.convert("L"), (160, 176), method=Image.Resampling.LANCZOS)
            gray = ImageOps.autocontrast(gray, cutoff=1).filter(ImageFilter.UnsharpMask(1.5, 140, 2))
            args.prefix.parent.mkdir(parents=True, exist_ok=True)
            gray.convert("1", dither=Image.Dither.FLOYDSTEINBERG).save(args.prefix.with_suffix(".pbm"))
            return
        cols, height, budget = (53, 37, 2008) if args.expanded else (25, 18, 472)
        rows, paper = render(photo, cols, height)
    args.prefix.parent.mkdir(parents=True, exist_ok=True)
    args.prefix.with_suffix(".txt").write_text(program(rows, budget), encoding="ascii")
    paper.resize((paper.width * 4, paper.height * 4), Image.Resampling.NEAREST).save(
        args.prefix.with_suffix(".png"))


if __name__ == "__main__":
    main()
