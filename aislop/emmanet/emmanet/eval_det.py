"""Stage-1 detector evaluation on the held-out split (fine-tuned 2-class or stock COCO YOLO).

    python -m emmanet.eval_det --weights data/weights/det_v1.pt --name v1
    python -m emmanet.eval_det --weights data/weights/yolo11m.pt --name coco_yolo11m      # stock baseline
    python -m emmanet.eval_det --weights data/weights/det_v1.pt --name v1 --split val --sweep  # pick conf

Images = runs/det/<lists>/<split>.txt (the split lists train_det wrote from the current manifests),
GT = the det label files, metadata (stratum, source, label) from manifests/*.jsonl.
Predictions are cached (runs/det_eval/<name>/preds_<split>_<imgsz>.jsonl); --redo re-predicts.
A stock COCO model is mapped like infer.py: cat(15) -> cat, other COCO animals -> animal; teddy bear
(77) is kept apart (not an animal) so the cat <-> dog/teddy confusion of the teacher can be shown.

Report (report_<split>_<imgsz>.json/.md): mAP50 / mAP50-95 per class; P/R per class at the operating
conf; Emma box recall per bucket (cat class, any class, IoU 0.5 and 0.3) and per box size; confusion
of GT cat/animal boxes; background-image false positives. GT on NVR/emma frames is the curated
teacher boxes (yolo11x @1024), so recall there is relative to what that teacher found.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from . import labels as L

IOUV = np.linspace(0.5, 0.95, 10)
EMMA_BUCKETS = {"emma_pet/adult": "photo_adult", "emma_pet/kitten": "photo_kitten", "protect/tapo": "tapo",
                "protect/indoor_day": "indoor_day", "protect/indoor_ir": "indoor_ir"}
SIZE_BINS = [(0, 24), (24, 32), (32, 48), (48, 96), (96, 1e9)]   # GT short side in model-input pixels


def box_iou(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)))
    lt = np.maximum(a[:, None, :2], b[None, :, :2])
    rb = np.minimum(a[:, None, 2:], b[None, :, 2:])
    inter = np.clip(rb - lt, 0, None).prod(2)
    ar = lambda x: (x[:, 2] - x[:, 0]) * (x[:, 3] - x[:, 1])
    return inter / (ar(a)[:, None] + ar(b)[None, :] - inter + 1e-9)


def match_tp(gt_cls, gt_xy, p_cls, p_xy) -> np.ndarray:
    """ultralytics-style matching: [npred, 10] correct flags per IoU threshold, class must agree."""
    correct = np.zeros((len(p_cls), len(IOUV)), bool)
    if len(gt_cls) == 0 or len(p_cls) == 0:
        return correct
    iou = box_iou(gt_xy, p_xy) * (gt_cls[:, None] == p_cls[None, :])
    for j, t in enumerate(IOUV):
        m = np.argwhere(iou >= t)
        if len(m):
            m = np.concatenate([m, iou[m[:, 0], m[:, 1]][:, None]], 1)
            m = m[m[:, 2].argsort()[::-1]]
            m = m[np.unique(m[:, 1], return_index=True)[1]]
            m = m[np.unique(m[:, 0], return_index=True)[1]]
            correct[m[:, 1].astype(int), j] = True
    return correct


def compute_ap(recall, precision) -> float:
    mrec = np.concatenate(([0.0], recall, [1.0]))
    mpre = np.concatenate(([1.0], precision, [0.0]))
    mpre = np.flip(np.maximum.accumulate(np.flip(mpre)))
    x = np.linspace(0, 1, 101)
    return float(np.trapezoid(np.interp(x, mrec, mpre), x))


def ap_table(tp, conf, pcls, n_gt: dict) -> dict:
    out = {}
    for c, name in enumerate(L.DET_NAMES):
        sel = pcls == c
        order = np.argsort(-conf[sel])
        t = tp[sel][order]
        ng = n_gt.get(c, 0)
        if ng == 0:
            continue
        ctp, cfp = t.cumsum(0), (~t).cumsum(0)
        rec = ctp / ng
        prec = ctp / np.maximum(ctp + cfp, 1)
        aps = [compute_ap(rec[:, j], prec[:, j]) if len(t) else 0.0 for j in range(len(IOUV))]
        out[name] = {"mAP50": aps[0], "mAP50-95": float(np.mean(aps)), "n_gt": ng}
    out["all"] = {k: float(np.mean([v[k] for v in out.values()])) for k in ("mAP50", "mAP50-95")}
    return out


def load_meta(ds: Path) -> dict:
    from .build_dataset import uid
    meta = {}
    for sp in ("train", "val", "test", "test_v2_extra"):
        mf = ds / "manifests" / f"{sp}.jsonl"
        if not mf.exists():
            continue
        for r in L.iter_manifest(mf):
            meta[uid(r)] = {"path": r.path, "source": r.source, "label": r.label,
                            "stratum": (r.meta or {}).get("stratum"), "camera": (r.meta or {}).get("camera"),
                            "ir": (r.meta or {}).get("ir"), "group": r.group, "hardneg": (r.meta or {}).get("hardneg")}
    return meta


def read_gt(img: str):
    lab = Path(img.replace("/images/", "/labels/")).with_suffix(".txt")
    rows = [l.split() for l in lab.read_text().splitlines() if l.strip()] if lab.exists() else []
    return np.array([int(r[0]) for r in rows], int), np.array([[float(v) for v in r[1:5]] for r in rows]).reshape(-1, 4)


def predict(weights: str, images: list[str], imgsz: int, out: Path, device: str, batch: int, nms_head: bool = False):
    from ultralytics import YOLO
    m = YOLO(weights)
    names = {int(k): v for k, v in m.names.items()}
    stock = not (len(names) == 2 and set(names.values()) == set(L.DET_NAMES))
    classes = sorted(L.COCO_ANIMALS) + [77] if stock else None
    kw = {"end2end": False} if nms_head else {}   # YOLO26/v10: one2many head + NMS instead of the NMS-free one2one head
    with open(out, "w") as f:
        for i in range(0, len(images), batch):
            chunk = images[i:i + batch]
            for img, r in zip(chunk, m.predict(chunk, imgsz=imgsz, conf=0.001, iou=0.7, max_det=300, half=True,
                                               device=device, verbose=False, classes=classes, **kw)):
                h, w = r.orig_shape
                dets = []
                for xy, c, s in zip(r.boxes.xyxy.tolist(), r.boxes.cls.int().tolist(), r.boxes.conf.tolist()):
                    if stock:
                        name = "teddy" if c == 77 else ("cat" if c == L.COCO_CAT_ID else "animal")
                        orig = names[c]
                    else:
                        name, orig = names[c], names[c]
                    dets.append([round(v, 1) for v in xy] + [name, round(s, 4), orig])
                f.write(json.dumps({"img": img, "w": w, "h": h, "dets": dets}) + "\n")
            if (i // batch) % 100 == 0:
                print(f"[eval_det] predicted {min(i + batch, len(images))}/{len(images)}", file=sys.stderr)


def load_preds(path: Path) -> list[dict]:
    return [json.loads(l) for l in path.read_text().splitlines() if l.strip()]


def prep(preds: list[dict], meta: dict):
    """-> per-image dicts with GT (pixels) and predictions as arrays."""
    items = []
    for p in preds:
        gc, gb = read_gt(p["img"])
        w, h = p["w"], p["h"]
        gxy = np.stack([(gb[:, 0] - gb[:, 2] / 2) * w, (gb[:, 1] - gb[:, 3] / 2) * h,
                        (gb[:, 0] + gb[:, 2] / 2) * w, (gb[:, 1] + gb[:, 3] / 2) * h], 1) if len(gb) else np.zeros((0, 4))
        d = p["dets"]
        items.append({"img": p["img"], "w": w, "h": h, "meta": meta.get(Path(p["img"]).stem, {}),
                      "gt_cls": gc, "gt_xy": gxy,
                      "p_xy": np.array([x[:4] for x in d]).reshape(-1, 4), "p_name": np.array([x[4] for x in d]),
                      "p_conf": np.array([x[5] for x in d], float), "p_orig": [x[6] for x in d]})
    return items


def subset_key(it) -> str:
    src = it["meta"].get("source", "?")
    if src == "public/coco":
        return "coco_train2017" if "/train2017/" in it["img"] or "train2017" in it["meta"].get("path", "") else "coco_val2017"
    if src.startswith("protect"):
        return "home_nvr"
    if src == "emma_pet":
        return "home_photos"
    return src.replace("public/", "")


def best_match(gxy, it, conf, iou_thr, cls_name=None):
    """for each GT box: index of the best-IoU prediction >= conf (and of class cls_name if given), or -1."""
    sel = it["p_conf"] >= conf
    if cls_name is not None:
        sel &= it["p_name"] == cls_name
    idx = np.where(sel)[0]
    if len(gxy) == 0:
        return np.zeros(0, int), np.zeros(0)
    if len(idx) == 0:
        return -np.ones(len(gxy), int), np.zeros(len(gxy))
    iou = box_iou(gxy, it["p_xy"][idx])
    j = iou.argmax(1)
    v = iou[np.arange(len(gxy)), j]
    return np.where(v >= iou_thr, idx[j], -1), v


def evaluate(items: list[dict], conf: float, imgsz: int) -> dict:
    rep = {"n_images": len(items), "conf": conf, "imgsz": imgsz}
    # ---- mAP (teddy excluded: not an animal)
    tps, confs, pcls, n_gt = [], [], [], Counter()
    for it in items:
        keep = it["p_name"] != "teddy"
        pc = np.array([L.DET_ID[n] for n in it["p_name"][keep]], int)
        tps.append(match_tp(it["gt_cls"], it["gt_xy"], pc, it["p_xy"][keep]))
        confs.append(it["p_conf"][keep])
        pcls.append(pc)
        n_gt.update(it["gt_cls"].tolist())
    tp, cf, pc = np.concatenate(tps), np.concatenate(confs), np.concatenate(pcls)
    rep["map"] = ap_table(tp, cf, pc, n_gt)
    # per source (the stock COCO model was trained on COCO train2017, so its COCO numbers there are optimistic)
    keys = [subset_key(it) for it in items]
    rep["map_by_source"] = {}
    for k in sorted(set(keys)):
        idx = [i for i, kk in enumerate(keys) if kk == k]
        ng = Counter()
        for i in idx:
            ng.update(items[i]["gt_cls"].tolist())
        rep["map_by_source"][k] = ap_table(np.concatenate([tps[i] for i in idx]), np.concatenate([confs[i] for i in idx]),
                                           np.concatenate([pcls[i] for i in idx]), ng)
        rep["map_by_source"][k]["images"] = len(idx)
    # ---- P/R per class at conf, IoU 0.5
    pr = {}
    for c, name in enumerate(L.DET_NAMES):
        sel = (pc == c) & (cf >= conf)
        npred, ntp = int(sel.sum()), int(tp[sel, 0].sum())
        pr[name] = {"P": ntp / max(npred, 1), "R": ntp / max(n_gt[c], 1), "n_pred": npred, "n_gt": n_gt[c]}
    rep["pr_at_conf"] = pr
    # ---- confusion of GT boxes (best IoU>=0.5 prediction of any class above conf)
    conf_m = {"cat": Counter(), "animal": Counter()}
    for it in items:
        bm, _ = best_match(it["gt_xy"], it, conf, 0.5)
        for gc, j in zip(it["gt_cls"], bm):
            conf_m[L.DET_NAMES[gc]][str(it["p_name"][j]) if j >= 0 else "missed"] += 1
    rep["confusion_gt_to_pred"] = {k: dict(v) for k, v in conf_m.items()}
    # ---- Emma buckets
    eb = {}
    for key, bucket in EMMA_BUCKETS.items():
        its = [it for it in items if it["meta"].get("stratum") == key and it["meta"].get("label") == "emma"]
        if not its:
            continue
        n = 0
        hit = Counter()
        pred_cls = Counter()
        img_hit = 0
        sizes = defaultdict(lambda: [0, 0])
        for it in its:
            cat = it["gt_cls"] == 1
            g = it["gt_xy"][cat]
            n += len(g)
            m5c, _ = best_match(g, it, conf, 0.5, "cat")
            m3c, _ = best_match(g, it, conf, 0.3, "cat")
            m5a, _ = best_match(g, it, conf, 0.5)
            hit["cat@0.5"] += int((m5c >= 0).sum())
            hit["cat@0.3"] += int((m3c >= 0).sum())
            hit["any@0.5"] += int((m5a >= 0).sum())
            for j in m5a:
                pred_cls[(it["p_orig"][j] if j >= 0 else "missed")] += 1
            img_hit += int(len(g) > 0 and (m3c >= 0).all())
            s = imgsz / max(it["w"], it["h"])
            for gx, ok in zip(g, m5c >= 0):
                short = min(gx[2] - gx[0], gx[3] - gx[1]) * s
                for lo, hi in SIZE_BINS:
                    if lo <= short < hi:
                        sizes[f"{lo}-{int(hi) if hi < 1e9 else 'inf'}"][0] += 1
                        sizes[f"{lo}-{int(hi) if hi < 1e9 else 'inf'}"][1] += int(ok)
        eb[bucket] = {"images": len(its), "gt_cat_boxes": n,
                      "recall_cat_iou50": hit["cat@0.5"] / max(n, 1), "recall_cat_iou30": hit["cat@0.3"] / max(n, 1),
                      "recall_anyclass_iou50": hit["any@0.5"] / max(n, 1),
                      "images_all_emma_found_cat_iou30": img_hit / len(its),
                      "pred_class_of_emma_box": dict(pred_cls),
                      "recall_cat_iou50_by_size": {k: {"n": v[0], "recall": v[1] / max(v[0], 1)} for k, v in sorted(sizes.items(), key=lambda kv: float(kv[0].split('-')[0]))}}
    rep["emma_buckets"] = eb
    # ---- backgrounds and negatives
    bg = [it for it in items if len(it["gt_cls"]) == 0]
    fp_img = sum(int(((it["p_conf"] >= conf) & (it["p_name"] != "teddy")).any()) for it in bg)
    fp_cat = sum(int(((it["p_conf"] >= conf) & (it["p_name"] == "cat")).any()) for it in bg)
    fp_n = sum(int(((it["p_conf"] >= conf) & (it["p_name"] != "teddy")).sum()) for it in bg)
    rep["background"] = {"images": len(bg), "frac_images_with_any_det": fp_img / max(len(bg), 1),
                         "frac_images_with_cat_det": fp_cat / max(len(bg), 1), "fp_per_image": fp_n / max(len(bg), 1)}
    # per kind: v1's 300 random COCO no-animal images ("coco_random"), v2's hard negatives (meta.hardneg), NVR frames
    kinds = defaultdict(list)
    for it in bg:
        m = it["meta"]
        kinds[m.get("hardneg") or ("coco_random" if m.get("source") == "public/coco" else (m.get("stratum") or "?"))].append(it)
    rep["background_by_kind"] = {}
    for k, its in sorted(kinds.items()):
        hits = [it for it in its if ((it["p_conf"] >= conf) & (it["p_name"] != "teddy")).any()]
        rep["background_by_kind"][k] = {
            "images": len(its), "frac_any": len(hits) / len(its),
            "frac_cat": sum(int(((it["p_conf"] >= conf) & (it["p_name"] == "cat")).any()) for it in its) / len(its),
            "firing": sorted(([Path(it["img"]).name, str(it["p_name"][(it["p_conf"] * (it["p_name"] != "teddy")).argmax()]),
                               float((it["p_conf"] * (it["p_name"] != "teddy")).max())] for it in hits), key=lambda x: -x[2])}
    # unmatched cat predictions on images without any GT cat (cat hallucinated on dogs etc.)
    nocat = [it for it in items if len(it["gt_cls"]) and not (it["gt_cls"] == 1).any()]
    rep["animal_only_images"] = {"images": len(nocat), "frac_with_cat_det": sum(
        int(((it["p_conf"] >= conf) & (it["p_name"] == "cat")).any()) for it in nocat) / max(len(nocat), 1)}
    return rep


def sweep(items, imgsz, grid=(0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6)) -> list[dict]:
    rows = []
    for c in grid:
        r = evaluate(items, c, imgsz)
        p, rc = r["pr_at_conf"]["cat"]["P"], r["pr_at_conf"]["cat"]["R"]
        row = {"conf": c, "cat_P": p, "cat_R": rc, "cat_F1": 2 * p * rc / max(p + rc, 1e-9),
               "animal_P": r["pr_at_conf"]["animal"]["P"], "animal_R": r["pr_at_conf"]["animal"]["R"],
               "bg_any": r["background"]["frac_images_with_any_det"],
               "animal_img_cat": r["animal_only_images"]["frac_with_cat_det"]}
        tot = sum(b["gt_cat_boxes"] for b in r["emma_buckets"].values())
        row["emma_recall_cat_iou50"] = sum(b["recall_cat_iou50"] * b["gt_cat_boxes"] for b in r["emma_buckets"].values()) / max(tot, 1)
        for k, b in r["emma_buckets"].items():
            row[f"emma_{k}"] = b["recall_cat_iou50"]
        rows.append(row)
    return rows


def review_sheets(items, rep, conf, out: Path, tag: str, per_sheet: int = 48):
    """bg_fp_<tag>_<kind>.jpg: every background image with a non-teddy detection >= conf, boxes drawn."""
    import cv2
    out.mkdir(parents=True, exist_ok=True)
    by_name = {Path(it["img"]).name: it for it in items}
    for kind, v in rep.get("background_by_kind", {}).items():
        tiles = []
        for name, _, _ in v["firing"][:per_sheet]:
            it = by_name[name]
            im = cv2.imread(it["img"])
            lw = max(2, max(im.shape[:2]) // 300)
            for xy, n, s in zip(it["p_xy"], it["p_name"], it["p_conf"]):
                if s < conf or n == "teddy":
                    continue
                col = (0, 150, 255) if n == "cat" else (0, 200, 0)
                cv2.rectangle(im, (int(xy[0]), int(xy[1])), (int(xy[2]), int(xy[3])), col, lw)
                cv2.putText(im, f"{n} {s:.2f}", (int(xy[0]), max(20, int(xy[1]) - 5)), cv2.FONT_HERSHEY_SIMPLEX,
                            max(0.6, lw / 3), col, lw)
            tiles.append(im)
        if not tiles:
            continue
        cols, sz = 6, 320
        S = np.zeros((((len(tiles) + cols - 1) // cols) * sz, cols * sz, 3), np.uint8)
        for i, t in enumerate(tiles):
            h, w = t.shape[:2]
            s = sz / max(h, w)
            t = cv2.resize(t, (int(w * s), int(h * s)))
            r, c = divmod(i, cols)
            S[r * sz:r * sz + t.shape[0], c * sz:c * sz + t.shape[1]] = t
        cv2.imwrite(str(out / f"bg_fp_{tag}_{kind}.jpg"), S, [cv2.IMWRITE_JPEG_QUALITY, 85])


def to_md(rep: dict, name: str) -> str:
    f = lambda v: f"{v:.3f}" if isinstance(v, float) else str(v)
    o = [f"# detector eval: {name} ({rep['split']}, imgsz {rep['imgsz']}, conf {rep['conf']})", "",
         f"weights: {rep['weights']}  images: {rep['n_images']}", "", "| class | mAP50 | mAP50-95 | P@conf | R@conf | GT |", "|---|---|---|---|---|---|"]
    for k in L.DET_NAMES:
        m, p = rep["map"].get(k, {}), rep["pr_at_conf"][k]
        o.append(f"| {k} | {f(m.get('mAP50', 0.0))} | {f(m.get('mAP50-95', 0.0))} | {f(p['P'])} | {f(p['R'])} | {p['n_gt']} |")
    o.append(f"| all | {f(rep['map']['all']['mAP50'])} | {f(rep['map']['all']['mAP50-95'])} | | | |")
    o += ["", "mAP by source (cat mAP50 / mAP50-95; animal mAP50 / mAP50-95):", ""]
    for k, v in rep.get("map_by_source", {}).items():
        c, an = v.get("cat"), v.get("animal")
        o.append(f"- {k} ({v['images']} img): cat " + (f"{c['mAP50']:.3f} / {c['mAP50-95']:.3f} (n={c['n_gt']})" if c else "-")
                 + "; animal " + (f"{an['mAP50']:.3f} / {an['mAP50-95']:.3f} (n={an['n_gt']})" if an else "-"))
    o += ["", "## Emma images (GT cat boxes)", "",
          "| bucket | images | boxes | R cat IoU.5 | R cat IoU.3 | R any-class IoU.5 | images fully found | predicted as |",
          "|---|---|---|---|---|---|---|---|"]
    for k, b in rep["emma_buckets"].items():
        o.append(f"| {k} | {b['images']} | {b['gt_cat_boxes']} | {f(b['recall_cat_iou50'])} | {f(b['recall_cat_iou30'])} | "
                 f"{f(b['recall_anyclass_iou50'])} | {f(b['images_all_emma_found_cat_iou30'])} | {b['pred_class_of_emma_box']} |")
    o += ["", "Recall (cat, IoU .5) by GT short side in model-input pixels:", ""]
    for k, b in rep["emma_buckets"].items():
        o.append(f"- {k}: " + ", ".join(f"{s}: {v['recall']:.3f} (n={v['n']})" for s, v in b["recall_cat_iou50_by_size"].items()))
    o += ["", "## Confusion (GT box -> best IoU>=.5 prediction above conf)", ""]
    for k, v in rep["confusion_gt_to_pred"].items():
        o.append(f"- GT {k}: {v}")
    b = rep["background"]
    o += ["", f"## Background images ({b['images']})", "",
          f"- images with any detection: {f(b['frac_images_with_any_det'])}; with a cat detection: {f(b['frac_images_with_cat_det'])}; FP boxes/image: {f(b['fp_per_image'])}",
          f"- animal-only images ({rep['animal_only_images']['images']}) with a cat detection: {f(rep['animal_only_images']['frac_with_cat_det'])}"]
    if rep.get("background_by_kind"):
        o += ["", "| background kind | images | any det | cat det | top firing (class conf) |", "|---|---|---|---|---|"]
        for k, v in rep["background_by_kind"].items():
            top = ", ".join(f"{n} {s:.2f}" for _, n, s in v["firing"][:5])
            o.append(f"| {k} | {v['images']} | {f(v['frac_any'])} | {f(v['frac_cat'])} | {top} |")
    if rep.get("sweep"):
        ks = list(rep["sweep"][0].keys())
        o += ["", "## Confidence sweep", "", "| " + " | ".join(ks) + " |", "|" + "---|" * len(ks)]
        for r in rep["sweep"]:
            o.append("| " + " | ".join(f(r[k]) for k in ks) + " |")
    return "\n".join(o) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--weights", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--dataset", default=str(L.DATA_ROOT / "datasets" / "v1"))
    ap.add_argument("--lists", default=str(L.PROJECT_DIR / "runs" / "det" / "v1_data"), help="dir with <split>.txt")
    ap.add_argument("--split", default="test")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--conf", type=float, default=None, help="operating conf (default: <weights>.json, else 0.25)")
    ap.add_argument("--sweep", action="store_true")
    ap.add_argument("--redo", action="store_true")
    ap.add_argument("--save-op", action="store_true",
                    help="write <weights>.json = {conf, imgsz, ...} (the operating point infer.py reads); pick it on val")
    ap.add_argument("--device", default="0")
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--nms-head", action="store_true",
                    help="end2end models (YOLO26): predict with the one2many head + NMS (end2end=False) instead of the "
                         "NMS-free one2one head; its ONNX output layout equals YOLO11's")
    ap.add_argument("--review", action="store_true",
                    help="contact sheets of the background images that fire at the operating conf (review/)")
    a = ap.parse_args(argv)
    out = L.PROJECT_DIR / "runs" / "det_eval" / a.name
    out.mkdir(parents=True, exist_ok=True)
    images = [l for l in (Path(a.lists) / f"{a.split}.txt").read_text().split() if l]
    pf = out / f"preds_{a.split}_{a.imgsz}.jsonl"
    if a.redo or not pf.exists():
        predict(a.weights, images, a.imgsz, pf, a.device, a.batch, a.nms_head)
    conf = a.conf
    side = Path(a.weights).with_suffix(".json")
    if conf is None and side.exists():
        conf = float(json.loads(side.read_text())["conf"])
    conf = 0.25 if conf is None else conf
    items = prep(load_preds(pf), load_meta(Path(a.dataset)))
    rep = evaluate(items, conf, a.imgsz)
    rep.update(split=a.split, weights=a.weights)
    if a.sweep:
        rep["sweep"] = sweep(items, a.imgsz)
    stem = f"report_{a.split}_{a.imgsz}" + (f"_c{conf:g}" if a.conf is not None else "")
    (out / f"{stem}.json").write_text(json.dumps(rep, indent=1))
    (out / f"{stem}.md").write_text(to_md(rep, a.name))
    print(to_md(rep, a.name))
    if a.review:
        review_sheets(items, rep, conf, out / "review", f"{a.split}_{a.imgsz}_c{conf:g}")
    if a.save_op:
        eb = rep["emma_buckets"]
        op = {"conf": conf, "imgsz": a.imgsz, "chosen_on": a.split, "report": str(out / f"{stem}.json"),
              "cat_P": rep["pr_at_conf"]["cat"]["P"], "cat_R": rep["pr_at_conf"]["cat"]["R"],
              "emma_recall_cat_iou50": {k: round(b["recall_cat_iou50"], 4) for k, b in eb.items()}}
        side.write_text(json.dumps(op, indent=1) + "\n")
        print(f"[eval_det] operating point -> {side}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
