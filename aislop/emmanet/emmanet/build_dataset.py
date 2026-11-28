"""Merge manifests into (a) a 2-class YOLO detection dataset and (b) an emma/other-cat
crop dataset, with group-aware, sticky train/val/test splits.

    python -m emmanet.build_dataset [--name v1] [--manifests data/manifests/*.jsonl]

Inputs: every data/manifests/*.jsonl; when data/manifests/auto/<stem>.jsonl exists
(autolabel output) it replaces <stem>.jsonl. data/manifests/human/*.jsonl (hand
corrections) override any record with the same path. Box provenance priority:
human > dataset > auto.

Splits: a group (labels.Record.group_key) never straddles splits. Groups linked by
identical sha1 or meta.dhash (near-duplicate across albums/sources) are merged
first. Assignments are stored in data/datasets/splits.json and reused on every
rebuild, so the test set stays held out; only new groups get assigned, stratified
by (source, label) towards the --ratios.

Outputs under data/datasets/<name>/:
    det/data.yaml, det/images/{train,val,test}/*, det/labels/{train,val,test}/*.txt
    id/crops/{train,val,test}/{emma,other_cat}/*.jpg, id/crops.jsonl
    manifests/{train,val,test}.jsonl   (merged records incl. emma tier boxes)
    stats.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import shutil
import sys
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from . import labels as L

SPLITS = ("train", "val", "test")
BOX_PRIORITY = {"human": 3, "dataset": 2, "auto": 1, None: 0}
DET_EXCLUDE = "no_animal,uncertain,class_swap,background_has_animal"
ID_EXCLUDE = "no_animal,class_swap,multi_cat,species_uncertain"
CROP_PAD = 0.10        # context around a box, fraction of box size per side
CROP_SAVE = 336        # longest side of saved crops (train at 224)


# ---------------------------------------------------------------- crops (shared with infer)
def crop_box(img, xyxy, pad: float = CROP_PAD, square: bool = True):
    """Crop a box with context from a PIL image; square by growing the short side."""
    W, H = img.size
    x1, y1, x2, y2 = xyxy
    w, h = x2 - x1, y2 - y1
    x1, x2 = x1 - pad * w, x2 + pad * w
    y1, y2 = y1 - pad * h, y2 + pad * h
    if square:
        s = max(x2 - x1, y2 - y1)
        cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
        x1, x2, y1, y2 = cx - s / 2, cx + s / 2, cy - s / 2, cy + s / 2
    x1, y1 = max(0, int(round(x1))), max(0, int(round(y1)))
    x2, y2 = min(W, int(round(x2))), min(H, int(round(y2)))
    return img.crop((x1, y1, max(x2, x1 + 1), max(y2, y1 + 1)))


# ---------------------------------------------------------------- loading / merging
def load_records(manifests: list[Path] | None) -> tuple[list[L.Record], Counter]:
    notes = Counter()
    if manifests is None:
        manifests = []
        for p in sorted(L.MANIFEST_DIR.glob("*.jsonl")):
            auto = L.MANIFEST_DIR / "auto" / p.name
            if auto.exists():
                if auto.stat().st_mtime < p.stat().st_mtime:
                    print(f"[build] WARNING {auto} is older than {p}: rerun autolabel", file=sys.stderr)
                manifests.append(auto)
            else:
                manifests.append(p)
        manifests += sorted((L.MANIFEST_DIR / "human").glob("*.jsonl"))
    by_path: dict[str, L.Record] = {}
    for m in manifests:
        human = Path(m).parent.name == "human"
        for r in L.iter_manifest(m):
            key = str(r.abspath)
            old = by_path.get(key)
            if old is None or human or \
                    BOX_PRIORITY.get(r.box_source, 0) > BOX_PRIORITY.get(old.box_source, 0) or \
                    (old.boxes is None and r.boxes is not None):
                if old is not None:
                    notes["overridden"] += 1
                by_path[key] = r
        notes[f"manifest:{Path(m).name}"] += 0
    return list(by_path.values()), notes


def apply_lookalike_rules(recs: list[L.Record], rules_path: str | None) -> int:
    """rules JSON: {"breeds": [...], "coats": [...], "coat_substrings": [...]} (case-insensitive)."""
    if not rules_path:
        return 0
    rules = json.loads(Path(rules_path).read_text())
    breeds = {b.lower() for b in rules.get("breeds", [])}
    coats = {c.lower() for c in rules.get("coats", [])}
    subs = [s.lower() for s in rules.get("coat_substrings", [])]
    n = 0
    for r in recs:
        if r.label != L.CAT or r.lookalike is not None:
            continue
        b, c = (r.breed or "").lower(), (r.coat or "").lower()
        if (b and b in breeds) or (c and (c in coats or any(s in c for s in subs))):
            r.lookalike = True
            n += 1
    return n


class UnionFind:
    def __init__(self):
        self.p = {}

    def find(self, x):
        self.p.setdefault(x, x)
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.p[max(a, b)] = min(a, b)


def merge_groups(recs: list[L.Record]) -> dict[str, str]:
    """group_key -> canonical group after linking groups that share sha1 / dhash."""
    uf = UnionFind()
    first: dict[tuple, str] = {}
    for r in recs:
        g = r.group_key
        uf.find(g)
        for k in (("sha1", r.sha1), ("dhash", r.meta.get("dhash")), ("near_dup", r.meta.get("near_dup"))):
            if k[1]:
                if k in first:
                    uf.union(first[k], g)
                else:
                    first[k] = g
    return {g: uf.find(g) for g in uf.p}


def merge_groups_frozen(recs: list[L.Record], frozen: dict[str, str]) -> tuple[dict[str, str], dict[str, str], int]:
    """merge_groups, but a duplicate link never joins two components whose frozen (v1) splits differ.
    frozen: path -> split of an earlier dataset version. Returns (canon map, component -> frozen split,
    number of blocked links)."""
    uf = UnionFind()
    fs: dict[str, str] = {}
    for r in recs:
        g = r.group_key
        uf.find(g)
        sp = frozen.get(r.path)
        if sp:
            old = fs.get(g)
            if old and old != sp:
                raise ValueError(f"group {g} has records frozen in {old} and {sp}")
            fs[g] = sp
    blocked = 0
    first: dict[tuple, str] = {}
    for r in recs:
        g = r.group_key
        for k in (("sha1", r.sha1), ("dhash", r.meta.get("dhash")), ("near_dup", r.meta.get("near_dup"))):
            if not k[1]:
                continue
            if k not in first:
                first[k] = g
                continue
            a_, b_ = uf.find(first[k]), uf.find(g)
            if a_ == b_:
                continue
            sa, sb = fs.get(a_), fs.get(b_)
            if sa and sb and sa != sb:
                blocked += 1
                continue
            uf.union(a_, b_)
            root = uf.find(a_)
            if sa or sb:
                fs[root] = sa or sb
    canon = {g: uf.find(g) for g in uf.p}
    comp_split = {}
    for g, root in canon.items():
        if fs.get(g):
            comp_split[root] = fs[g]
    for root in set(canon.values()):
        if fs.get(root):
            comp_split[root] = fs[root]
    return canon, comp_split, blocked


def assign_splits_frozen(recs: list[L.Record], canon: dict[str, str], comp_split: dict[str, str], frozen: dict[str, str],
                         splits_file: Path, ratios: tuple[float, float, float], seed: int, extra: str,
                         small_ratios=None, small_groups: int = 0) -> tuple[dict[str, str], Counter]:
    """v2+ split assignment: components holding records of the frozen version keep that split; NEW
    components go to train/val only (the frozen test set stays exactly the old one), except components
    whose records carry meta.holdout == extra (a separate held-out pool). splits.json gains the new
    groups; an existing key never changes value (asserted)."""
    known_old: dict[str, str] = json.loads(splits_file.read_text()) if splits_file.exists() else {}
    known = dict(known_old)
    notes = Counter()
    groups: dict[str, list[L.Record]] = defaultdict(list)
    for r in recs:
        groups[canon[r.group_key]].append(r)
    tv = (ratios[0] / (ratios[0] + ratios[1]), ratios[1] / (ratios[0] + ratios[1]), 0.0)
    stv = None if not small_ratios else (small_ratios[0] / (small_ratios[0] + small_ratios[1]),
                                          small_ratios[1] / (small_ratios[0] + small_ratios[1]), 0.0)
    split_of: dict[str, str] = {}
    strat_counts: dict[tuple, Counter] = defaultdict(Counter)
    new_by_strat: dict[tuple, list[str]] = defaultdict(list)
    for g, rs in groups.items():
        if g in comp_split:
            split_of[g] = comp_split[g]
            if comp_split[g] in ("train", "val"):      # new groups fill train:val, the frozen test is not counted
                strat_counts[stratum_of(rs)][comp_split[g]] += len(rs)
        elif any(r.meta.get("holdout") == extra for r in rs):
            split_of[g] = extra
        elif g in known_old and known_old[g] in ("train", "val"):
            split_of[g] = known_old[g]          # a v2 group from an earlier v2 build
            strat_counts[stratum_of(rs)][known_old[g]] += len(rs)
        else:
            if g in known_old:
                notes[f"new_component_had_old_key_{known_old[g]}"] += 1
            new_by_strat[stratum_of(rs)].append(g)
    for s, gs in new_by_strat.items():
        n_groups = len(gs) + sum(1 for g in groups if g in split_of and stratum_of(groups[g]) == s)
        rat = stv if (stv and n_groups < small_groups) else tv
        rng = random.Random(f"{seed}:{s}")
        gs.sort()
        rng.shuffle(gs)
        gs.sort(key=lambda g: -len(groups[g]))
        c = strat_counts[s]
        for g in gs:
            total = sum(c.values()) + len(groups[g])
            deficit = {sp: rat[i] * total - c[sp] for i, sp in enumerate(SPLITS) if sp != "test"}
            sp = max(deficit, key=lambda x: (deficit[x], -SPLITS.index(x)))
            split_of[g] = sp
            c[sp] += len(groups[g])
    for g, sp in split_of.items():
        if g in known_old and known_old[g] != sp:
            if g in comp_split:          # frozen per-path split wins; recorded, never silently rewritten
                notes[f"splits_json_key_disagrees_{known_old[g]}->{sp}"] += 1
                continue
        known.setdefault(g, sp)
    changed = [g for g in known_old if known[g] != known_old[g]]
    assert not changed, f"splits.json keys would change: {changed[:5]}"
    tmp = splits_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(known, indent=0, sort_keys=True))
    os.replace(tmp, splits_file)
    return split_of, notes


def stratum_of(rs: list[L.Record]) -> tuple:
    """Split stratum of a group: the most specific meta.stratum (curate.py) if any, else
    (source, label). Look-alike strata win so every tier reaches val/test."""
    st = [r.meta.get("stratum") for r in rs if r.meta.get("stratum")]
    if st:
        for pref in ("lookalike/strong", "lookalike/near"):
            if pref in st:
                return (pref,)
        return (Counter(st).most_common(1)[0][0],)
    src = Counter(r.source for r in rs).most_common(1)[0][0]
    lab = Counter(r.label for r in rs).most_common(1)[0][0]
    return (src, lab)


def assign_splits(recs: list[L.Record], canon: dict[str, str], splits_file: Path,
                  ratios: tuple[float, float, float], seed: int,
                  small_ratios: tuple[float, float, float] | None = None, small_groups: int = 0) -> dict[str, str]:
    known: dict[str, str] = json.loads(splits_file.read_text()) if splits_file.exists() else {}
    groups: dict[str, list[L.Record]] = defaultdict(list)
    for r in recs:
        groups[canon[r.group_key]].append(r)
    # forced splits (dataset-provided test sets etc.), strongest wins
    rank = {"test": 3, "val": 2, "train": 1}
    for g, rs in groups.items():
        forced = [r.split for r in rs if r.split]
        if forced:
            known[g] = max(forced, key=rank.get)
    # stratified greedy fill for new groups
    strat_counts: dict[tuple, Counter] = defaultdict(Counter)
    new_by_strat: dict[tuple, list[str]] = defaultdict(list)
    for g, rs in groups.items():
        s = stratum_of(rs)
        if g in known:
            strat_counts[s][known[g]] += len(rs)
        else:
            new_by_strat[s].append(g)
    for s, gs in new_by_strat.items():
        n_groups = len(gs) + len({g for g in groups if g in known and stratum_of(groups[g]) == s})
        rat = small_ratios if (small_ratios and n_groups < small_groups) else ratios
        rng = random.Random(f"{seed}:{s}")
        gs.sort()
        rng.shuffle(gs)
        gs.sort(key=lambda g: -len(groups[g]))     # big groups first, stable for ties
        c = strat_counts[s]
        for g in gs:
            total = sum(c.values()) + len(groups[g])
            deficit = {sp: rat[i] * total - c[sp] for i, sp in enumerate(SPLITS)}
            sp = max(SPLITS, key=lambda x: (deficit[x], -SPLITS.index(x)))
            known[g] = sp
            c[sp] += len(groups[g])
    splits_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = splits_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(known, indent=0, sort_keys=True))
    os.replace(tmp, splits_file)
    return known


def subsample_groups(recs: list[L.Record], canon, max_per_group: int, seed: int) -> list[L.Record]:
    """Keep at most N records per group, evenly spread (NVR events produce many near-dups)."""
    if max_per_group <= 0:
        return recs
    groups = defaultdict(list)
    for r in recs:
        groups[canon[r.group_key]].append(r)
    out = []
    for g, rs in groups.items():
        rs.sort(key=lambda r: (r.t if r.t is not None else 0.0, r.path))
        if len(rs) > max_per_group:
            step = len(rs) / max_per_group
            rs = [rs[int(i * step)] for i in range(max_per_group)]
        out.extend(rs)
    return out


def flags(r: L.Record) -> set[str]:
    return {f for f in (r.review or "").split(",") if f}


def uid(r: L.Record) -> str:
    stem = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in Path(r.path).stem)[:40]
    return f"{hashlib.sha1(str(r.abspath).encode()).hexdigest()[:12]}_{stem}"


def link(src: Path, dst: Path, mode: str):
    if dst.exists() or dst.is_symlink():
        dst.unlink()
    if mode == "hard":
        try:
            os.link(src, dst)
            return
        except OSError:
            pass
    if mode in ("hard", "sym"):
        os.symlink(src, dst)
    else:
        shutil.copy2(src, dst)


# ---------------------------------------------------------------- workers
def _det_job(job):
    r_json, split, out, mode = job
    r = L.Record.from_json(r_json)
    src = r.abspath
    try:
        w, h = L.image_size(src)
    except Exception as e:  # noqa: BLE001
        return ("error", f"{r.path}: {e}")
    name = uid(r)
    ext = src.suffix.lower() if src.suffix.lower() in L.IMAGE_EXTS else ".jpg"
    lines = []
    for b in r.boxes or []:
        x1, y1, x2, y2 = (max(0.0, min(v, lim)) for v, lim in zip(b.xyxy, (w, h, w, h)))
        if x2 - x1 < 2 or y2 - y1 < 2:
            continue
        lines.append(f"{L.det_class(b.label)} {(x1 + x2) / 2 / w:.6f} {(y1 + y2) / 2 / h:.6f} "
                     f"{(x2 - x1) / w:.6f} {(y2 - y1) / h:.6f}")
    link(src, out / "images" / split / f"{name}{ext}", mode)
    (out / "labels" / split / f"{name}.txt").write_text("\n".join(lines) + ("\n" if lines else ""))
    return ("ok", len(lines))


def _crop_job(job):
    r_json, split, out_dir, min_side = job
    r = L.Record.from_json(r_json)
    try:
        img = L.open_image(r.abspath)
    except Exception as e:  # noqa: BLE001
        return [("error", f"{r.path}: {e}")]
    res = []
    for i, b in enumerate(r.boxes or []):
        if r.label == L.EMMA and b.label == L.EMMA:
            cls = "emma"
        elif r.label == L.CAT and b.label == L.CAT:
            cls = "other_cat"          # image has no Emma, so every cat in it is another cat
        else:
            continue
        x1, y1, x2, y2 = b.xyxy
        if min(x2 - x1, y2 - y1) < min_side:
            res.append(("small", None))
            continue
        tiers = r.meta.get("box_tier") or []
        tier = tiers[i] if i < len(tiers) and tiers[i] else (r.meta.get("lookalike_tier") if cls == "other_cat" else None)
        clip = (r.meta.get("box_clip") or [None] * (i + 1))[i] if i < len(r.meta.get("box_clip") or []) else None
        c = crop_box(img, b.xyxy)
        c.thumbnail((CROP_SAVE, CROP_SAVE))
        p = Path(out_dir) / split / cls / f"{uid(r)}_{i}.jpg"
        c.save(p, quality=92)
        res.append(("ok", {"path": L.rel_to_data(p), "label": cls, "split": split, "group": None,
                           "source": r.source, "src_path": r.path, "xyxy": b.xyxy, "conf": b.conf,
                           "lookalike": (tier in ("strong", "near")) if tier else r.lookalike,
                           "lookalike_tier": tier if cls == "other_cat" else None,
                           "different": bool(clip and clip.get("different")) if cls == "other_cat" else None,
                           "clip_coat": (r.meta.get("box_coat") or [None] * (i + 1))[i] if i < len(r.meta.get("box_coat") or []) else None,
                           "breed": r.breed, "coat": r.coat, "kind": r.kind,
                           "kitten": r.meta.get("kitten"), "ir": r.meta.get("ir"), "camera": r.meta.get("camera"),
                           "stratum": r.meta.get("stratum"), "short_side": round(min(x2 - x1, y2 - y1), 1),
                           "lookalike_tier_v1": r.meta.get("lookalike_tier_v1") if cls == "other_cat" else None,
                           "fluffy_light": bool(clip and clip.get("fluffy_light")) if cls == "other_cat" else None,
                           "mono_p": clip.get("mono_p") if (clip and cls == "other_cat") else None,
                           "promoted": bool(r.meta.get("promoted")) or None,
                           "v2_new": bool(r.meta.get("v2_new")) or None}))
    return res


# ---------------------------------------------------------------- main
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", default="v1", help="output: data/datasets/<name>")
    ap.add_argument("--manifests", nargs="*", help="explicit manifest list (default: see above)")
    ap.add_argument("--ratios", default="0.8,0.1,0.1", help="train,val,test fractions for NEW groups")
    ap.add_argument("--splits-file", default=str(L.DATA_ROOT / "datasets" / "splits.json"),
                    help="sticky group->split map shared by all dataset versions")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--small-ratios", default="0.6,0.2,0.2",
                    help="train,val,test fractions for strata with fewer than --small-groups groups")
    ap.add_argument("--small-groups", type=int, default=60)
    ap.add_argument("--summary", action=argparse.BooleanOptionalAction, default=True,
                    help="write SUMMARY.md + per-bucket contact sheets under data/review/<name>/")
    ap.add_argument("--max-per-group", type=int, default=40, help="cap records per group (0 = no cap)")
    ap.add_argument("--max-per-source", type=int, default=0, help="cap records per source per split (0 = no cap)")
    ap.add_argument("--max-bg-frac", type=float, default=0.15, help="max background share of det images")
    ap.add_argument("--det-exclude", default=DET_EXCLUDE, help="review flags that keep a record out of det")
    ap.add_argument("--id-exclude", default=ID_EXCLUDE, help="review flags that keep a record out of id crops")
    ap.add_argument("--min-crop", type=int, default=48, help="min box side (px) for identity crops")
    ap.add_argument("--lookalike-rules", help="JSON with breeds/coats counted as Emma look-alikes")
    ap.add_argument("--link", choices=("hard", "sym", "copy"), default="hard", help="how det images are placed")
    ap.add_argument("--no-det", action="store_true")
    ap.add_argument("--no-id", action="store_true")
    ap.add_argument("--workers", type=int, default=min(24, os.cpu_count() or 4))
    ap.add_argument("--freeze-from", default=None,
                    help="dataset dir (e.g. data/datasets/v1) whose per-record splits are kept; new groups -> train/val only")
    ap.add_argument("--extra-split", default="test_v2_extra",
                    help="with --freeze-from: records with meta.holdout == this go to an extra held-out split")
    a = ap.parse_args(argv)
    ratios = tuple(float(x) for x in a.ratios.split(","))
    assert len(ratios) == 3 and abs(sum(ratios) - 1) < 1e-6, "ratios must be 3 numbers summing to 1"

    recs, notes = load_records([Path(m) for m in a.manifests] if a.manifests else None)
    stats: dict = {"loaded": len(recs), "notes": dict(notes)}
    vids = [r for r in recs if r.kind == "video"]
    recs = [r for r in recs if r.kind != "video"]
    stats["skipped_video_records"] = len(vids)
    stats["lookalike_from_rules"] = apply_lookalike_rules(recs, a.lookalike_rules)
    missing = [r for r in recs if not r.abspath.exists()]
    recs = [r for r in recs if r.abspath.exists()]
    stats["missing_files"] = len(missing)

    small = tuple(float(x) for x in a.small_ratios.split(",")) if a.small_ratios else None
    frozen: dict[str, str] = {}
    all_splits = SPLITS
    if a.freeze_from:
        for sp in SPLITS:
            for r in L.iter_manifest(Path(a.freeze_from) / "manifests" / f"{sp}.jsonl"):
                frozen[r.path] = sp
        canon, comp_split, blocked = merge_groups_frozen(recs, frozen)
        stats["frozen_records"] = len(frozen)
        stats["dup_links_blocked_across_frozen_splits"] = blocked
        split_of, snotes = assign_splits_frozen(recs, canon, comp_split, frozen, Path(a.splits_file), ratios, a.seed,
                                               a.extra_split, small, a.small_groups)
        stats["split_notes"] = dict(snotes)
        all_splits = SPLITS + (a.extra_split,)
    else:
        canon = merge_groups(recs)
        split_of = assign_splits(recs, canon, Path(a.splits_file), ratios, a.seed, small, a.small_groups)
    stats["groups"] = len(set(canon.values()))
    stats["groups_merged_by_dup"] = len(canon) - len(set(canon.values()))
    recs = subsample_groups(recs, canon, a.max_per_group, a.seed)
    by_split: dict[str, list[L.Record]] = defaultdict(list)
    dropped_new_in_test = []
    for r in recs:
        sp = split_of[canon[r.group_key]]
        if a.freeze_from and sp == "test" and frozen.get(r.path) != "test":
            dropped_new_in_test.append(r.path)      # new record joined a frozen test group: keep test frozen
            continue
        if a.freeze_from and r.path in frozen and frozen[r.path] != sp:
            raise ValueError(f"{r.path}: frozen split {frozen[r.path]} but assigned {sp}")
        if a.freeze_from and sp == a.extra_split and r.meta.get("holdout") != a.extra_split:
            dropped_new_in_test.append(r.path)      # linked to a held-out record without being one
            continue
        r.split = sp if sp in SPLITS else None      # labels.validate only knows train/val/test; meta.holdout marks the pool
        r.group = canon[r.group_key]
        by_split[sp].append(r)
    stats["new_records_dropped_frozen_test_or_extra_groups"] = len(dropped_new_in_test)
    if a.freeze_from:
        miss = Counter(sp for p, sp in frozen.items() if p not in {r.path for rs in by_split.values() for r in rs})
        stats["frozen_records_missing_in_this_build"] = dict(miss)
    if a.max_per_source > 0:
        rng = random.Random(a.seed)
        for sp, rs in by_split.items():
            per = defaultdict(list)
            for r in rs:
                per[r.source].append(r)
            keep = []
            for src, xs in per.items():
                xs.sort(key=lambda r: r.path)
                rng.shuffle(xs)
                keep += xs[:a.max_per_source]
            by_split[sp] = keep

    out = L.DATA_ROOT / "datasets" / a.name
    (out / "manifests").mkdir(parents=True, exist_ok=True)
    for sp in all_splits:
        L.write_manifest(out / "manifests" / f"{sp}.jsonl", sorted(by_split[sp], key=lambda r: r.path))
    stats["records_per_split"] = {sp: dict(Counter(r.label for r in by_split[sp])) for sp in all_splits}
    stats["groups_per_split"] = {sp: len({r.group for r in by_split[sp]}) for sp in all_splits}

    pool = ProcessPoolExecutor(a.workers)
    # ---- (a) detection
    if not a.no_det:
        det = out / "det"
        if det.exists():
            shutil.rmtree(det)
        dex = set(a.det_exclude.split(",")) - {""}
        dstats = {}
        for sp in all_splits:
            (det / "images" / sp).mkdir(parents=True, exist_ok=True)
            (det / "labels" / sp).mkdir(parents=True, exist_ok=True)
            why = Counter()
            pos, bg = [], []
            for r in by_split[sp]:
                if r.boxes is None and r.label != L.BACKGROUND:
                    why["unboxed"] += 1
                elif flags(r) & dex:
                    why["review:" + ",".join(sorted(flags(r) & dex))] += 1
                elif r.label == L.BACKGROUND or not r.boxes:
                    if r.label == L.BACKGROUND:
                        bg.append(r)
                    else:
                        why["labelled_but_no_boxes"] += 1
                else:
                    pos.append(r)
            max_bg = int(a.max_bg_frac / max(1e-6, 1 - a.max_bg_frac) * len(pos))
            if len(bg) > max_bg:
                bg.sort(key=lambda r: r.path)
                random.Random(a.seed).shuffle(bg)
                # hard negatives (meta.hardneg; det_v1 fired first) are the last to be capped
                bg.sort(key=lambda r: (0 if r.meta.get("det_v1_fired") else 1 if r.meta.get("hardneg") else 2))
                why["background_capped"] += len(bg) - max_bg
                bg = bg[:max_bg]
            bg_kinds = dict(Counter(r.meta.get("hardneg") or r.source for r in bg))
            jobs = [(r.to_json(), sp, det, a.link) for r in pos + bg]
            res = list(pool.map(_det_job, jobs, chunksize=64))
            errs = [x[1] for x in res if x[0] == "error"]
            for e in errs[:5]:
                print(f"[build] det error {e}", file=sys.stderr)
            boxes = Counter(L.det_class(b.label) for r in pos for b in r.boxes)
            dstats[sp] = {"images": len(res) - len(errs), "positives": len(pos), "background": len(bg), "background_kinds": bg_kinds,
                          "errors": len(errs), "boxes": {L.DET_NAMES[k]: v for k, v in sorted(boxes.items())},
                          "excluded": dict(why)}
        extra_line = f"{a.extra_split}: images/{a.extra_split}\n" if a.extra_split in all_splits and all_splits != SPLITS else ""
        (det / "data.yaml").write_text(
            f"# generated by emmanet.build_dataset\npath: {det}\ntrain: images/train\nval: images/val\n"
            f"test: images/test\n{extra_line}names:\n  0: animal\n  1: cat\n")
        stats["det"] = dstats

    # ---- (b) identity crops
    if not a.no_id:
        idd = out / "id"
        if idd.exists():
            shutil.rmtree(idd)
        iex = set(a.id_exclude.split(",")) - {""}
        rows, istats = [], {}
        for sp in all_splits:
            for c in L.ID_NAMES:
                (idd / "crops" / sp / c).mkdir(parents=True, exist_ok=True)
            cand = [r for r in by_split[sp] if r.boxes and r.label in (L.EMMA, L.CAT) and not (flags(r) & iex)]
            jobs = [(r.to_json(), sp, str(idd / "crops"), a.min_crop) for r in cand]
            why = Counter()
            for r, res in zip(cand, pool.map(_crop_job, jobs, chunksize=32)):
                for kind, row in res:
                    why[kind] += 1
                    if kind == "ok":
                        row["group"] = r.group
                        rows.append(row)
            sprows = [x for x in rows if x["split"] == sp]
            istats[sp] = {"crops": dict(Counter(x["label"] for x in sprows)),
                          "lookalike": sum(1 for x in sprows if x["lookalike"]),
                          "groups": dict(Counter(x["label"] for x in {(x["group"], x["label"]): x for x in sprows}.values())),
                          "skipped": {k: v for k, v in why.items() if k != "ok"}}
        with open(idd / "crops.jsonl", "w") as f:
            for x in rows:
                f.write(json.dumps({k: v for k, v in x.items() if v is not None}) + "\n")
        stats["id"] = istats
    pool.shutdown()

    # leakage check: no group in two splits
    seen = defaultdict(set)
    for sp in all_splits:
        for r in by_split[sp]:
            seen[r.group].add(sp)
    stats["leaked_groups"] = sum(1 for v in seen.values() if len(v) > 1)
    (out / "stats.json").write_text(json.dumps(stats, indent=1))
    if a.summary:
        write_summary(out, a.name, by_split, stats, splits=all_splits, freeze_from=a.freeze_from)
    print(json.dumps(stats, indent=1))
    return 0 if stats["leaked_groups"] == 0 else 2




# ---------------------------------------------------------------- SUMMARY.md + per-bucket sheets
def _bucket(row: dict) -> str:
    """Identity-crop evaluation bucket."""
    if row["label"] == "emma":
        st = row.get("stratum") or ""
        if row.get("kitten"):
            return "emma/kitten"
        if st == "protect/tapo":
            return "emma/tapo"
        if st.startswith("protect/indoor"):
            return "emma/indoor_ir" if row.get("ir") else "emma/indoor_day"
        return "emma/adult_photo"
    t = row.get("lookalike_tier") or ("near" if row.get("lookalike") else "other")
    if t == "other":
        t = "other_different" if row.get("different") else "other"
    return f"other_cat/{t}" + ("/nvr" if str(row.get("source", "")).startswith("protect") else "")


def _tile_sheet(paths_caps, out: Path, cols: int = 8, tile: int = 192):
    from PIL import Image, ImageDraw
    n = len(paths_caps)
    if not n:
        return None
    rows = math.ceil(n / cols)
    sh = Image.new("RGB", (cols * tile, rows * (tile + 12)), (30, 30, 30))
    dr = ImageDraw.Draw(sh)
    for i, (p, cap) in enumerate(paths_caps):
        try:
            im = L.open_image(p)
        except Exception:  # noqa: BLE001
            continue
        im.thumbnail((tile, tile))
        x, y = (i % cols) * tile, (i // cols) * (tile + 12)
        sh.paste(im, (x + (tile - im.width) // 2, y + (tile - im.height) // 2))
        dr.text((x + 2, y + tile), str(cap)[:30], fill=(230, 230, 230))
    out.parent.mkdir(parents=True, exist_ok=True)
    sh.save(out, quality=85)
    return out


def write_summary(out: Path, name: str, by_split: dict, stats: dict, per_sheet: int = 48, splits=SPLITS,
                  freeze_from: str | None = None):
    global SPLITS
    _keep = SPLITS
    SPLITS = tuple(splits)
    try:
        _write_summary(out, name, by_split, stats, per_sheet, freeze_from)
    finally:
        SPLITS = _keep


def _write_summary(out: Path, name: str, by_split: dict, stats: dict, per_sheet: int = 48, freeze_from=None):
    rows = []
    cj = out / "id" / "crops.jsonl"
    if cj.exists():
        rows = [json.loads(x) for x in open(cj)]
    md = [f"# dataset {name}", "", "Generated by emmanet.build_dataset; every number is counted from the files it wrote.", ""]
    md += ["## Records per split x source x label x look-alike tier", "",
           "| split | source | label | tier | records | groups |", "|---|---|---|---|---|---|"]
    for sp in SPLITS:
        c, g = Counter(), defaultdict(set)
        for r in by_split[sp]:
            k = (r.source, r.label, r.meta.get("lookalike_tier") or "-")
            c[k] += 1
            g[k].add(r.group)
        for k in sorted(c):
            md.append(f"| {sp} | {k[0]} | {k[1]} | {k[2]} | {c[k]} | {len(g[k])} |")
    md += ["", "## Records per split x stratum", "", "| stratum | train | val | test |", "|---|---|---|---|"]
    st = defaultdict(Counter)
    for sp in SPLITS:
        for r in by_split[sp]:
            st[r.meta.get("stratum") or f"{r.source}/{r.label}"][sp] += 1
    for k in sorted(st):
        md.append(f"| {k} | " + " | ".join(str(st[k][sp]) for sp in SPLITS) + " |")
    if "det" in stats:
        md += ["", "## Detection set", "", "| split | images | positives | background | animal boxes | cat boxes | excluded |",
               "|---|---|---|---|---|---|---|"]
        for sp in SPLITS:
            if sp not in stats["det"]:
                continue
            d = stats["det"][sp]
            md.append(f"| {sp} | {d['images']} | {d['positives']} | {d['background']} | {d['boxes'].get('animal', 0)} | "
                      f"{d['boxes'].get('cat', 0)} | {json.dumps(d['excluded'])} |")
    if rows:
        md += ["", "## Identity crops per split x bucket (x source)", "",
               "| bucket | source | train | val | test | test groups |", "|---|---|---|---|---|---|"]
        cb, tg = defaultdict(Counter), defaultdict(set)
        for x in rows:
            k = (_bucket(x), x["source"])
            cb[k][x["split"]] += 1
            if x["split"] == "test":
                tg[k].add(x["group"])
        for k in sorted(cb):
            md.append(f"| {k[0]} | {k[1]} | " + " | ".join(str(cb[k][sp]) for sp in SPLITS) + f" | {len(tg[k])} |")
        if any(sp not in ("train", "val", "test") for sp in SPLITS):
            md[-len(cb) - 2] = "| bucket | source | " + " | ".join(SPLITS) + " | test groups |"
            md[-len(cb) - 1] = "|" + "---|" * (len(SPLITS) + 3)
        md += ["", "Buckets: emma/{adult_photo,kitten,tapo,indoor_day,indoor_ir}; other_cat/{strong,near} = look-alike tiers "
               "(lookalike=true); other_cat/other_different = CLIP is confident the coat is clearly un-Emma-like; "
               "other_cat/other = remaining non-Emma cats; /nvr = cats from the outdoor NVR cameras.", ""]
        tb = Counter(_bucket(x) for x in rows if x["split"] == "test")
        req = {"emma adult photos": tb["emma/adult_photo"], "emma kitten photos": tb["emma/kitten"],
               "emma Tapo frames": tb["emma/tapo"], "emma night IR frames": tb["emma/indoor_ir"],
               "look-alike strong": tb["other_cat/strong"], "look-alike near": tb["other_cat/near"]}
        md += ["## Test-set requirements", "", "| requirement | test crops | ok |", "|---|---|---|"]
        md += [f"| {k} | {v} | {'yes' if v > 0 else '**NO**'} |" for k, v in req.items()]
        stats["test_requirements"] = req
        rng = random.Random(0)
        rv = L.DATA_ROOT / "review" / name
        if rv.exists():                 # only this function's own sheets: sub-directories (curation) stay
            for old in rv.glob("*.jpg"):
                old.unlink()
        md += ["", "## Contact sheets (random samples per bucket)", ""]
        by_b = defaultdict(list)
        for x in rows:
            by_b[(_bucket(x), x["split"] if x["split"] != "train" and x["split"] != "val" else "trainval")].append(x)
        for (b, part), xs in sorted(by_b.items()):
            xs = sorted(xs, key=lambda x: x["path"])
            rng.shuffle(xs)
            p = rv / f"{b.replace('/', '_')}_{part}.jpg"
            _tile_sheet([(x["path"], f"{x['source'].split('/')[-1]} {x.get('clip_coat') or ''}") for x in xs[:per_sheet]], p)
            md.append(f"- {p.relative_to(L.DATA_ROOT)} ({min(per_sheet, len(xs))} of {len(xs)})")
        if freeze_from:
            # v2: extra sheets for the new material
            for key, sel in (("promoted_emma_trainval", [x for x in rows if x.get("promoted")]),
                             ("v2_new_strong", [x for x in rows if x.get("v2_new") and x.get("lookalike_tier") == "strong"]),
                             ("fluffy_light_trainval", [x for x in rows if x.get("fluffy_light") and x["split"] in ("train", "val")]),
                             ("test_v2_extra_strong", [x for x in rows if x["split"] not in ("train", "val", "test") and x.get("lookalike_tier") == "strong"]),
                             ("test_v2_extra_near", [x for x in rows if x["split"] not in ("train", "val", "test") and x.get("lookalike_tier") == "near"])):
                xs = sorted(sel, key=lambda x: x["path"])
                rng.shuffle(xs)
                p = rv / f"{key}.jpg"
                if xs:
                    _tile_sheet([(x["path"], f"{x['source'].split('/')[-1]} {x.get('clip_coat') or ''}") for x in xs[:per_sheet]], p)
                    md.append(f"- {p.relative_to(L.DATA_ROOT)} ({min(per_sheet, len(xs))} of {len(xs)})")
    md += ["", "## Other stats", "", f"- leaked groups: {stats.get('leaked_groups')}",
           f"- groups merged by duplicate links: {stats.get('groups_merged_by_dup')}",
           f"- loaded records: {stats.get('loaded')}, missing files: {stats.get('missing_files')}", ""]
    if (out / "NOTES.md").exists():          # hand-written notes (what changed, decisions) survive rebuilds
        md += ["", (out / "NOTES.md").read_text()]
    (out / "SUMMARY.md").write_text("\n".join(md))


if __name__ == "__main__":
    sys.exit(main())
