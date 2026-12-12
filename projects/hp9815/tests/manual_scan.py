"""Extract the independent alphabet dot fixture from HP's 9815A manual scan.

Usage: python tests/manual_scan.py /path/to/9815ausr.pdf
Requires Poppler pdfimages and Pillow. Prints the fixture on stdout.
"""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile

from PIL import Image, ImageFilter

pdf = Path(sys.argv[1])
if hashlib.sha256(pdf.read_bytes()).hexdigest() != (
    "401964fadd8f74f36f5fcac47e9e392d926c60a442748fc4057660f8b246daf6"
):
    raise SystemExit("coordinates are calibrated for the 9815ausr.pdf scan in README.md")

with tempfile.TemporaryDirectory() as tmp:
    prefix = Path(tmp) / "page"
    subprocess.run(["pdfimages", "-png", "-f", "41", "-l", "41", pdf, prefix], check=True)
    with Image.open(prefix.with_name("page-000.png")) as scan:
        # Printed p.29, 300 dpi. Use a 3x3 mean to reject isolated scan speckles.
        ink = scan.convert("L").filter(ImageFilter.BoxBlur(1))
        for i, letter in enumerate("ABCDEFGHIJKLMNOPQRSTUVWXYZ"):
            line, cell = divmod(i, 16)
            rows = []
            for y in range(7):
                bits = 0
                for x in range(5):
                    cx = round(1527.7 + 33.19 * cell + 4.48 * x)
                    cy = round(688.2 + 50.4 * line + 5.13 * y + 0.13 * cell)
                    bits = 2 * bits + (ink.getpixel((cx, cy)) < 127)
                rows.append(f"{bits:02x}")
            print(letter, *rows)
