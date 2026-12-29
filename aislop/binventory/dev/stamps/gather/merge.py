"""Puts the readings together. A text counts when two readers of different families saw the same date without knowing of each other.

Usage: merge.py    reads sources/all.jsonl and readings/, writes manifest.jsonl, readings/third.jsonl (what needs a third look) and prints the numbers
A reading is a line "cell<TAB>text<TAB>print" in readings/BATCH/READER/NNN.tsv. The text is "-" when there is no date, and "?" stands for a letter that cannot be read.
"""
import collections
import hashlib
import re
import sys
from datetime import date

from common import ROOT, rows, save
from dates import find, fold

PRINTS = {"D": "dots", "P": "printed", "E": "embossed", "T": "thermal", "L": "laser"}
MEANS = {"B": "best before", "P": "produced", "S": "sell by", "U": "unknown", "O": "other"}
KINDS = {"can", "cap or lid", "bottle", "carton", "bag or film", "jar", "eggs", "medicine", "cosmetic", "store label", "other"}
SAME = str.maketrans("OQIL", "0011")


def tidy(text):
    return " ".join(fold(text).replace("·", ".").replace("•", ".").replace("’", "'").replace("–", "-").replace("—", "-").split())


def bare(text):
    return re.sub(r"[\s]", "", text).translate(SAME)


def name_of(text, days):
    """A date without the marks between its parts. "1.2.2021" is 01022021 and "12/2021" is 122021M, so that they are not taken for the same."""
    return re.sub(r"[^0-9A-ZА-Я年月日]", "", re.sub(r"(?<!\d)(\d)(?!\d)", r"0\1", text).translate(SAME)) + ("M" if all(len(day) == 7 for day in days) else "")


def dates_of(text):
    """The dates of a reading with the days that each can mean."""
    if "?" in text:
        text = re.sub(r"\S*\?\S*", " ", text)
    return {name_of(tidy(text)[a:b], days): days for a, b, _, days, _ in find(tidy(text), True)}


def families(who):
    return {reader.split("-")[0] for reader in who} - {"ocr"}


def is_possible(days, uploaded):
    if not uploaded:
        return bool(days)
    now = date.fromisoformat(uploaded)
    return any(len(d) == 5 or -24 <= (int(d[:4]) - now.year) * 12 + int(d[5:7]) - now.month <= 96 for d in days)


def readings():
    """What each reader said of each picture, in the order in which the sheets were given out."""
    said, lost = collections.defaultdict(list), collections.Counter()
    for key in sorted((ROOT / "readings").glob("*/*.key.jsonl")):
        reader = key.name.split(".")[0]
        sheets = {}
        for row in rows(key):
            sheet = row["sheet"]
            if sheet not in sheets:
                path = next((path for path in (key.parent / reader / f"{sheet:0{size}}.tsv" for size in (3, 4)) if path.exists()), key)
                parts = [line.rstrip("\n").split("\t") for line in path.open(encoding="utf-8")] if path != key else []
                # The readers of context.py say what kind of date it is, and not how it was printed.
                is_context = key.parent.name[0] in "chr"
                sheets[sheet] = {int(p[0]): [p[1], "means " + p[2].strip()] if is_context and len(p) > 2 else p[1:] for p in parts if p[0].strip().isdigit() and len(p) > 1}
            if row["cell"] in sheets[sheet]:
                said[row["what"]].append((reader, *sheets[sheet][row["cell"]]))
            else:
                lost[f"{key.parent.name}/{reader}"] += 1
    return said, lost


def judge(line, said, uploaded):
    """Adds the readings to a line, and what follows from them.

    Two readers can misread the same smudged digit in the same way, as 2015 for 2018. So three have to agree: two readers of
    different families and the OCR service or the published label, or else three readers.
    """
    looks = [(reader, tidy(parts[0]), parts[1].strip().upper()[:1] if len(parts) > 1 and not parts[1].startswith("means") else "") for reader, *parts in said]
    means = [(reader.startswith("astra"), parts[1][6:7].upper()) for reader, *parts in said if len(parts) > 1 and parts[1].startswith("means")]
    line["means"] = MEANS.get(max(means, key=lambda each: each[0])[1]) if means else None
    line["is_checked"] = any(is_strong for is_strong, _ in means)
    line["readings"] = {reader: text for reader, text, _ in looks}
    line["print"] = next((PRINTS[p] for _, _, p in looks if p in PRINTS), None)
    votes, meaning = collections.defaultdict(set), {}
    for reader, text, _ in looks:
        for name, days in dates_of(text).items():
            votes[name].add(reader)
            meaning[name] = days
    for name in dates_of(line.get("ocr") or ""):
        votes[name].add("ocr")
    written = collections.Counter(tidy(text)[a:b] for text in [*(text for _, text, _ in looks), line.get("ocr") or ""] for a, b, *_ in find(tidy(text), True))
    # The strongest reader saw the line larger and with its surroundings: with a reader of another family it settles a hard one.
    strong = {reader for reader, _, _ in looks if reader.startswith("astra")}
    good = [name for name, who in votes.items() if len(families(who)) >= 2 and (who & strong if strong else len(who) >= 3) and is_possible(meaning[name], uploaded)]
    # A date that two others saw in its place is a tie, whoever is right.
    if any(len(who) >= 2 for name, who in votes.items() if name not in good):
        good = []
    # Whoever looks again at an accepted line has to see the same date, or the strongest reader decides.
    again = [set(dates_of(text)) for (reader, text, _), (_, *parts) in zip(looks, said) if len(parts) > 1 and parts[1].startswith("means") and reader not in strong]
    if good and not strong and any(not set(good) <= dates for dates in again):
        line["status"] = "doubt"
        return "doubt"
    if good and line["means"] == "other":
        line |= {"status": "other date", "dates": sorted(good), "text": None, "date_text": None, "is_whole": False}
        return "other date"
    if good:
        texts = [text for reader, text, _ in looks if set(good) <= dates_of(text).keys() and "?" not in text]
        known = tidy(line.get("ocr") or "")

        def is_proven(text):
            """Every number of the line, not only the date, was read by all three."""
            rest = tidy(text)
            for a, b, *_ in reversed(find(rest, True)):
                rest = rest[:a] + rest[b:]
            return dates_of(text).keys() == set(good) and (not re.search(r"\d", rest) or bare(text) in bare(known))

        # The whole line is only used where two of them read all of it alike.
        same = next(([a, b] for i, a in enumerate(texts) for b in texts[i + 1:] if bare(a) == bare(b) and is_proven(a)), None)
        line |= {"status": "accepted", "is_whole": bool(same), "text": (known if known in same else same[0]) if same else None,
                 # With the marks as at least two of them wrote them.
                 "date_text": next((text for text, count in written.most_common() if count >= 2 and dates_of(text).keys() == {good[0]}), None) if len(good) == 1 else None,
                 "dates": sorted(good), "days": sorted({day for name in good for day in meaning[name]}), "has_ocr": all("ocr" in votes[name] for name in good)}
        # The box of the date is that of what the OCR service took for it, which can be another number of the same line.
        boxed = next(iter(dates_of(line.get("ocr_date") or "")), "")
        if len(good) > 1 or len(boxed) != len(good[0]) or sum(a != b for a, b in zip(boxed, good[0])) > 2:
            line["date_frame"] = None
        return "accepted"
    line["status"] = "open" if len(families(reader for reader, _, _ in looks)) < 2 else "none" if all(text == "-" for _, text, _ in looks) else "third" if len(looks) < 3 else "out"
    return line["status"]


def ask(line):
    """The families that can settle it: the one that did not say what the label says, or both."""
    label = dates_of(line.get("ocr") or "").keys()
    agrees = {reader.split("-")[0] for reader, text in line["readings"].items() if label and label <= dates_of(text).keys()}
    return sorted({"haiku", "luna"} - agrees) or ["haiku", "luna"]


def has_several(photo):
    return len({tuple(line["days"]) for line in photo["lines"] if line["status"] == "accepted"}) > 1


def split_of(photo):
    """One product in ten is only for testing, and all photos of it are. One in twelve is for setting limits: not trained on either."""
    share = int(hashlib.sha256(photo["product"].encode()).hexdigest(), 16) % 60
    return photo.get("split") or ("test" if share % 10 == 0 else "tune" if share % 12 == 1 else "train")


def main():
    said, lost = readings()
    photos, states, thrown = [], collections.Counter(), collections.Counter()
    same = {row["id"]: row["copy_of"] for row in rows(ROOT / "sources" / "same.jsonl")}
    for photo in rows(ROOT / "sources" / "all.jsonl"):
        photo["copy_of"] = photo["copy_of"] or same.get(photo["id"])
        for line in photo["lines"]:
            if line.get("status") != "accepted" or not line.get("given"):
                states[judge(line, said.get(line["file"], []), photo.get("uploaded"))] += 1
        about = said.get(photo["id"], [])
        if about:
            photo["kind"] = about[-1][1].strip().lower() if about[-1][1].strip().lower() in KINDS else "other"
            flags = about[-1][2].strip().lower() if len(about[-1]) > 2 else ""
            if flags and flags != "-":
                thrown[flags] += 1
                continue
            if len(about[-1]) > 3 and about[-1][3].strip().lower() == "n":
                # A price tag, a contest or the clock of a camera: a date, but not one of the package.
                thrown["not a date of the package"] += 1
                for line in photo["lines"]:
                    line["status"] = "other date" if line["status"] == "accepted" else line["status"]
        # A photo that shows the package of a test photo is neither for training nor for testing.
        photo["split"] = "unused" if photo["id"] in same and not same[photo["id"]] else split_of(photo)
        if any(line["status"] == "accepted" for line in photo["lines"]):
            photo["print"] = next(line["print"] for line in photo["lines"] if line["status"] == "accepted")
        elif all(line["status"] == "none" for line in photo["lines"]):
            photo["status"] = "counterexample"
        photos.append(photo)
    save(ROOT / "manifest.jsonl", photos)
    # What only the strongest reader can settle: a second look that saw something else, or a date that the OCR service did not see.
    save(ROOT / "readings" / "doubt.jsonl", [{"file": line["file"]} for photo in photos if not photo["copy_of"] for line in photo["lines"] if line["status"] == "doubt" or line["status"] == "accepted" and not line["has_ocr"] and not any(r.startswith("astra") for r in line["readings"])])
    # In a test it matters what a date is for, and that a photo without one has none.
    save(ROOT / "readings" / "roles.jsonl", [{"file": line["file"]} for photo in photos if not photo["copy_of"] and photo["split"] in ("test", "tune") for line in photo["lines"]
                                             if not line["is_checked"] and (line["status"] in ("none", "other date") or line["status"] == "accepted" and (line["means"] in ("produced", "other", None) or has_several(photo)))])
    save(ROOT / "readings" / "third.jsonl", [{"file": line["file"], "ask": ask(line)} for photo in photos if not photo["copy_of"] for line in photo["lines"] if line["status"] == "third"])
    print("lines", dict(states))
    print("copies", sum(bool(p["copy_of"]) for p in photos), "thrown away", dict(thrown), "cells without an answer", dict(lost))
    if "--readers" in sys.argv:
        right = collections.defaultdict(collections.Counter)
        for photo in photos:
            for line in photo["lines"]:
                for reader, text in line.get("readings", {}).items():
                    right[reader.split("-")[0]]["same date as accepted" if line["status"] == "accepted" and sorted(dates_of(text)) == line["dates"] else line["status"]] += 1
        for family, counts in right.items():
            print(family, dict(counts))


if __name__ == "__main__":
    main()
