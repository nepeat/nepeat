"""Run the emma reaction detector and identity checkpoints on real gallery and camera images."""

import argparse
import csv
import fcntl
import hashlib
import json
import os
import subprocess
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import torch
from emmanet.identity import crop_rect, load_identity, score_pils
from emmanet.labels import open_image
from PIL import Image
from ultralytics import YOLO


def load_rgb(path):
    bgr = cv2.imread(str(path))
    if bgr is None:
        return np.asarray(open_image(path).convert("RGB"))
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)


def inputs(data, work, clips):
    for name in ("emma_pet", "protect"):
        for line in (data / "manifests" / f"{name}.jsonl").open():
            item = json.loads(line)
            if name == "protect" and item.get("meta", {}).get("location") != "indoor":
                continue
            path = data / item["path"]
            yield name, item["path"], path
    for clip in sorted({p.resolve() for p in clips}):
        # Include the path so two cameras can have identically named clips.
        key = hashlib.sha256(str(clip).encode()).hexdigest()[:12]
        frame_dir = work / "frames" / key
        frame_dir.mkdir(parents=True, exist_ok=True)
        if not (frame_dir / ".complete").exists():
            subprocess.run(
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-i",
                    str(clip),
                    "-vf",
                    "fps=2",
                    "-q:v",
                    "3",
                    str(frame_dir / "%06d.jpg"),
                ],
                check=True,
            )
            (frame_dir / ".complete").touch()
        for frame in sorted(frame_dir.glob("*.jpg")):
            yield "reaction", f"{clip.name}/{key}/{frame.name}", frame


def run(args):
    data, work = args.data.resolve(), args.work.resolve()
    crops = work / "crops"
    crops.mkdir(parents=True, exist_ok=True)
    spec = json.loads((data / "onnx/spec.json").read_text())
    ids, det = spec["identity"], spec["detector"]
    preprocess = ids["crop"]
    ledger = work / "samples.jsonl"
    done = set()
    # A killed writer can leave one partial final line. Earlier complete lines stay authoritative.
    if ledger.exists():
        with ledger.open("rb+") as log:
            while True:
                pos = log.tell()
                line = log.readline()
                if not line:
                    break
                if not line.endswith(b"\n"):
                    log.truncate(pos)
                    break
                done.add(json.loads(line)["key"])
    items = {
        key: (source, key, path)
        for source, key, path in inputs(data, work, args.clips)
        if key not in done
    }
    pending = sorted(items.values(), key=lambda item: item[0] != "reaction")
    print(f"{len(done)} cached, {len(pending)} frames to scan", flush=True)
    if not pending:
        return
    detector = YOLO(data / "weights" / Path(det["onnx"]).with_suffix(".pt"))
    identity, _ = load_identity(
        data / "weights" / Path(ids["onnx"]).with_suffix(".pt"), args.device
    )
    cv2.setNumThreads(1)
    torch.set_num_threads(2)
    counts = Counter()
    with ThreadPoolExecutor(6) as pool, ledger.open("a") as log:
        for start in range(0, len(pending), args.batch):
            chunk = pending[start : start + args.batch]
            rgb = list(pool.map(load_rgb, [p for _, _, p in chunk]))
            results = detector.predict(
                [a[:, :, ::-1] for a in rgb],
                imgsz=det["imgsz"],
                conf=det["postprocess"]["conf"],
                iou=det["postprocess"]["nms"]["iou"],
                device=args.device,
                half=args.device.startswith("cuda"),
                verbose=False,
            )
            batch_crops, owners = [], []
            records = [
                {"source": source, "key": key, "path": str(path), "candidates": []}
                for source, key, path in chunk
            ]
            for i, (pixels, result) in enumerate(zip(rgb, results)):
                h, w = pixels.shape[:2]
                for x1, y1, x2, y2, conf, species in result.boxes.data.tolist():
                    if int(species) != 1:
                        continue
                    box = crop_rect(
                        (x1, y1, x2, y2), w, h, preprocess["pad"], preprocess["square"]
                    )
                    x, y, r, b = box
                    portrait = Image.fromarray(pixels[y:b, x:r])
                    owners.append((i, box, conf))
                    batch_crops.append(portrait)
            scores = score_pils(identity, batch_crops, ids["S"], device=args.device)
            for (i, box, conf), crop, score in zip(owners, batch_crops, scores):
                if score < ids["emma_threshold"]:
                    continue
                record = records[i]
                token = hashlib.sha256(f"{record['key']}:{box}".encode()).hexdigest()[
                    :16
                ]
                crop.thumbnail((448, 448), Image.Resampling.LANCZOS)
                crop.save(crops / f"{token}.jpg", quality=92)
                record["candidates"].append(
                    {"id": token, "rect": box, "emma": float(score), "cat": conf}
                )
                counts[record["source"]] += 1
            for record in records:
                log.write(json.dumps(record) + "\n")
            log.flush()
            if start % (args.batch * 25) == 0:
                print(
                    f"{start + len(chunk)}/{len(pending)} | {dict(counts)}", flush=True
                )


def write_index(work):
    counts = Counter()
    temp = work / "candidates.csv.part"
    with temp.open("w", newline="") as out, (work / "samples.jsonl").open() as log:
        index = csv.writer(out)
        index.writerow(
            [
                "source",
                "crop",
                "source_frame",
                "left",
                "top",
                "right",
                "bottom",
                "emma_score",
                "cat_score",
            ]
        )
        for line in log:
            row = json.loads(line)
            for crop in row["candidates"]:
                path = f"crops/{crop['id']}.jpg"
                index.writerow(
                    [
                        row["source"],
                        path,
                        row["key"],
                        *crop["rect"],
                        crop["emma"],
                        crop["cat"],
                    ]
                )
                counts[row["source"]] += 1
    temp.replace(work / "candidates.csv")
    print(f"{sum(counts.values()):,} indexed candidates: {dict(counts)}")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--clips", type=Path, nargs="*", default=[])
    parser.add_argument("--device", default="cuda:0")
    parser.add_argument("--batch", type=int, default=12)
    args = parser.parse_args()
    if args.batch < 1:
        parser.error("--batch must be positive")
    args.work.mkdir(parents=True, exist_ok=True)
    with (args.work / ".scan.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run(args)
        write_index(args.work)
