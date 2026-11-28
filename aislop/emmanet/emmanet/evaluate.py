"""Per-tier evaluation on the held-out TEST split.

    python -m emmanet.evaluate --dataset data/datasets/v1 --det data/weights/det_v2.pt --id data/weights/id_v2b.pt

Reports (runs/eval/<name>/report.json + report.md + id_curves.png):
  1. detection: ultralytics val on det/ test split -> P, R, mAP50, mAP50-95 per class
  2. end-to-end: the full pipeline (infer.Pipeline) on test images vs the tier boxes
     in manifests/test.jsonl: hierarchical per-tier precision/recall (a box counts
     for "cat" if it is cat or emma), and the gt-tier x predicted-tier confusion
     (incl. missed / false-positive). Images flagged multi_cat are skipped there
     (one of their "cat" boxes is Emma but we do not know which).
  3. identity on ground-truth test crops (id/crops.jsonl): the emma-score
     distribution for the buckets emma / look-alike / other cat (min, p5,
     median, p95, max, histogram), emma recall at the chosen threshold,
     median ordering emma > look-alike > other, AUROC emma-vs-lookalike and
     emma-vs-other, and pass/fail checks for the owner's spec.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from . import labels as L
from . import local_site as site

HIST_BINS = np.linspace(0.0, 1.0, 11)


# ---------------------------------------------------------------- identity metrics (also used by train_id)
def bucket_stats(x) -> dict | None:
    x = np.asarray(x, dtype=np.float64)
    if x.size == 0:
        return None
    h, _ = np.histogram(np.clip(x, 0, 1), bins=HIST_BINS)
    return {"n": int(x.size), "min": float(x.min()), "p5": float(np.percentile(x, 5)),
            "median": float(np.median(x)), "mean": float(x.mean()), "p95": float(np.percentile(x, 95)),
            "max": float(x.max()), "hist_0.1": [int(v) for v in h]}


def auroc(pos, neg) -> float | None:
    pos, neg = np.asarray(pos, np.float64), np.asarray(neg, np.float64)
    if pos.size == 0 or neg.size == 0:
        return None
    # Mann-Whitney U with ties counted as 1/2
    allv = np.concatenate([pos, neg])
    order = allv.argsort(kind="mergesort")
    ranks = np.empty(len(allv))
    sv = allv[order]
    i = 0
    while i < len(sv):
        j = i
        while j + 1 < len(sv) and sv[j + 1] == sv[i]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2 + 1
        i = j + 1
    u = ranks[:pos.size].sum() - pos.size * (pos.size + 1) / 2
    return float(u / (pos.size * neg.size))


def average_precision(pos, neg) -> float | None:
    pos, neg = np.asarray(pos), np.asarray(neg)
    if pos.size == 0:
        return None
    try:
        from sklearn.metrics import average_precision_score
        return float(average_precision_score(np.r_[np.ones(pos.size), np.zeros(neg.size)], np.r_[pos, neg]))
    except ImportError:
        pass
    s = np.concatenate([pos, neg])
    y = np.concatenate([np.ones(pos.size), np.zeros(neg.size)])
    o = np.argsort(-s, kind="mergesort")
    y = y[o]
    tp = np.cumsum(y)
    prec = tp / np.arange(1, len(y) + 1)
    return float((prec * y).sum() / pos.size)


def identity_report(scores, is_emma, is_lookalike, threshold: float, sources=None,
                    min_recall: float = 0.95, emma_high: float = 0.8, other_low: float = 0.3,
                    lookalike_gap: float = 0.1) -> dict:
    s = np.asarray(scores, np.float64)
    e = np.asarray(is_emma, bool)
    lk = np.asarray(is_lookalike, bool) & ~e
    ot = ~e & ~lk
    b = {"emma": bucket_stats(s[e]), "lookalike": bucket_stats(s[lk]), "other": bucket_stats(s[ot])}
    med = {k: (v["median"] if v else None) for k, v in b.items()}
    rec = float((s[e] >= threshold).mean()) if e.any() else None
    rep = {
        "threshold": threshold,
        "buckets": b,
        "at_threshold": {
            "emma_recall": rec,
            "lookalike_called_emma": float((s[lk] >= threshold).mean()) if lk.any() else None,
            "other_called_emma": float((s[ot] >= threshold).mean()) if ot.any() else None,
            "precision_vs_all": float(e[s >= threshold].mean()) if (s >= threshold).any() else None,
        },
        "auroc": {"emma_vs_lookalike": auroc(s[e], s[lk]), "emma_vs_other": auroc(s[e], s[ot]),
                  "emma_vs_all": auroc(s[e], s[~e])},
        "ap_emma_vs_all": average_precision(s[e], s[~e]),
    }
    order = None
    if med["emma"] is not None and med["other"] is not None:
        order = med["emma"] > med["other"] and (med["lookalike"] is None or med["emma"] > med["lookalike"] > med["other"])
    rep["checks"] = {
        f"emma_recall>={min_recall}": None if rec is None else rec >= min_recall,
        f"emma_p5>={emma_high}": None if b["emma"] is None else b["emma"]["p5"] >= emma_high,
        "median_order_emma>lookalike>other": order,
        f"median_gap_emma-lookalike>={lookalike_gap}": None if med["emma"] is None or med["lookalike"] is None
        else (med["emma"] - med["lookalike"]) >= lookalike_gap,
        f"other_p95<={other_low}": None if b["other"] is None else b["other"]["p95"] <= other_low,
    }
    if med["lookalike"] is None:
        rep["checks_note"] = "no look-alike samples in this split: look-alike checks not evaluated"
    if sources is not None:
        src = np.asarray(sources)
        rep["emma_by_source"] = {str(k): bucket_stats(s[e & (src == k)]) for k in sorted(set(src[e]))}
        rep["recall_by_source"] = {str(k): float((s[e & (src == k)] >= threshold).mean()) for k in sorted(set(src[e]))}
    return rep


# ---------------------------------------------------------------- identity by bucket (owner criteria)
def _f3(x) -> str:
    return "-" if x is None else f"{x:.3f}"


def load_eval_rows(ds: Path, split: str, emma_ref_split: str = "test"):
    """Identity crop rows of a split. A split without Emma crops (test_v2_extra: new Open Images cats only)
    gets the Emma crops of emma_ref_split added, so AUROCs, the threshold recall and the owner criteria
    compare its not-Emma crops against held-out Emma. -> (rows, note or None)"""
    from .train_id import read_crops
    allr = read_crops(ds / "id" / "crops.jsonl")
    rows = [r for r in allr if r["split"] == split]
    note = None
    if rows and not any(r["is_emma"] for r in rows) and emma_ref_split and emma_ref_split != split:
        ref = [r for r in allr if r["split"] == emma_ref_split and r["is_emma"]]
        if ref:
            rows = ref + rows
            note = (f"split {split} has no Emma crops: its {len(rows) - len(ref)} not-Emma crops are compared with the "
                    f"{len(ref)} Emma crops of split {emma_ref_split} (the emma/* rows below are {emma_ref_split} crops)")
    return rows, note


def bucket_v1(r: dict) -> str:
    """Bucket under the v1 look-alike tiers (crops.jsonl lookalike_tier_v1), for like-for-like v1/v2 tables."""
    from .train_id import id_bucket
    if "lookalike_tier_v1" not in r or r["label"] == "emma":
        return r["bucket"]
    t = r["lookalike_tier_v1"]
    return id_bucket(r | {"lookalike_tier": t, "lookalike": t in ("strong", "near")})


def tag_markdown(rows, scores, thr: float) -> list[str]:
    """Score distribution of the v2 confuser tags (fluffy_light, mono_p = CLIP P greyscale/IR) and of the
    Emma crops by look (IR / small)."""
    s = np.asarray(scores, np.float64)
    groups = {}
    ne = [i for i, r in enumerate(rows) if not r["is_emma"]]
    mono = lambda r: (r.get("mono_p") or 0) >= 0.7  # noqa: E731
    groups["not-Emma fluffy_light"] = [i for i in ne if rows[i].get("fluffy_light")]
    groups["not-Emma mono_p>=0.7 (greyscale/IR look)"] = [i for i in ne if mono(rows[i])]
    groups["not-Emma fluffy_light & mono"] = [i for i in ne if rows[i].get("fluffy_light") and mono(rows[i])]
    groups["not-Emma near & fluffy_light"] = [i for i in ne if rows[i]["bucket"] == "other/near" and rows[i].get("fluffy_light")]
    groups["not-Emma near & not fluffy_light"] = [i for i in ne if rows[i]["bucket"] == "other/near" and not rows[i].get("fluffy_light")]
    groups["not-Emma other (all tiers) short_side<64"] = [i for i in ne if (rows[i].get("short_side") or 1e9) < 64]
    em = [i for i, r in enumerate(rows) if r["is_emma"]]
    groups["Emma short_side<64"] = [i for i in em if (rows[i].get("short_side") or 1e9) < 64]
    groups["Emma short_side 64-128"] = [i for i in em if 64 <= (rows[i].get("short_side") or 1e9) < 128]
    out = ["### Confuser tags and Emma looks", "", "| group | n | min | median | p95 | max | >= thr |", "|---|---|---|---|---|---|---|"]
    for k, ix in groups.items():
        if not ix:
            out.append(f"| {k} | 0 | | | | | |")
            continue
        v = s[ix]
        out.append(f"| {k} | {len(v)} | {v.min():.3f} | {np.median(v):.3f} | {np.percentile(v, 95):.3f} | {v.max():.3f} | "
                   f"{(v >= thr).mean():.3f} |")
    return out + [""]


def bucket_report(scores, buckets, threshold: float, crit: dict | None = None) -> dict:
    """Per-bucket emma-% distribution, AUROC Emma vs each not-Emma bucket, recall / false-accept
    at the threshold and explicit PASS/FAIL for the three owner criteria."""
    from .train_id import BUCKETS, EMMA_BUCKETS, OTHER_BUCKETS
    c = {"emma_p5": 0.80, "emma_median": 0.90, "emma_recall": 0.95, "strong_lo": 0.35, "strong_hi": 0.85,
         "strong_gap": 0.15, "strong_auroc": 0.95, "strong_far": 0.10, "diff_p95": 0.20, "diff_median": 0.10,
         "min_n": 10} | (crit or {})
    s = np.asarray(scores, np.float64)
    b = np.asarray(buckets)
    e = np.isin(b, EMMA_BUCKETS)
    st = {k: bucket_stats(s[b == k]) for k in BUCKETS}
    for k, v in st.items():
        if v:
            v["above_thr"] = float((s[b == k] >= threshold).mean())
    au = {k: auroc(s[e], s[b == k]) for k in OTHER_BUCKETS}
    au["all_not_emma"] = auroc(s[e], s[~e])
    for k in EMMA_BUCKETS:
        au[f"{k}_vs_strong"] = auroc(s[b == k], s[b == "other/strong"])
    rec = {k: (float((s[b == k] >= threshold).mean()) if (b == k).any() else None) for k in EMMA_BUCKETS}
    rec["pooled"] = float((s[e] >= threshold).mean()) if e.any() else None
    present = [k for k in EMMA_BUCKETS if st[k]]
    rec["bucket_balanced"] = float(np.mean([rec[k] for k in present])) if present else None
    far = {k: (float((s[b == k] >= threshold).mean()) if (b == k).any() else None) for k in OTHER_BUCKETS}
    checks, why = {}, {}
    # (1) every real Emma picture scores emma with high confidence
    big = [k for k in present if st[k]["n"] >= c["min_n"]]
    bad = [k for k in big if st[k]["p5"] < c["emma_p5"] or st[k]["median"] < c["emma_median"]]
    ok1 = not bad and (rec["pooled"] or 0) >= c["emma_recall"]
    checks["1_emma_high"] = ok1 if present else None
    why["1_emma_high"] = (f"per Emma bucket (n>={c['min_n']}) need p5>={c['emma_p5']} and median>={c['emma_median']}, pooled recall@thr>={c['emma_recall']}: "
                          + "; ".join(f"{k.split('/')[1]} p5={st[k]['p5']:.3f} med={st[k]['median']:.3f} min={st[k]['min']:.3f} n={st[k]['n']}" for k in present)
                          + f"; pooled recall={_f3(rec['pooled'])}" + (f"; failing: {bad}" if bad else "")) if present else "no Emma crops"
    # (2) look-alikes high-ish but clearly below Emma
    sg = st["other/strong"]
    if sg and big:
        emin = min(st[k]["median"] for k in big) if big else None
        gap = (emin - sg["median"]) if emin is not None else None
        ok2 = (c["strong_lo"] <= sg["median"] <= c["strong_hi"] and gap is not None and gap >= c["strong_gap"]
               and (au["other/strong"] or 0) >= c["strong_auroc"] and far["other/strong"] <= c["strong_far"])
        checks["2_lookalike_between"] = ok2
        why["2_lookalike_between"] = (f"strong median {sg['median']:.3f} in [{c['strong_lo']}, {c['strong_hi']}]; "
                                      f"gap (lowest Emma-bucket median {emin:.3f} - strong median) = {gap:.3f} >= {c['strong_gap']}; "
                                      f"AUROC emma vs strong {au['other/strong']:.4f} >= {c['strong_auroc']}; "
                                      f"strong accepted as emma {far['other/strong']:.3f} <= {c['strong_far']} (n={sg['n']})")
    else:
        checks["2_lookalike_between"] = None
        why["2_lookalike_between"] = "no strong look-alikes in this split"
    # (3) entirely different-looking cats score low
    parts, ok3 = [], True
    for k in ("other/different", "other/homecam"):
        if st[k]:
            ok = st[k]["p95"] <= c["diff_p95"] and st[k]["median"] <= c["diff_median"]
            ok3 &= ok
            parts.append(f"{k.split('/')[1]} median={st[k]['median']:.3f} p95={st[k]['p95']:.3f} max={st[k]['max']:.3f} "
                         f"(n={st[k]['n']}) {'ok' if ok else 'FAIL'}")
    checks["3_different_low"] = ok3 if parts else None
    why["3_different_low"] = f"need median<={c['diff_median']} and p95<={c['diff_p95']}: " + "; ".join(parts)
    return {"threshold": threshold, "buckets": st, "auroc_emma_vs": au, "emma_recall": rec,
            "false_accept": far, "checks": checks, "why": why, "criteria": c}


def plot_buckets(out_png: Path, scores, buckets, threshold: float, title: str = ""):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from .train_id import BUCKETS
    s, b = np.asarray(scores), np.asarray(buckets)
    fig, axes = plt.subplots(2, 5, figsize=(20, 6.5), sharex=True)
    bins = np.linspace(0, 1, 41)
    for ax, k in zip(axes.ravel(), BUCKETS):
        v = s[b == k]
        col = "#2a6fdb" if k.startswith("emma") else "#d9534f"
        if v.size:
            ax.hist(v, bins=bins, color=col, alpha=0.85)
            ax.axvline(np.median(v), color="k", lw=1)
        ax.axvline(threshold, color="#555", ls="--", lw=1)
        ax.set_title(f"{k}  n={v.size}" + (f"  med={np.median(v):.2f}" if v.size else ""), fontsize=10)
        ax.set_xlim(0, 1)
    for ax in axes[1]:
        ax.set_xlabel("emma score")
    fig.suptitle(f"{title}  (dashed: threshold {threshold:.2f}; solid: median)")
    fig.tight_layout()
    fig.savefig(out_png, dpi=100)
    plt.close(fig)


def bucket_markdown(br: dict, title: str) -> list[str]:
    out = [f"### {title} (threshold {br['threshold']:.3f})", "",
           "| bucket | n | min | p5 | median | p95 | max | >= thr | AUROC emma vs bucket |", "|---|---|---|---|---|---|---|---|---|"]
    for k, v in br["buckets"].items():
        a = br["auroc_emma_vs"].get(k)
        if v:
            out.append(f"| {k} | {v['n']} | {v['min']:.3f} | {v['p5']:.3f} | {v['median']:.3f} | {v['p95']:.3f} | "
                       f"{v['max']:.3f} | {v['above_thr']:.3f} | {'-' if a is None else f'{a:.4f}'} |")
        else:
            out.append(f"| {k} | 0 | | | | | | | |")
    r = br["emma_recall"]
    out += ["", f"Emma recall at threshold: pooled {_f3(r['pooled'])}, bucket-balanced {_f3(r['bucket_balanced'])}; "
            + ", ".join(f"{k.split('/')[1]} {v:.3f}" for k, v in r.items() if k.startswith("emma/") and v is not None),
            "", "False-accept rate (not-Emma scored >= threshold): "
            + ", ".join(f"{k.split('/')[1]} {v:.3f}" for k, v in br["false_accept"].items() if v is not None),
            f"; AUROC Emma vs all not-Emma {br['auroc_emma_vs']['all_not_emma']:.4f}", ""]
    names = {"1_emma_high": "(1) every real Emma picture scores emma with high confidence",
             "2_lookalike_between": "(2) look-alikes score high-ish but clearly below Emma",
             "3_different_low": "(3) entirely different-looking cats score low"}
    for k, v in br["checks"].items():
        out.append(f"- **{'PASS' if v else 'n/a' if v is None else 'FAIL'}** {names[k]}: {br['why'][k]}")
    return out + [""]


def contact_sheet(rows, scores, out: Path, n: int = 48, caption=None):
    from .build_dataset import _tile_sheet
    items = [(L.resolve_path(r["path"]), caption(r, s) if caption else f"{s:.2f}") for r, s in list(zip(rows, scores))[:n]]
    return _tile_sheet(items, out, cols=8, tile=192)


# ---------------------------------------------------------------- causal shortcut checks
def _short(b):
    return b.split("/")[1]


def _sheet_pils(score_pil_pairs, path: Path):
    from .build_dataset import _tile_sheet
    tmp = path.parent / ("_tmp_" + path.stem)
    tmp.mkdir(parents=True, exist_ok=True)
    items = []
    for j, (s, p) in enumerate(score_pil_pairs):
        fp = tmp / f"{j}.jpg"
        p.save(fp)
        items.append((fp, f"{s:.2f}"))
    _tile_sheet(items, path)
    import shutil as _sh
    _sh.rmtree(tmp, ignore_errors=True)


def causal_checks(model, meta, rows, scores, dataset_dir: Path, out: Path, dev: str, seed: int = 0) -> dict:
    """Does the score follow the cat or the scene / collar / crop?  (see report for the list)"""
    import random as _r
    from PIL import Image, ImageOps
    from .build_dataset import crop_box
    from .train_id import CTX_DIR, EMMA_BUCKETS, crop_rect, score_pils
    rng = _r.Random(seed)
    isz = meta["cfg"]["img_size"]
    sc = {r["path"]: float(s) for r, s in zip(rows, scores)}
    res: dict = {}
    srcs: dict = {}

    def src(p):
        # small bounded cache: a decoded 4K NVR frame is ~25 MB (an unbounded cache here OOM'd the host once)
        im = srcs.get(p)
        if im is None:
            im = L.open_image(p)
            if len(srcs) >= 8:
                srcs.pop(next(iter(srcs)))
            srcs[p] = im
        return im

    def score(pils):
        return score_pils(model, pils, isz, dev) if pils else np.zeros(0)

    by_b = defaultdict(list)
    for r in rows:
        by_b[r["bucket"]].append(r)
    for v in by_b.values():
        rng.shuffle(v)

    # (a) paste not-Emma cats over Emma in held-out Emma test frames (real scene incl. bowl, IR look)
    scenes = {"tapo": by_b["emma/tapo"][:60], "indoor_day": by_b["emma/indoor_day"][:60],
              "indoor_ir": by_b["emma/indoor_ir"][:60]}
    donors = {k: by_b[k][:40] for k in ("other/homecam", "other/strong", "other/near", "other/other", "other/different")}
    donors["other/homecam"] = by_b["other/homecam"][:69]
    donors["other/strong"] = by_b["other/strong"]
    paste = {}
    for sname, srows in scenes.items():
        if not srows:
            continue
        for dname, drows in donors.items():
            pils, orig = [], []
            for i, d in enumerate(drows):
                e = srows[i % len(srows)]
                frame = src(e["src_path"]).copy()
                ex1, ey1, ex2, ey2 = (int(round(v)) for v in e["xyxy"])
                dx1, dy1, dx2, dy2 = (int(round(v)) for v in d["xyxy"])
                cat = src(d["src_path"]).crop((dx1, dy1, dx2, dy2)).resize((max(1, ex2 - ex1), max(1, ey2 - ey1)))
                if sname == "indoor_ir":
                    cat = ImageOps.grayscale(cat).convert("RGB")
                frame.paste(cat, (ex1, ey1))
                pils.append(crop_box(frame, e["xyxy"]))
                orig.append(sc[d["path"]])
            if not pils:
                continue
            ps = score(pils)
            orig = np.array(orig)
            paste[f"{_short(dname)} -> {sname} scene"] = {
                "n": len(ps), "orig_median": float(np.median(orig)), "pasted_median": float(np.median(ps)),
                "delta_median": float(np.median(ps - orig)), "delta_p95": float(np.percentile(ps - orig, 95)),
                "pasted_max": float(ps.max()), "frac_delta_gt_0.1": float((ps - orig > 0.1).mean()),
                "pasted_above_thr": float((ps >= meta["threshold"]).mean())}
            if dname in ("other/homecam", "other/strong") and sname == "tapo":
                _tile = [(p, f"{o:.2f}->{s:.2f}") for p, o, s in zip(pils, orig, ps)][:32]
                from .build_dataset import _tile_sheet
                tmp = out / "_tmp_paste"
                tmp.mkdir(exist_ok=True)
                items = []
                for j, (p, cap) in enumerate(_tile):
                    fp = tmp / f"{_short(dname)}_{j}.jpg"
                    p.save(fp)
                    items.append((fp, cap))
                _tile_sheet(items, out / f"causal_paste_{_short(dname)}_tapo.jpg")
    res["paste_into_emma_scenes"] = paste

    # (b) empty scenes cut at Emma's crop rects (no cat at all): Tapo background frames + clean plates
    bg = []
    man = dataset_dir / "manifests" / "train.jsonl"
    if man.exists():
        bg = [json.loads(l)["path"] for l in open(man) if '"background"' in l and '"source": "protect"' in l]
        bg = [p for p in bg if L.stable_hash(p) % 2 == 1]   # train_id only uses the even half as context/empty scenes
    empt = {}
    if bg:
        pils = []
        for i, e in enumerate(scenes["tapo"]):
            im = src(bg[i % len(bg)])
            W0, H0 = L.image_size(e["src_path"])
            sx, sy = im.width / W0, im.height / H0
            x1, y1, x2, y2 = e["xyxy"]
            pils.append(crop_box(im, [x1 * sx, y1 * sy, x2 * sx, y2 * sy]))
        ps = score(pils)
        empt["tapo_empty_frames_at_emma_rects"] = bucket_stats(ps)
        _sheet_pils(sorted(zip(ps, pils), key=lambda x: -x[0])[:32], out / "causal_empty_tapo.jpg")
    plate_cam = site.PLATE_CAMERA or "\0"   # the indoor camera for clean-plate checks (data/site.json)
    for sname, key in (("indoor_day", "indoor_plate_day"), ("indoor_ir", "indoor_plate_ir")):
        # clean plate = per-pixel median of THIS split's Emma frames from that camera (never seen in training)
        fr = sorted({r["src_path"] for r in by_b[f"emma/{sname}"] if plate_cam in str(r.get("camera"))})
        if len(fr) >= 12 and scenes[sname]:
            fr = [fr[int(i * len(fr) / min(48, len(fr)))] for i in range(min(48, len(fr)))]
            arr = [np.asarray(src(p).resize((960, 540))) for p in fr]
            im = Image.fromarray(np.median(np.stack(arr), axis=0).astype(np.uint8))
            im.save(out / f"causal_plate_{key}.jpg")
            pils = []
            for e in scenes[sname]:
                if plate_cam not in str(e.get("camera")):
                    continue
                W0, H0 = L.image_size(e["src_path"])
                sx, sy = im.width / W0, im.height / H0
                x1, y1, x2, y2 = e["xyxy"]
                pils.append(crop_box(im, [x1 * sx, y1 * sy, x2 * sx, y2 * sy]))
            if pils:
                ps = score(pils)
                empt[f"{key}_split_plate_at_emma_rects"] = bucket_stats(ps)
                _sheet_pils(sorted(zip(ps, pils), key=lambda x: -x[0])[:32], out / f"causal_empty_{key}.jpg")
    res["empty_scene"] = empt

    # (c) Emma with the scene removed (outside the box -> grey / COCO background), tight vs loose crops
    coco = [json.loads(l)["path"] for l in open(man) if '"public/coco"' in l and '"background"' in l][:400] if man.exists() else []
    ctx, crops = {}, {}
    pads = (-0.08, 0.0, 0.10, 0.30)
    for bname in list(EMMA_BUCKETS) + ["other/strong", "other/near", "other/different", "other/homecam"]:
        rs = by_b[bname][:60]
        if not rs:
            continue
        gp, cp, var = [], [], {p: [] for p in pads}
        for r in rs:
            im = src(r["src_path"])
            W, H = im.size
            rx1, ry1, rx2, ry2 = crop_rect(r["xyxy"], W, H)
            base = im.crop((rx1, ry1, rx2, ry2))
            x1, y1, x2, y2 = (int(round(v)) for v in r["xyxy"])
            inner = im.crop((x1, y1, x2, y2))
            g = Image.new("RGB", base.size, (124, 116, 104))
            g.paste(inner, (x1 - rx1, y1 - ry1))
            gp.append(g)
            if coco:
                c = src(rng.choice(coco)).resize(base.size)
                c.paste(inner, (x1 - rx1, y1 - ry1))
                cp.append(c)
            for p in pads:
                var[p].append(crop_box(im, r["xyxy"], pad=p))
        orig = np.array([sc[r["path"]] for r in rs])
        g_s, c_s = score(gp), score(cp)
        ctx[bname] = {"n": len(rs), "orig_median": float(np.median(orig)),
                      "grey_bg_median": float(np.median(g_s)), "grey_delta_median": float(np.median(g_s - orig)),
                      "grey_delta_min": float((g_s - orig).min()), "grey_delta_max": float((g_s - orig).max())}
        if len(c_s):
            ctx[bname] |= {"coco_bg_median": float(np.median(c_s)), "coco_delta_median": float(np.median(c_s - orig)),
                           "coco_delta_min": float((c_s - orig).min()), "coco_delta_max": float((c_s - orig).max())}
        crops[bname] = {f"pad{p:+.2f}": float(np.median(score(var[p]))) for p in pads} | {"n": len(rs)}
    res["scene_removed"] = ctx
    res["crop_pad_median"] = crops

    # (d) occlusion sweep on Emma: a 25% grey square on a 7x7 grid; how far can one patch pull the score down?
    occ, worst = {}, []
    tf_size = 224
    for bname in EMMA_BUCKETS:
        rs = by_b[bname][:30]
        drops = []
        for r in rs:
            im = Image.open(L.resolve_path(r["path"])).convert("RGB").resize((tf_size, tf_size))
            ps, pos = [], []
            k = tf_size // 4
            for gy in range(7):
                for gx in range(7):
                    x0, y0 = int(gx * tf_size / 8), int(gy * tf_size / 8)
                    o = im.copy()
                    o.paste((124, 116, 104), (x0, y0, x0 + k, y0 + k))
                    ps.append(o)
                    pos.append((gx, gy))
            v = score([im] + ps)
            d = v[0] - v[1:]
            drops.append(float(d.max()))
            worst.append((float(d.max()), r, d.reshape(7, 7), float(v[0])))
        if drops:
            dr = np.array(drops)
            occ[bname] = {"n": len(dr), "max_drop_median": float(np.median(dr)), "max_drop_p95": float(np.percentile(dr, 95)),
                          "max_drop_max": float(dr.max()), "frac_drop_gt_0.1": float((dr > 0.1).mean()),
                          "frac_drop_gt_0.3": float((dr > 0.3).mean())}
    res["occlusion"] = occ
    worst.sort(key=lambda x: -x[0])
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        sel = worst[:8]
        if sel:
            fig, axes = plt.subplots(2, len(sel), figsize=(2.6 * len(sel), 5.4))
            axes = np.array(axes).reshape(2, -1)
            for j, (dmax, r, d, s0) in enumerate(sel):
                im = Image.open(L.resolve_path(r["path"])).convert("RGB").resize((224, 224))
                axes[0, j].imshow(im)
                axes[0, j].set_title(f"{_short(r['bucket'])} {s0:.2f}", fontsize=8)
                axes[1, j].imshow(im)
                axes[1, j].imshow(np.kron(np.clip(d, 0, None), np.ones((32, 32)))[:224, :224], alpha=0.55, cmap="magma",
                                  vmin=0, vmax=max(0.05, dmax))
                axes[1, j].set_title(f"max drop {dmax:.2f}", fontsize=8)
                for ax in axes[:, j]:
                    ax.axis("off")
            fig.tight_layout()
            fig.savefig(out / "causal_occlusion_worst.png", dpi=90)
            plt.close(fig)
    except Exception as ex:  # noqa: BLE001
        print(f"[evaluate] occlusion plot failed: {ex}")
    import shutil as _sh
    _sh.rmtree(out / "_tmp_paste", ignore_errors=True)
    return res


def causal_markdown(c: dict, split: str = "test") -> list[str]:
    out = [f"## Causal shortcut checks ({split}; scenes from held-out frames)", ""]
    p = c.get("paste_into_emma_scenes") or {}
    if p:
        out += ["(a) not-Emma cat pasted over Emma's box in a held-out Emma frame, then cropped like build_dataset "
                "(the context is the real test scene: bowl, floor, IR look):", "",
                "| donor -> scene | n | median before | median after | median delta | p95 delta | max after | delta>0.1 | >= thr after |",
                "|---|---|---|---|---|---|---|---|---|"]
        for k, v in p.items():
            out.append(f"| {k} | {v['n']} | {v['orig_median']:.3f} | {v['pasted_median']:.3f} | {v['delta_median']:+.3f} | "
                       f"{v['delta_p95']:+.3f} | {v['pasted_max']:.3f} | {v['frac_delta_gt_0.1']:.2f} | {v['pasted_above_thr']:.2f} |")
        out.append("")
    e = c.get("empty_scene") or {}
    if e:
        out += ["(b) empty scenes (no cat) cropped at Emma's test-crop rects:", ""]
        for k, v in e.items():
            if v:
                out.append(f"- {k}: n={v['n']} median={v['median']:.3f} p95={v['p95']:.3f} max={v['max']:.3f}")
        out.append("")
    s = c.get("scene_removed") or {}
    if s:
        out += ["(c) the box kept, everything outside it replaced (grey / random COCO background):", "",
                "| bucket | n | median orig | median grey bg | grey delta med [min, max] | median COCO bg | COCO delta med [min, max] |",
                "|---|---|---|---|---|---|---|"]
        for k, v in s.items():
            out.append(f"| {k} | {v['n']} | {v['orig_median']:.3f} | {v['grey_bg_median']:.3f} | {v['grey_delta_median']:+.3f} "
                       f"[{v['grey_delta_min']:+.2f}, {v['grey_delta_max']:+.2f}] | {v.get('coco_bg_median', float('nan')):.3f} | "
                       f"{v.get('coco_delta_median', float('nan')):+.3f} [{v.get('coco_delta_min', float('nan')):+.2f}, {v.get('coco_delta_max', float('nan')):+.2f}] |")
        out.append("")
    cp = c.get("crop_pad_median") or {}
    if cp:
        keys = [k for k in next(iter(cp.values())) if k.startswith("pad")]
        out += ["(d) crop tightness (pad per side as a fraction of the box; training used +0.10), median score:", "",
                "| bucket | n | " + " | ".join(keys) + " |", "|---|---|" + "---|" * len(keys)]
        for k, v in cp.items():
            out.append(f"| {k} | {v['n']} | " + " | ".join(f"{v[x]:.3f}" for x in keys) + " |")
        out.append("")
    o = c.get("occlusion") or {}
    if o:
        out += ["(e) occlusion sweep on Emma crops (one 25% grey square on a 7x7 grid; the largest drop per crop; "
                "a collar-tag or bowl shortcut shows up as one small patch with a big drop; worst cases in causal_occlusion_worst.png):", "",
                "| bucket | n | median max-drop | p95 | max | share > 0.1 | share > 0.3 |", "|---|---|---|---|---|---|---|"]
        for k, v in o.items():
            out.append(f"| {k} | {v['n']} | {v['max_drop_median']:.3f} | {v['max_drop_p95']:.3f} | {v['max_drop_max']:.3f} | "
                       f"{v['frac_drop_gt_0.1']:.2f} | {v['frac_drop_gt_0.3']:.2f} |")
        out.append("")
    return out


def identity_eval(id_w: str, ds: Path, split: str, out: Path, dev: str, threshold: float | None, causal: bool,
                  extra_pool: list[str]) -> dict:
    from PIL import Image
    from .train_id import load_identity, read_crops, score_pils
    out.mkdir(parents=True, exist_ok=True)
    model, meta = load_identity(id_w, dev)
    thr = threshold if threshold is not None else meta.get("threshold", 0.5)
    rows, note = load_eval_rows(ds, split)
    scores = []
    for i in range(0, len(rows), 256):
        pils = [Image.open(L.resolve_path(r["path"])).convert("RGB") for r in rows[i:i + 256]]
        scores.append(score_pils(model, pils, meta["cfg"]["img_size"], dev))
    s = np.concatenate(scores) if scores else np.zeros(0)
    b = [r["bucket"] for r in rows]
    br = bucket_report(s, b, thr)
    plot_buckets(out / "id_hist.png", s, b, thr, f"emma score on {split} crops ({Path(id_w).parent.name})")
    with open(out / "id_scores.jsonl", "w") as f:
        for r, v in zip(rows, s):
            f.write(json.dumps({"path": r["path"], "src_path": r.get("src_path"), "split": r["split"], "bucket": r["bucket"],
                                "bucket_v1": bucket_v1(r), "group": r["group"], "short_side": r.get("short_side"),
                                "clip_coat": r.get("clip_coat"), "fluffy_light": r.get("fluffy_light"),
                                "mono_p": r.get("mono_p"), "ir": r.get("ir"), "score": round(float(v), 4)}) + "\n")
    # extremes for a human look
    neg = sorted([(v, r) for r, v in zip(rows, s) if not r["is_emma"]], key=lambda x: -x[0])
    pos = sorted([(v, r) for r, v in zip(rows, s) if r["is_emma"]], key=lambda x: x[0])
    cap = lambda r, v: f"{v:.2f} {_short(r['bucket'])} {r.get('clip_coat') or ''}"  # noqa: E731
    contact_sheet([r for _, r in neg], [v for v, _ in neg], out / "top_not_emma.jpg", 48, cap)
    contact_sheet([r for _, r in pos], [v for v, _ in pos], out / "lowest_emma.jpg", 48, cap)
    st = [(v, r) for v, r in neg if r["bucket"] == "other/strong"]
    contact_sheet([r for _, r in st], [v for v, _ in st], out / "strong_lookalikes.jpg", 48, cap)
    rep = {"weights": id_w, "split": split, "T": meta.get("T"), "threshold": thr, "report": br,
           "top_not_emma": [{"path": r["path"], "bucket": r["bucket"], "score": round(float(v), 4)} for v, r in neg[:30]],
           "lowest_emma": [{"path": r["path"], "bucket": r["bucket"], "score": round(float(v), 4)} for v, r in pos[:30]]}
    md = [f"# Emma identity on {split} crops", "",
          f"weights: {id_w}  (T={meta.get('T', 1.0):.3f}, threshold={thr:.3f}"
          + (", threshold given on the command line)" if threshold is not None else ", both chosen on val)"), ""]
    if note:
        md += [f"Note: {note}.", ""]
        rep["note"] = note
    md += bucket_markdown(br, f"{split} split")
    if any("lookalike_tier_v1" in r for r in rows if not r["is_emma"]):
        bv1 = [bucket_v1(r) for r in rows]
        if bv1 != b:
            br1 = bucket_report(s, bv1, thr)
            rep["report_v1_tiers"] = br1
            md += bucket_markdown(br1, f"{split} split, buckets by the v1 look-alike tiers (lookalike_tier_v1)")
    md += tag_markdown(rows, s, thr)
    # train-excluded strong look-alike pool (cross-validated out-of-fold scores, never trained on)
    pool = []
    for p in extra_pool:
        pool += [json.loads(l) for l in open(p)]
    if pool:
        pv = np.array([x["score"] for x in pool])
        es = s[np.isin(b, [k for k in set(b) if k.startswith("emma/")])]
        tv = s[np.asarray(b) == "other/strong"]
        allv = np.concatenate([pv, tv])
        rep["strong_pool"] = {"oof": bucket_stats(pv), "oof_plus_test": bucket_stats(allv),
                              "auroc_test_emma_vs_pool": auroc(es, allv),
                              "above_thr": float((allv >= thr).mean())}
        sp = rep["strong_pool"]["oof_plus_test"]
        md += ["### Strong look-alikes, larger pool (LABELLED: train strong crops scored out-of-fold by "
               "cross-validation models that never saw them, plus the test strong crops)", "",
               f"- out-of-fold train strong crops: n={len(pv)} median={np.median(pv):.3f} p5={np.percentile(pv, 5):.3f} "
               f"p95={np.percentile(pv, 95):.3f} max={pv.max():.3f}",
               f"- pool (OOF + test strong): n={sp['n']} min={sp['min']:.3f} p5={sp['p5']:.3f} median={sp['median']:.3f} "
               f"p95={sp['p95']:.3f} max={sp['max']:.3f}; >= threshold {rep['strong_pool']['above_thr']:.3f}; "
               f"AUROC test Emma vs pool {rep['strong_pool']['auroc_test_emma_vs_pool']:.4f}",
               "- caveat: OOF scores come from fold models (same recipe, different weights), not from the final checkpoint.", ""]
    if causal:
        c = causal_checks(model, meta, rows, s, ds, out, dev)
        rep["causal"] = c
        md += causal_markdown(c, split if not note else f"{split} donors; Emma scenes and Emma crops from test")
    md += ["Files: id_hist.png (per-bucket histograms), top_not_emma.jpg, lowest_emma.jpg, strong_lookalikes.jpg, "
           "causal_*.jpg/png, id_scores.jsonl, report_id.json", ""]
    (out / "report_id.json").write_text(json.dumps(rep, indent=1, default=float))
    (out / "report_id.md").write_text("\n".join(md))
    print("\n".join(md))
    del model
    return rep


# ---------------------------------------------------------------- end-to-end
def iou(a, b) -> float:
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    inter = max(0.0, w) * max(0.0, h)
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / u if u > 0 else 0.0


def match(preds, gts, thr=0.5):
    """Greedy class-agnostic matching by pred confidence. -> list of (pi|None, gi|None)."""
    pairs, used = [], set()
    for pi in sorted(range(len(preds)), key=lambda i: -preds[i]["det_conf"]):
        best, bi = thr, None
        for gi, g in enumerate(gts):
            if gi in used:
                continue
            v = iou(preds[pi]["xyxy"], g.xyxy)
            if v >= best:
                best, bi = v, gi
        if bi is not None:
            used.add(bi)
        pairs.append((pi, bi))
    pairs += [(None, gi) for gi in range(len(gts)) if gi not in used]
    return pairs


def end_to_end(pipe, recs: list[L.Record], iou_thr: float) -> dict:
    conf = defaultdict(Counter)        # gt tier (or "none") -> pred tier (or "missed")
    tp, fp, fn = Counter(), Counter(), Counter()
    per_img = []
    for r in recs:
        dets = pipe.predict_path(r.abspath)
        gts = r.boxes or []
        for pi, gi in match(dets, gts, iou_thr):
            p = dets[pi]["label"] if pi is not None else None
            g = gts[gi].label if gi is not None else None
            conf[g or "none"][p or "missed"] += 1
            for tier in L.TIERS:
                pt, gt = p is not None and L.is_a(p, tier), g is not None and L.is_a(g, tier)
                if pt and gt:
                    tp[tier] += 1
                elif pt:
                    fp[tier] += 1
                elif gt:
                    fn[tier] += 1
        per_img.append({"path": r.path, "gt": [b.label for b in gts], "pred": [d["label"] for d in dets]})
    tiers = {}
    for t in L.TIERS:
        p = tp[t] / (tp[t] + fp[t]) if tp[t] + fp[t] else None
        rc = tp[t] / (tp[t] + fn[t]) if tp[t] + fn[t] else None
        tiers[t] = {"tp": tp[t], "fp": fp[t], "fn": fn[t], "precision": p, "recall": rc,
                    "f1": 2 * p * rc / (p + rc) if p and rc else None}
    return {"images": len(recs), "iou": iou_thr, "tiers": tiers,
            "confusion_gt_by_pred": {k: dict(v) for k, v in conf.items()},
            "emma_vs_cat": {"emma_called_cat": conf["emma"]["cat"], "emma_called_emma": conf["emma"]["emma"],
                            "cat_called_emma": conf["cat"]["emma"], "cat_called_cat": conf["cat"]["cat"]},
            "per_image": per_img}


# ---------------------------------------------------------------- report
def to_markdown(rep: dict) -> str:
    out = ["# emmanet evaluation (test split)", ""]
    if "detection" in rep:
        out += ["## Detection (YOLO, test split)", "", "| class | P | R | mAP50 | mAP50-95 |", "|---|---|---|---|---|"]
        for k, v in rep["detection"]["per_class"].items():
            out.append(f"| {k} | {v['P']:.3f} | {v['R']:.3f} | {v['mAP50']:.3f} | {v['mAP50-95']:.3f} |")
        out.append("")
    if "end_to_end" in rep:
        e = rep["end_to_end"]
        out += [f"## End-to-end ({e['images']} images, IoU {e['iou']})", "",
                "| tier | TP | FP | FN | precision | recall |", "|---|---|---|---|---|---|"]
        f = lambda x: "-" if x is None else f"{x:.3f}"  # noqa: E731
        for t, v in e["tiers"].items():
            out.append(f"| {t} | {v['tp']} | {v['fp']} | {v['fn']} | {f(v['precision'])} | {f(v['recall'])} |")
        cols = ["emma", "cat", "animal", "missed"]
        out += ["", "Confusion (rows = ground truth, cols = prediction):", "",
                "| gt \\ pred | " + " | ".join(cols) + " |", "|---" * (len(cols) + 1) + "|"]
        for g in ["emma", "cat", "animal", "none"]:
            row = e["confusion_gt_by_pred"].get(g, {})
            out.append(f"| {g} | " + " | ".join(str(row.get(c, 0)) for c in cols) + " |")
        out.append("")
    if "identity" in rep:
        i = rep["identity"]
        out += [f"## Identity score on test crops (threshold {i['threshold']:.3f})", "",
                "| bucket | n | min | p5 | median | p95 | max | hist (0..1 by 0.1) |", "|---|---|---|---|---|---|---|---|"]
        for k, v in i["buckets"].items():
            if v:
                out.append(f"| {k} | {v['n']} | {v['min']:.3f} | {v['p5']:.3f} | {v['median']:.3f} | "
                           f"{v['p95']:.3f} | {v['max']:.3f} | {' '.join(map(str, v['hist_0.1']))} |")
            else:
                out.append(f"| {k} | 0 | | | | | | |")
        out += ["", "AUROC: " + ", ".join(f"{k} = {'-' if v is None else f'{v:.4f}'}" for k, v in i["auroc"].items()),
                "", "At threshold: " + ", ".join(f"{k} = {'-' if v is None else f'{v:.3f}'}" for k, v in i["at_threshold"].items()),
                "", "Checks:"]
        for k, v in i["checks"].items():
            out.append(f"- {k}: {'PASS' if v else 'n/a' if v is None else 'FAIL'}")
        if i.get("checks_note"):
            out.append(f"- note: {i['checks_note']}")
        if i.get("by_bucket"):
            out += [""] + bucket_markdown(i["by_bucket"], "identity by bucket")
        if i.get("recall_by_source"):
            out += ["", "Emma recall by source: " + ", ".join(f"{k} = {v:.3f}" for k, v in i["recall_by_source"].items())]
    return "\n".join(out) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dataset", default=str(L.DATA_ROOT / "datasets" / "v1"))
    ap.add_argument("--det", default=str(L.DATA_ROOT / "weights" / "det_v2.pt"))
    ap.add_argument("--id", dest="id_w", default=str(L.DATA_ROOT / "weights" / "id_v2b.pt"))
    ap.add_argument("--split", default="test")
    ap.add_argument("--name", default="v1")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--conf", type=float, default=0.35, help="det confidence for end-to-end")
    ap.add_argument("--iou", type=float, default=0.5)
    ap.add_argument("--threshold", type=float, default=None, help="override the checkpoint's emma threshold")
    ap.add_argument("--min-recall", type=float, default=0.95)
    ap.add_argument("--emma-high", type=float, default=0.8)
    ap.add_argument("--other-low", type=float, default=0.3)
    ap.add_argument("--skip", default="", help="comma list of det,e2e,id to skip")
    ap.add_argument("--device", default="0")
    ap.add_argument("--out", default=str(L.PROJECT_DIR / "runs" / "eval"))
    ap.add_argument("--id-out", default=None, help="identity report dir (default: runs/id/<checkpoint dir>/eval_<split>)")
    ap.add_argument("--causal", action="store_true", help="identity: run the causal shortcut checks")
    ap.add_argument("--extra-pool", nargs="*", default=[], help="oof_strong.jsonl files of cross-validation folds")
    a = ap.parse_args(argv)
    skip = set(a.skip.split(","))
    ds = Path(a.dataset)
    out = Path(a.out) / a.name
    out.mkdir(parents=True, exist_ok=True)
    rep: dict = {"dataset": str(ds), "split": a.split, "det_weights": a.det, "id_weights": a.id_w}
    dev = "cuda" if a.device != "cpu" else "cpu"

    if "det" not in skip:
        from ultralytics import YOLO
        m = YOLO(a.det)
        res = m.val(data=str(ds / "det" / "data.yaml"), split=a.split, imgsz=a.imgsz, batch=16, device=a.device,
                    project=str(out), name="det_val", exist_ok=True, plots=True, verbose=False)
        per = {}
        for i, c in enumerate(res.box.ap_class_index):
            p, r, ap50, ap_ = res.box.class_result(i)
            per[res.names[int(c)]] = {"P": float(p), "R": float(r), "mAP50": float(ap50), "mAP50-95": float(ap_)}
        rep["detection"] = {"mAP50": float(res.box.map50), "mAP50-95": float(res.box.map), "per_class": per}

    if "id" not in skip and Path(a.id_w).exists():
        from PIL import Image
        from .train_id import load_identity, read_crops, save_plots, score_pils
        model, meta = load_identity(a.id_w, dev)
        thr = a.threshold if a.threshold is not None else meta.get("threshold", 0.5)
        rows, _ = load_eval_rows(ds, a.split)
        scores = []
        for i in range(0, len(rows), 256):
            pils = [Image.open(L.resolve_path(r["path"])).convert("RGB") for r in rows[i:i + 256]]
            scores.append(score_pils(model, pils, meta["cfg"]["img_size"], dev))
        s = np.concatenate(scores) if scores else np.zeros(0)
        is_e = np.array([r["is_emma"] for r in rows], bool)
        look = np.array([r["lookalike"] for r in rows], bool)
        rep["identity"] = identity_report(s, is_e, look, thr, sources=[r["source"] for r in rows],
                                          min_recall=a.min_recall, emma_high=a.emma_high, other_low=a.other_low)
        rep["identity"]["by_bucket"] = bucket_report(s, [r["bucket"] for r in rows], thr)
        save_plots(out, s, is_e, look, thr)
        with open(out / "id_scores.jsonl", "w") as f:
            for r, v in zip(rows, s):
                f.write(json.dumps({"path": r["path"], "src_path": r.get("src_path"), "label": r["label"],
                                    "lookalike": r["lookalike"], "score": round(float(v), 4)}) + "\n")
        del model

    if "idb" not in skip and Path(a.id_w).exists():
        iout = Path(a.id_out) if a.id_out else Path(a.id_w).resolve().parent / f"eval_{a.split}"
        if Path(a.id_w).resolve().parent.parent.name != "id" and not a.id_out:
            iout = out / "id"
        identity_eval(a.id_w, ds, a.split, iout, dev, a.threshold, a.causal, a.extra_pool)

    if "e2e" not in skip:
        from .build_dataset import DET_EXCLUDE
        from .infer import Pipeline
        pipe = Pipeline(a.det, a.id_w if Path(a.id_w).exists() else None, device=a.device, conf=a.conf,
                        imgsz=a.imgsz, emma_threshold=a.threshold)
        ex = set(DET_EXCLUDE.split(",")) | {"multi_cat"}
        recs = [r for r in L.iter_manifest(ds / "manifests" / f"{a.split}.jsonl")
                if (r.boxes is not None or r.label == L.BACKGROUND)
                and not ({f for f in (r.review or "").split(",") if f} & ex) and r.abspath.exists()]
        rep["end_to_end"] = end_to_end(pipe, recs, a.iou)
        rep["end_to_end"]["emma_threshold"] = pipe.emma_threshold

    (out / "report.json").write_text(json.dumps(rep, indent=1))
    md = to_markdown(rep)
    (out / "report.md").write_text(md)
    print(md)
    print(f"[evaluate] wrote {out / 'report.json'} and report.md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
