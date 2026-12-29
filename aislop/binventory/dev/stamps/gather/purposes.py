"""Settles what each date is for: until when the package is good, when it was made, or that nothing says it.

Usage: purposes.py    reads readings/kinds.jsonl (what a model said on seeing the date with what stands around it) and
                      readings/kinds-third.jsonl (a third look where that is not what the photo's reader said), and
                      writes purposes.jsonl for dev/stamps/purpose.py
"""
import json
import re
import sys
import unicodedata
import zipfile
from collections import Counter
from pathlib import Path

from common import ROOT, rows, save

sys.path.append(str(Path(__file__).resolve().parent.parent))
import captions  # noqa: E402

FIRST = {"best before": "good", "sell by": "good", "produced": "made", "unknown": "open"}
SAID = {"B": "good", "S": "good", "P": "made", "U": "open"}


def plain(text):
    return " ".join(re.sub(r"[^\w ]", " ", unicodedata.normalize("NFKC", text).lower()).split())


WORDS = {kind: {plain(text) for _, text in captions.words(table)} for kind, table in (("good", captions.GOOD), ("made", captions.MADE))}


def kind_of(look):
    """What a model said about a date. It copied the caption too, and where that is a known one, it counts more than what it made of it."""
    if not look:
        return None
    text = plain(look["caption"])
    has = {kind for kind, words in WORDS.items() if any(f" {word} " in f" {text} " if len(word) < 6 else word in text for word in words)}
    return has.pop() if len(has) == 1 else SAID.get(look["said"])


def settle(row, line, said, third, marks):
    """The kind, or None where it is not clear."""
    first, second = FIRST.get(line["means"]), kind_of(said)
    if third:
        votes = [first, SAID.get(said["said"]), SAID.get(third["said"])]
        if votes.count("made") > 1:
            return "made"
        return "good" if votes[2] == "good" else "open" if votes.count("open") > 1 else None
    if marks and len([mark for mark in marks if mark["cls"] == "date"]) == 1:
        # Who made the ExpDate set marked the captions, and knows Korean.
        has = {mark["cls"] for mark in marks} & {"due", "prod"}
        if len(has) == 1:
            return "good" if "due" in has else "made"
    if first == second or not line["is_checked"] or first in (None, "open"):
        return second
    # A caption far off is on the photo but not beside the date.
    return "open" if second == "open" else None


if __name__ == "__main__":
    said = {(k["id"], k["line"]): k for k in rows(ROOT / "readings" / "kinds.jsonl")}
    path = ROOT / "readings" / "kinds-third.jsonl"
    third = {(k["id"], k["line"]): k for k in rows(path)} if path.exists() else {}
    marks = json.loads(zipfile.ZipFile(ROOT / "sources/sets/expdate.zip").read("Products-Real/train/annotations.json"))
    out, count = [], Counter()
    for row in rows(ROOT / "manifest.jsonl"):
        if row.get("copy_of"):
            continue
        found = marks[row["name_in_set"].split("/")[-1]]["ann"] if row["id"].startswith("expdate/train") else []
        for i, line in enumerate(row["lines"]):
            if line["status"] != "accepted":
                continue
            kind = settle(row, line, said.get((row["id"], i)), third.get((row["id"], i)), found)
            count[row["split"], line["means"], kind] += 1
            if kind:
                captions = [[*mark["bbox"], "good" if mark["cls"] == "due" else "made"] for mark in found if mark["cls"] in ("due", "prod")]
                out.append({"id": row["id"], "line": i, "kind": kind, **({"captions": captions} if found else {})})
    save(ROOT / "purposes.jsonl", out)
    for (split, means, kind), number in sorted(count.items(), key=str):
        print(number, split, means, "->", kind)
