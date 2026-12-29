"""Marks the photos in which a program sees a face, so that somebody looks whether it is a real person's or printed on a package.

Usage: faces.py    reads manifest.jsonl, writes readings/faces.jsonl
"""
import urllib.request
from concurrent.futures import ProcessPoolExecutor

import cv2

from common import AGENT, ROOT, rows, save

# YuNet by Shiqi Yu, MIT License.
MODEL = "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
finder = None


def work(photo):
    global finder
    im = cv2.imread(str(ROOT / photo["file"]), cv2.IMREAD_REDUCED_COLOR_2 if max(photo["w"], photo["h"]) > 2400 else cv2.IMREAD_COLOR)
    scale = 1000 / max(im.shape)
    im = cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    if finder is None:
        cv2.setNumThreads(1)
        finder = cv2.FaceDetectorYN.create(str(ROOT / "weights" / "yunet.onnx"), "", (320, 320), .72)
    finder.setInputSize(im.shape[1::-1])
    found = finder.detect(im)[1]
    return None if found is None else {"id": photo["id"], "faces": [[round(float(v) / side, 4) for v, side in zip(face[:4], (*im.shape[1::-1], *im.shape[1::-1]))] + [round(float(face[-1]), 3)] for face in found]}


if __name__ == "__main__":
    path = ROOT / "weights" / "yunet.onnx"
    if not path.exists():
        path.write_bytes(urllib.request.urlopen(urllib.request.Request(MODEL, headers={"User-Agent": AGENT})).read())
    photos = [p for p in rows(ROOT / "manifest.jsonl") if not p["copy_of"] and (p.get("status") == "counterexample" or any(line["status"] in ("accepted", "other date") for line in p["lines"]))]
    with ProcessPoolExecutor(10) as pool:
        found = [row for row in pool.map(work, photos, chunksize=16) if row]
    save(ROOT / "readings" / "faces.jsonl", found)
    print(len(photos), "photos,", len(found), "with something like a face")
