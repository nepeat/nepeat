"""Tier taxonomy, class-name mapping and the manifest schema for emmanet.

This file is the contract between the fetchers (data/raw/* -> data/manifests/*.jsonl)
and the pipeline (autolabel / build_dataset / train / eval). Fetchers: conform to
MANIFEST SCHEMA below; 'python -m emmanet.labels validate data/manifests/*.jsonl' checks it.

TIERS (hierarchical, most specific wins):  animal  >  cat  >  emma
    emma        Emma, the owner's cat. Every emma is a cat, every cat an animal.
    cat         any domestic cat that is not (known to be) Emma.
    animal      any non-cat animal (dog, bird, horse, ...).
    background  image-level only: no animal at all (useful hard negatives).

Detector classes (stage 1, YOLO):   0 = animal (non-cat), 1 = cat (incl. Emma)
Identity classes (stage 2, crops):  0 = other_cat, 1 = emma

MANIFEST SCHEMA  (data/manifests/<anything>.jsonl, one JSON object per line, UTF-8)
required:
    path    str   media file. Relative paths are relative to the data root
                  (aislop/emmanet/data, e.g. "raw/emma_pet/img/123.jpg"); absolute
                  paths are accepted. One record per image, frame or video.
    source  str   "emma_pet" | "protect" | "public/<dataset>"  (free text allowed,
                  but keep it stable; it is used in reports and default groups)
    label   str   image-level tier: the MOST SPECIFIC tier visible in the media:
                  "emma" | "cat" | "animal" | "background".
                  "emma" means Emma is visible (other animals may also be);
                  "cat" means at least one cat and Emma is NOT visible (or unknown
                  for public data - public cats are assumed not Emma).
optional:
    kind    str   "image" (default) | "frame" (still extracted from a video) | "video"
    boxes   list  [{"xyxy": [x1, y1, x2, y2], "label": "emma"|"cat"|"animal",
                    "conf": float (omit for human/dataset boxes),
                    "orig": str (original dataset class name, e.g. "dog")}]
                  pixels in the image AS DISPLAYED (EXIF orientation applied,
                  like cv2.imread / PIL exif_transpose), x right / y down,
                  x2>x1, y2>y1.
                  A box is never more specific than the image label; in an
                  "emma" image an unidentified cat box is labelled "cat".
                  If "boxes" is present it must list EVERY animal in the image
                  (exhaustive). If absent the image is unboxed and autolabel.py
                  will propose boxes. "boxes": [] means "verified: no animals".
    box_source str "human" | "dataset" | "auto" (autolabel) - provenance of boxes.
    group   str   split key: records sharing a group always land in the same
                  split (train/val/test). Use event id / clip id / album / video
                  id / burst so near-duplicates never straddle splits.
                  Default when missing: "<source>:<path without extension>".
                  Frames of one video MUST share a group.
    width, height int  image size in pixels (filled by autolabel if missing).
    t       float seconds into the parent video (kind="frame").
    parent  str   path of the parent video (kind="frame").
    sha1    str   content hash (for dedup across sources).
    split   str   "train"|"val"|"test" - force a split (e.g. dataset-provided test).
    review  str   reason this record needs a human look (set by autolabel).
    lookalike bool cat samples only: true if this non-Emma cat looks like Emma
                  (same coat/colour/build). Builds the emma-vs-lookalike
                  evaluation bucket; look-alikes are the most valuable
                  negatives for training. Omit when unknown; build_dataset.py
                  can also derive it from breed/coat via --lookalike-rules.
    breed   str   cat breed when known (e.g. Oxford pets "Maine_Coon"), free text.
    coat    str   coat colour/pattern when known, lower-case free text
                  (e.g. "black", "tabby", "orange tabby", "tuxedo", "calico").
    meta    dict  anything else, ignored by the pipeline.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Iterator

# ---------------------------------------------------------------- paths
PKG_DIR = Path(__file__).resolve().parent
PROJECT_DIR = PKG_DIR.parent
DATA_ROOT = Path(os.environ.get("EMMANET_DATA", PROJECT_DIR / "data")).resolve()
MANIFEST_DIR = DATA_ROOT / "manifests"

# ---------------------------------------------------------------- tiers
EMMA, CAT, ANIMAL, BACKGROUND = "emma", "cat", "animal", "background"
TIERS = (ANIMAL, CAT, EMMA)                  # general -> specific
IMAGE_LABELS = (EMMA, CAT, ANIMAL, BACKGROUND)
BOX_LABELS = (EMMA, CAT, ANIMAL)
SPECIFICITY = {BACKGROUND: 0, ANIMAL: 1, CAT: 2, EMMA: 3}
PARENT = {EMMA: CAT, CAT: ANIMAL, ANIMAL: None}

DET_NAMES = ["animal", "cat"]                # YOLO class ids 0, 1
DET_ID = {name: i for i, name in enumerate(DET_NAMES)}
ID_NAMES = ["other_cat", "emma"]             # identity class ids 0, 1


def det_class(box_label: str) -> int:
    """Tier box label -> YOLO class id (emma boxes train the 'cat' class)."""
    if box_label in (EMMA, CAT):
        return DET_ID["cat"]
    if box_label == ANIMAL:
        return DET_ID["animal"]
    raise ValueError(f"not a box label: {box_label!r}")


def is_a(label: str, tier: str) -> bool:
    """True if 'label' satisfies 'tier' (emma is_a cat is_a animal)."""
    while label is not None:
        if label == tier:
            return True
        label = PARENT.get(label)
    return False


def most_specific(labels: Iterable[str]) -> str:
    best = BACKGROUND
    for lab in labels:
        if SPECIFICITY[lab] > SPECIFICITY[best]:
            best = lab
    return best


def final_tier(det_name: str, emma_prob: float | None, emma_threshold: float) -> str:
    """Combine stage 1 + 2 into the reported label (most specific tier that holds)."""
    if det_name == "cat":
        if emma_prob is not None and emma_prob >= emma_threshold:
            return EMMA
        return CAT
    return ANIMAL


# ---------------------------------------------------------------- class maps
# COCO-80 (ultralytics 0-based ids) animal classes. teddy bear (77) is NOT an animal.
COCO_ANIMALS = {14: "bird", 15: "cat", 16: "dog", 17: "horse", 18: "sheep",
                19: "cow", 20: "elephant", 21: "bear", 22: "zebra", 23: "giraffe"}
COCO_CAT_ID = 15

# Lower-cased class names (COCO, Open Images, LVIS-ish, ImageNet-ish, Oxford pets).
CAT_NAMES = {
    "cat", "cats", "domestic cat", "house cat", "kitten", "tabby", "tabby cat",
    "tiger cat", "persian cat", "siamese cat", "egyptian cat",
    # Oxford-IIIT Pet cat breeds
    "abyssinian", "bengal", "birman", "bombay", "british_shorthair",
    "british shorthair", "egyptian_mau", "egyptian mau", "maine_coon",
    "maine coon", "persian", "ragdoll", "russian_blue", "russian blue",
    "siamese", "sphynx",
}
# Wild felids are animals, not "cat": the cat tier means domestic cat.
ANIMAL_NAMES = {
    "animal", "mammal", "bird", "dog", "puppy", "horse", "sheep", "cow", "cattle",
    "elephant", "bear", "brown bear", "polar bear", "zebra", "giraffe", "pig",
    "goat", "deer", "moose", "fox", "raccoon", "squirrel", "rabbit", "hamster",
    "mouse", "rat", "otter", "skunk", "possum", "opossum", "hedgehog", "bat",
    "monkey", "ape", "gorilla", "chimpanzee", "lion", "tiger", "leopard",
    "cheetah", "jaguar", "lynx", "panda", "red panda", "kangaroo", "koala",
    "camel", "alpaca", "llama", "donkey", "mule", "bull", "ox", "buffalo",
    "bison", "antelope", "rhinoceros", "hippopotamus", "seal", "sea lion",
    "whale", "dolphin", "fish", "goldfish", "shark", "turtle", "tortoise",
    "lizard", "snake", "frog", "toad", "crocodile", "alligator", "insect",
    "butterfly", "bee", "spider", "chicken", "duck", "goose", "swan", "owl",
    "eagle", "parrot", "pigeon", "sparrow", "penguin", "ostrich", "turkey",
    "crow", "raven", "magpie", "hawk", "falcon", "gull", "seagull", "heron",
    "ferret", "guinea pig", "chipmunk", "badger", "wolf", "coyote", "beaver",
}


def map_class_name(name: str) -> str | None:
    """Dataset class name -> 'cat' | 'animal' | None (not an animal / unknown).

    Unknown names return None so callers must decide explicitly; Oxford-IIIT
    dog breeds are not listed, so pass dataset-specific knowledge (e.g. its
    species field) instead of relying on the name there.
    """
    n = name.strip().lower().replace("-", " ")
    if n in CAT_NAMES or n.replace(" ", "_") in CAT_NAMES:
        return CAT
    if n in ANIMAL_NAMES:
        return ANIMAL
    if n.endswith(" cat") and not any(w in n for w in ("wild", "big", "sea", "cat fish", "catfish")):
        return CAT
    return None


# ---------------------------------------------------------------- manifest
@dataclass
class Box:
    xyxy: list[float]
    label: str
    conf: float | None = None
    orig: str | None = None

    def to_json(self) -> dict:
        d: dict[str, Any] = {"xyxy": [round(float(v), 2) for v in self.xyxy], "label": self.label}
        if self.conf is not None:
            d["conf"] = round(float(self.conf), 4)
        if self.orig is not None:
            d["orig"] = self.orig
        return d

    @classmethod
    def from_json(cls, d: dict) -> "Box":
        return cls([float(v) for v in d["xyxy"]], d["label"], d.get("conf"), d.get("orig"))


@dataclass
class Record:
    path: str
    source: str
    label: str
    kind: str = "image"
    boxes: list[Box] | None = None
    box_source: str | None = None
    group: str | None = None
    width: int | None = None
    height: int | None = None
    t: float | None = None
    parent: str | None = None
    sha1: str | None = None
    split: str | None = None
    review: str | None = None
    lookalike: bool | None = None
    breed: str | None = None
    coat: str | None = None
    meta: dict = field(default_factory=dict)

    # -- helpers
    @property
    def abspath(self) -> Path:
        return resolve_path(self.path)

    @property
    def group_key(self) -> str:
        if self.group:
            return self.group
        return f"{self.source}:{os.path.splitext(self.path)[0]}"

    def to_json(self) -> dict:
        d: dict[str, Any] = {"path": self.path, "source": self.source, "label": self.label}
        if self.kind != "image":
            d["kind"] = self.kind
        if self.boxes is not None:
            d["boxes"] = [b.to_json() for b in self.boxes]
        for k in ("box_source", "group", "width", "height", "t", "parent", "sha1", "split", "review",
                  "lookalike", "breed", "coat"):
            v = getattr(self, k)
            if v is not None:
                d[k] = v
        if self.meta:
            d["meta"] = self.meta
        return d

    @classmethod
    def from_json(cls, d: dict) -> "Record":
        known = {"path", "source", "label", "kind", "boxes", "box_source", "group", "width",
                 "height", "t", "parent", "sha1", "split", "review", "meta",
                 "lookalike", "breed", "coat"}
        meta = dict(d.get("meta") or {})
        for k, v in d.items():          # keep unknown keys instead of dropping them
            if k not in known:
                meta.setdefault(k, v)
        boxes = d.get("boxes")
        return cls(
            path=d["path"], source=d["source"], label=d["label"], kind=d.get("kind", "image"),
            boxes=None if boxes is None else [Box.from_json(b) for b in boxes],
            box_source=d.get("box_source"), group=None if d.get("group") is None else str(d["group"]),
            width=d.get("width"), height=d.get("height"), t=d.get("t"), parent=d.get("parent"),
            sha1=d.get("sha1"), split=d.get("split"), review=d.get("review"),
            lookalike=d.get("lookalike"), breed=d.get("breed"), coat=d.get("coat"), meta=meta,
        )


def resolve_path(p: str | os.PathLike) -> Path:
    p = Path(p)
    return p if p.is_absolute() else DATA_ROOT / p


def rel_to_data(p: str | os.PathLike) -> str:
    """Path as stored in manifests: relative to the data root when inside it."""
    p = Path(p).resolve()
    try:
        return str(p.relative_to(DATA_ROOT))
    except ValueError:
        return str(p)


def validate(d: dict) -> list[str]:
    """Return a list of problems with one raw manifest object ([] = ok)."""
    errs = []
    for k in ("path", "source", "label"):
        if not isinstance(d.get(k), str) or not d.get(k):
            errs.append(f"missing/empty {k}")
    if d.get("label") not in IMAGE_LABELS:
        errs.append(f"label {d.get('label')!r} not in {IMAGE_LABELS}")
    if d.get("kind", "image") not in ("image", "frame", "video"):
        errs.append(f"kind {d.get('kind')!r}")
    if d.get("split") not in (None, "train", "val", "test"):
        errs.append(f"split {d.get('split')!r}")
    if d.get("lookalike") not in (None, True, False):
        errs.append(f"lookalike {d.get('lookalike')!r} not a bool")
    if d.get("lookalike") is True and d.get("label") == EMMA:
        errs.append("lookalike=true on an emma record")
    boxes = d.get("boxes")
    if boxes is not None:
        if not isinstance(boxes, list):
            errs.append("boxes not a list")
        else:
            for i, b in enumerate(boxes):
                xy = b.get("xyxy") if isinstance(b, dict) else None
                if not (isinstance(xy, list) and len(xy) == 4 and all(isinstance(v, (int, float)) for v in xy)):
                    errs.append(f"box {i}: bad xyxy {xy!r}")
                elif not (xy[2] > xy[0] and xy[3] > xy[1]):
                    errs.append(f"box {i}: degenerate {xy}")
                if not isinstance(b, dict) or b.get("label") not in BOX_LABELS:
                    errs.append(f"box {i}: label {b.get('label') if isinstance(b, dict) else b!r}")
            # a box may not be MORE specific than the image label (an emma box in a
            # "cat" image is a contradiction). Less specific is fine: an emma
            # image with several unidentified "cat" boxes is legal.
            blabs = [b.get("label") for b in boxes if isinstance(b, dict) and b.get("label") in BOX_LABELS]
            if d.get("label") in IMAGE_LABELS and blabs and \
                    SPECIFICITY[most_specific(blabs)] > SPECIFICITY[d["label"]]:
                errs.append(f"box label {most_specific(blabs)!r} more specific than image label {d['label']!r}")
    return errs


def iter_manifest(path: str | os.PathLike, strict: bool = False) -> Iterator[Record]:
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            try:
                d = json.loads(line)
                errs = validate(d)
                if errs:
                    raise ValueError("; ".join(errs))
                yield Record.from_json(d)
            except Exception as e:  # noqa: BLE001
                msg = f"{path}:{n}: {e}"
                if strict:
                    raise ValueError(msg) from e
                print(f"[labels] skip {msg}", file=sys.stderr)


def read_manifests(paths: Iterable[str | os.PathLike] | None = None, strict: bool = False) -> list[Record]:
    if paths is None:
        paths = sorted(MANIFEST_DIR.glob("*.jsonl"))
    out: list[Record] = []
    for p in paths:
        out.extend(iter_manifest(p, strict=strict))
    return out


def write_manifest(path: str | os.PathLike, records: Iterable[Record]) -> int:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    n = 0
    with open(tmp, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r.to_json(), ensure_ascii=False) + "\n")
            n += 1
    os.replace(tmp, path)
    return n


def stable_hash(s: str) -> int:
    return int.from_bytes(hashlib.sha1(s.encode()).digest()[:8], "big")


def open_image(path: str | os.PathLike):
    """PIL RGB image with EXIF orientation applied (the coordinate frame of all boxes)."""
    from PIL import Image, ImageOps
    im = Image.open(resolve_path(path))
    return ImageOps.exif_transpose(im).convert("RGB")


def image_size(path: str | os.PathLike) -> tuple[int, int]:
    """(width, height) as displayed, reading only the header."""
    from PIL import Image
    with Image.open(resolve_path(path)) as im:
        w, h = im.size
        try:
            if im.getexif().get(0x0112, 1) in (5, 6, 7, 8):
                w, h = h, w
        except Exception:  # noqa: BLE001
            pass
    return w, h


IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff", ".gif", ".heic"}
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".ts"}


def main(argv: list[str] | None = None) -> int:
    import argparse
    from collections import Counter
    ap = argparse.ArgumentParser(prog="python -m emmanet.labels", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("validate", help="check manifests and print per-file counts")
    v.add_argument("manifests", nargs="*", help="default: data/manifests/*.jsonl")
    v.add_argument("--check-files", action="store_true", help="also check that every path exists")
    sub.add_parser("schema", help="print the schema doc")
    a = ap.parse_args(argv)
    if a.cmd == "schema":
        print(__doc__)
        return 0
    paths = a.manifests or sorted(str(p) for p in MANIFEST_DIR.glob("*.jsonl"))
    bad_total = 0
    for p in paths:
        c, kinds, bad, missing, boxed, groups = Counter(), Counter(), 0, 0, 0, set()
        with open(p, encoding="utf-8") as f:
            for n, line in enumerate(f, 1):
                if not line.strip():
                    continue
                try:
                    d = json.loads(line)
                except json.JSONDecodeError as e:
                    bad += 1
                    print(f"{p}:{n}: bad json: {e}")
                    continue
                errs = validate(d)
                if errs:
                    bad += 1
                    if bad <= 10:
                        print(f"{p}:{n}: {'; '.join(errs)}")
                    continue
                r = Record.from_json(d)
                c[r.label] += 1
                kinds[r.kind] += 1
                boxed += r.boxes is not None
                groups.add(r.group_key)
                if a.check_files and not r.abspath.exists():
                    missing += 1
        bad_total += bad
        print(f"{p}: {sum(c.values())} ok, {bad} bad, labels={dict(c)} kinds={dict(kinds)} "
              f"boxed={boxed} groups={len(groups)}" + (f" missing_files={missing}" if a.check_files else ""))
    return 1 if bad_total else 0


if __name__ == "__main__":
    sys.exit(main())
