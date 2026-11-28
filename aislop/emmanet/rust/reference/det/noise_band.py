"""(3) The seed noise band: det_v2 vs det_v2_s1 on every headline number (eval_det at the operating conf).

    python rust/reference/det/noise_band.py      -> data/tmp/det-goldens/noise_band.json (+ a table on stdout)

Reads the cached eval_det predictions (runs/det_eval/<name>/preds_<split>_640.jsonl, written by
`python -m emmanet.eval_det --dataset data/datasets/v2 --lists runs/det/v2_data --imgsz 640 --batch 16
--weights data/weights/<name>.pt --name <name> --split <split> --conf 0.25 --sweep`) and scores them with
eval_det.evaluate at conf 0.35 in memory (writes no report into runs/det_eval)."""
import json
import sys
from pathlib import Path

from common import OUT, ROOT, save_json

NAMES = ("det_v2", "det_v2_s1")
SPLITS = ("test", "test_v2_extra", "val")
CONF = 0.35


def headline(rep):
    eb = rep["emma_buckets"]
    found = sum(round(b["recall_cat_iou50"] * b["gt_cat_boxes"]) for b in eb.values())
    total = sum(b["gt_cat_boxes"] for b in eb.values())
    bk = rep.get("background_by_kind", {})
    cr = bk.get("coco_random", {})
    h = {"cat_mAP50": rep["map"]["cat"]["mAP50"], "cat_mAP50-95": rep["map"]["cat"]["mAP50-95"],
         "animal_mAP50": rep["map"]["animal"]["mAP50"], "animal_mAP50-95": rep["map"]["animal"]["mAP50-95"],
         "all_mAP50": rep["map"]["all"]["mAP50"], "all_mAP50-95": rep["map"]["all"]["mAP50-95"],
         "cat_P": rep["pr_at_conf"]["cat"]["P"], "cat_R": rep["pr_at_conf"]["cat"]["R"],
         "animal_P": rep["pr_at_conf"]["animal"]["P"], "animal_R": rep["pr_at_conf"]["animal"]["R"],
         "emma_found": f"{found}/{total}",
         "bg_coco_random_any": f"{round(cr.get('frac_any', 0) * cr.get('images', 0))}/{cr.get('images', 0)}",
         "bg_all_any_frac": rep["background"]["frac_images_with_any_det"],
         "bg_all_cat_frac": rep["background"]["frac_images_with_cat_det"],
         "animal_only_imgs_with_cat": rep["animal_only_images"]["frac_with_cat_det"],
         "gt_cat_missed": rep["confusion_gt_to_pred"]["cat"].get("missed", 0),
         "gt_cat_as_animal": rep["confusion_gt_to_pred"]["cat"].get("animal", 0),
         "gt_animal_as_cat": rep["confusion_gt_to_pred"]["animal"].get("cat", 0)}
    for k, b in eb.items():
        h[f"emma_{k}"] = f"{round(b['recall_cat_iou50'] * b['gt_cat_boxes'])}/{b['gt_cat_boxes']}"
    for k, v in rep.get("map_by_source", {}).items():
        if "cat" in v:
            h[f"cat_mAP50-95[{k}]"] = v["cat"]["mAP50-95"]
    return h


def main():
    sys.path.insert(0, str(ROOT))
    from emmanet import eval_det as ED
    meta = ED.load_meta(ROOT / "data" / "datasets" / "v2")
    res = {}
    for sp in SPLITS:
        for n in NAMES:
            pf = ROOT / "runs" / "det_eval" / n / f"preds_{sp}_640.jsonl"
            items = ED.prep(ED.load_preds(pf), meta)
            res.setdefault(sp, {})[n] = headline(ED.evaluate(items, CONF, 640))
    tm = {n: json.loads((ROOT / "runs" / "det" / n.replace("det_", "") / "test_metrics.json").read_text()) for n in NAMES}
    import csv
    trv = {}
    for n in NAMES:
        rows = list(csv.DictReader(open(ROOT / "runs" / "det" / n.replace("det_", "") / "results.csv")))
        trv[n] = {k.strip(): float(v) for k, v in rows[-1].items() if "metrics" in k or "val/" in k}
    save_json(OUT / "noise_band.json", {"conf": CONF, "eval_det": res, "ultralytics_test_val": tm,
                                       "trainer_val_last_epoch": trv})
    for sp in SPLITS:
        print(f"\n## {sp} (eval_det, conf {CONF})\n\n| metric | det_v2 | det_v2_s1 | diff |\n|---|---|---|---|")
        a, b = res[sp]["det_v2"], res[sp]["det_v2_s1"]
        for k in a:
            d = f"{b[k] - a[k]:+.4f}" if isinstance(a[k], float) else ""
            fa = f"{a[k]:.4f}" if isinstance(a[k], float) else a[k]
            fb = f"{b[k]:.4f}" if isinstance(b[k], float) else b.get(k)
            print(f"| {k} | {fa} | {fb} | {d} |")
    print("\ntrainer val (last epoch):", json.dumps(trv))
    print("ultralytics test val:", json.dumps({n: [v["test_mAP50"], v["test_mAP50-95"]] for n, v in tm.items()}))


if __name__ == "__main__":
    main()
