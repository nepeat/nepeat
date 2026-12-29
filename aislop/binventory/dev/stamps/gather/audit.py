"""A random sample of the accepted lines with their text, for a person or the lead to check.

Usage: audit.py COUNT SEED FOLDER    writes FOLDER/audit-N.jpg and FOLDER/audit.jsonl
"""
import random
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from common import ROOT, rows, save

if __name__ == "__main__":
    count, seed, folder = int(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3])
    folder.mkdir(parents=True, exist_ok=True)
    lines = [(photo["id"], line) for photo in rows(ROOT / "manifest.jsonl") if not photo["copy_of"] for line in photo["lines"] if line["status"] == "accepted"]
    sample = random.Random(seed).sample(lines, min(count, len(lines)))
    font = ImageFont.load_default(26)
    for n in range(0, len(sample), 30):
        sheet = Image.new("RGB", (1500, 15 * 104), "white")
        pen = ImageDraw.Draw(sheet)
        for i, (_, line) in enumerate(sample[n:n + 30]):
            x, y = i % 2 * 750, i // 2 * 104
            im = cv2.imread(str(ROOT / line["file"]))
            scale = min(680 / im.shape[1], 62 / im.shape[0], 2)
            im = cv2.resize(im, (max(1, int(im.shape[1] * scale)), max(1, int(im.shape[0] * scale))), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
            sheet.paste(Image.fromarray(np.asarray(im)[:, :, ::-1]), (x + 64, y + 4))
            pen.text((x + 4, y + 20), str(n + i + 1), "red", font)
            pen.text((x + 64, y + 68), (line["text"] or line["date_text"] or " ".join(line["dates"]))[:44], "blue", font)
            pen.line((x, y + 103, x + 750, y + 103), "gray")
        sheet.save(folder / f"audit-{n // 30}.jpg", quality=92)
    save(folder / "audit.jsonl", [{"n": i + 1, "photo": name, "file": line["file"], "text": line["text"], "date_text": line["date_text"], "dates": line["dates"], "readings": line["readings"], "ocr": line.get("ocr")} for i, (name, line) in enumerate(sample)])
    print(len(sample), "of", len(lines), "lines")
