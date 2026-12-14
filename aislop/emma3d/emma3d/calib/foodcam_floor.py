"""Floor position and camera distance of the cat for every food-camera frame.

  python -m emma3d.calib.foodcam_floor [--index data/sets/foodcam/index.jsonl]

Input: data/sets/foodcam/index.jsonl when it exists (rows with a frame path, a box "xyxy"/"box"/"boxes" and/or a
mask path, and a time "ts_ms" or meta.ts_ms); otherwise the emmanet curated_v2 protect manifest rows of the food
camera (its MAC comes from emmanet's gitignored data/site.json, emma_camera.mac). Output: data/calib/foodcam_floor.jsonl, one row per input row:
  contact_px      lowest point of the mask (median x of its bottom 4 px), else the bottom centre of the box
  floor_xy        that pixel's ray meets the floor here, tile units (world frame of tapo_c120.json)
  dist_3d         camera centre -> floor point, tiles;  dist_horiz: the same along the floor
  flags           clipped_bottom (box/mask touches the image bottom: the true contact is nearer than reported),
                  clipped_side (touches left/right edge: the bottom centre is biased), no_epoch (camera being
                  moved), no_box
The contact point is the cat's nearest floor contact as seen by the camera (front paws / chest when facing
the camera, the near flank otherwise), not her body centre.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from .camera import epoch_of, load

ROOT = Path(__file__).resolve().parents[2]
EMMANET = ROOT.parent / "emmanet/data"
INDEX = ROOT / "data/sets/foodcam/index.jsonl"
CURATED = EMMANET / "manifests/curated_v2/protect.jsonl"
OUT = ROOT / "data/calib/foodcam_floor.jsonl"
MAC = json.loads((EMMANET / "site.json").read_text())["emma_camera"]["mac"]  # camera identity stays out of git


def rows_in(path):
    if path.exists():
        for line in path.read_text().splitlines():
            if line.strip():
                yield json.loads(line), "index"
    else:
        for line in CURATED.read_text().splitlines():
            r = json.loads(line)
            if r.get("meta", {}).get("camera_mac") == MAC:
                yield r, "curated_v2"


def get_ts(r):
    for k in ("ts_ms", "t_ms", "time_ms"):
        if k in r:
            return int(r[k])
    if "ts_ms" in r.get("meta", {}):
        return int(r["meta"]["ts_ms"])
    if r.get("clip_path") and "time_in_clip_s" in r:  # data/sets/foodcam index: clip start + offset
        j = Path(r["clip_path"]).with_suffix(".json")
        if not j.exists():
            j = j.with_name(j.stem.split("_")[0] + ".json")
        if j.exists():
            return int(json.loads(j.read_text())["start"] + 1000 * float(r["time_in_clip_s"]))
    if r.get("local_time"):
        from datetime import datetime
        return int(datetime.fromisoformat(r["local_time"]).timestamp() * 1000)
    return None


def get_box(r):
    for k in ("box_xyxy", "xyxy", "box", "bbox"):
        if k in r and r[k] is not None:
            return [float(x) for x in r[k]]
    bs = [b for b in r.get("boxes", []) if b.get("label", "emma") in ("emma", "cat")]
    if bs:
        return [float(x) for x in max(bs, key=lambda b: b.get("conf", 0))["xyxy"]]
    return None


def get_mask(r, base):
    for k in ("mask", "mask_path"):
        if r.get(k):
            p = Path(r[k])
            p = p if p.is_absolute() else base / p
            if p.exists():
                m = cv2.imread(str(p), cv2.IMREAD_GRAYSCALE)
                if m is None:
                    return None
                m = m > 127
                if "crop_xyxy" in r and m.shape != tuple(r.get("frame_wh", (2560, 1440)))[::-1]:
                    W, H = r.get("frame_wh", (2560, 1440))  # crop-sized mask: paste into the frame
                    x0, y0 = int(r["crop_xyxy"][0]), int(r["crop_xyxy"][1])
                    full = np.zeros((H, W), bool)
                    full[y0:y0 + m.shape[0], x0:x0 + m.shape[1]] = m[:H - y0, :W - x0]
                    m = full
                return m
    return None


def review(k=6, seed=0):
    """data/calib/review/cat_floor_examples.jpg: frame + box + contact point + floor grid | upright pinhole crop."""
    from .camera import virtual_crop
    from .review import draw_grid
    rows = [json.loads(l) for l in OUT.read_text().splitlines()]
    rows = [r for r in rows if "floor_xy" in r and not r["flags"]]
    rng = np.random.default_rng(seed)
    pick = sorted(rng.choice(len(rows), k, replace=False), key=lambda i: rows[i]["dist_horiz"])
    tiles = []
    for i in pick:
        r = rows[i]
        cam = load(epoch=r["epoch"])
        img = cv2.imread(str(EMMANET / r["path"]))  # absolute paths pass through the join unchanged
        vc = virtual_crop(img, cam.lens, r["box"], out_size=(720, 720), up_cam=cam.up_cam)
        crop = vc["image"]; crop[~vc["valid"]] = (40, 0, 40)
        # contact point in the crop
        ray = cam.lens.unproject(np.array(r["contact_px"])) @ vc["R"].T
        cp = ray[:2] / ray[2] * vc["K"][0, 0] + vc["K"][:2, 2]
        cv2.circle(crop, (int(cp[0]), int(cp[1])), 8, (0, 0, 255), -1)
        draw_grid(img, cam)
        x0, y0, x1, y1 = map(int, r["box"])
        cv2.rectangle(img, (x0, y0), (x1, y1), (255, 128, 0), 4)
        cv2.circle(img, tuple(int(c) for c in r["contact_px"]), 14, (0, 0, 255), -1)
        cv2.putText(img, f"floor ({r['floor_xy'][0]:.2f}, {r['floor_xy'][1]:.2f}) tiles, {r['dist_horiz']:.2f} tiles away",
                    (30, 1400), 0, 2.0, (255, 255, 255), 5, cv2.LINE_AA)
        img = cv2.resize(img, (1280, 720), interpolation=cv2.INTER_AREA)
        cv2.putText(crop, f"f={vc['K'][0, 0]:.0f}px upright pinhole", (10, 700), 0, 0.9, (255, 255, 255), 2, cv2.LINE_AA)
        tiles.append(np.hstack([img, crop]))
    out = ROOT / "data/calib/review/cat_floor_examples.jpg"
    cv2.imwrite(str(out), np.vstack(tiles), [cv2.IMWRITE_JPEG_QUALITY, 85])
    print("wrote", out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", default=str(INDEX))
    ap.add_argument("--review", action="store_true", help="also write review/cat_floor_examples.jpg")
    args = ap.parse_args()
    idx = Path(args.index)
    cams = {e: load(epoch=e) for e in ("A", "B")}
    n = dict(rows=0, ok=0, no_box=0, no_epoch=0, clipped_bottom=0, clipped_side=0, off_floor=0)
    with OUT.open("w") as f:
        for r, src in rows_in(idx):
            n["rows"] += 1
            ts = get_ts(r)
            ep = epoch_of(ts) if ts is not None else None
            out = dict(id=r.get("id"), path=r.get("path") or r.get("source_frame") or r.get("frame"), ts_ms=ts, epoch=ep,
                       source=src, flags=[])
            W, H = r.get("frame_wh", (r.get("width", 2560), r.get("height", 1440)))
            box = get_box(r)
            mask = get_mask(r, idx.parent)
            if ep is None:
                out["flags"].append("no_epoch"); n["no_epoch"] += 1
            if box is None and mask is None:
                out["flags"].append("no_box"); n["no_box"] += 1
            if ep is None or (box is None and mask is None):
                f.write(json.dumps(out) + "\n")
                continue
            if mask is not None and mask.any():
                ys, xs = np.nonzero(mask)
                yb = ys.max()
                sel = ys >= yb - 3
                contact = (float(np.median(xs[sel])), float(yb))
                box = [float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())]
                out["contact_from"] = "mask"
            else:
                contact = ((box[0] + box[2]) / 2, box[3])
                out["contact_from"] = "box"
            out["box"] = [round(v, 1) for v in box]
            if box[3] >= H - 3:
                out["flags"].append("clipped_bottom"); n["clipped_bottom"] += 1
            if box[0] <= 2 or box[2] >= W - 3:
                out["flags"].append("clipped_side"); n["clipped_side"] += 1
            cam = cams[ep]
            P = cam.floor_point(np.array(contact))
            out["contact_px"] = [round(c, 1) for c in contact]
            if not np.all(np.isfinite(P)):
                out["flags"].append("ray_misses_floor"); n["off_floor"] += 1
            else:
                d3, dh = cam.floor_distance(np.array(contact))
                out.update(floor_xy=[round(float(P[0]), 4), round(float(P[1]), 4)], dist_3d=round(float(d3), 4),
                           dist_horiz=round(float(dh), 4))
                # floor extent of the box bottom edge (left / right corners)
                Pl, Pr = cam.floor_point(np.array([[box[0], box[3]], [box[2], box[3]]]))
                if np.all(np.isfinite(Pl)) and np.all(np.isfinite(Pr)):
                    out["bottom_edge_floor_width"] = round(float(np.linalg.norm(Pl[:2] - Pr[:2])), 4)
                n["ok"] += 1
            f.write(json.dumps(out) + "\n")
    print(json.dumps(n), "->", OUT)
    if args.review:
        review()


if __name__ == "__main__":
    main()
