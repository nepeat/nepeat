"""Test photos as the app would send them, with the best-by date that is right. None of them is ever trained on.

Usage: tests.py [GROUP...]    writes tests/expdate, tests/off and tests/tune with key.jsonl, for dev/stamps/score.ts
tests/tune is for finding limits and mistakes. The other two are only for the last word. tests/taught has the photos
that the networks learned from, so it says nothing about reading, but shows mistakes in choosing between dates.

"days" is what the printed best-by date can mean: more than one for 03/04/2027 where nothing tells the day from the month.
It is empty for a photo that has no best-by date: one without any date, or with a date of production alone.
"""
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import date

import cv2

from common import ROOT, rows, save

# The app takes no date that is more than ten years away.
FIRST = str(date.today().year - 9)
MONTH_FIRST = {"en:united-states", "en:canada", "en:philippines"}


def make(job):
    photo, name = job
    im = cv2.imread(str(ROOT / photo["file"]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if im.shape[1::-1] != (photo["w"], photo["h"]):
        im = cv2.imread(str(ROOT / photo["file"]))
    scale = min(1, 2500 / max(im.shape))
    if scale < 1:
        im = cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    for quality in (88, 75, 60):
        data = cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, quality])[1]
        if len(data) < 3_000_000:
            break
    (ROOT / "tests" / name).write_bytes(data.tobytes())


def meant(line, photo):
    """The days that a line can mean, without those that cannot be: a package is not photographed years after its date."""
    days = line["days"]
    if photo.get("uploaded") and len(days) > 1:
        now = int(photo["uploaded"][:4]) * 12 + int(photo["uploaded"][5:7])
        near = [day for day in days if -12 <= int(day[:4]) * 12 + int(day[5:7]) - now <= 60]
        days = near or days
    countries = set((photo.get("countries") or "").split(","))
    if len(days) == 2 and countries - {""} and not countries & MONTH_FIRST and days[0][:4] == days[1][:4]:
        # find() names the day first. The list is sorted, so the way it is printed tells which one that is.
        first = (line["date_text"] or "").lstrip("0").split(".")[0].split("/")[0].split("-")[0].split(" ")[0]
        days = [day for day in days if day[8:].lstrip("0") == first] or days
    return days


MEANS = {"good": "best before", "made": "produced", "open": "unknown"}


def purposed(photo, purposes):
    """The photo with what its dates are for as purposes.py settled it, or None if that is open for one of them."""
    lines = []
    for i, line in enumerate(photo["lines"]):
        if line["status"] == "accepted":
            kind = purposes.get((photo["id"], i))
            if not kind:
                return None
            line = {**line, "means": MEANS[kind], "is_checked": True}
        lines.append(line)
    return {**photo, "lines": lines}


def truth(photo):
    """The days of the best-by date, or None if it is not clear which date that is."""
    if photo.get("status") == "counterexample":
        return [] if all(line["is_checked"] for line in photo["lines"]) else None
    lines = [line for line in photo["lines"] if line["status"] in ("accepted", "doubt", "third", "out", "open")]
    if not lines or any(line["status"] != "accepted" or len(line["dates"]) != 1 for line in lines):
        return None
    best = [line for line in lines if line["means"] in ("best before", "sell by")] or [line for line in lines if line["means"] != "produced"]
    if any(line["means"] == "produced" and not line["is_checked"] for line in lines):
        return None
    if not best:
        return []
    # A day without a year, or two lines that say different days.
    if len({tuple(line["days"]) for line in best}) > 1 or any(len(day) < 7 for day in best[0]["days"]):
        return None
    # Beside a date of production the best-by date is the later one, and the strongest reader has said which is which.
    if any(line["days"] != best[0]["days"] and (max(line["days"]) >= max(best[0]["days"]) or not line["is_checked"]) for line in lines) or (len(lines) > len(best) and not best[0]["is_checked"]):
        return None
    return meant(best[0], photo)


if __name__ == "__main__":
    photos, jobs = [p for p in rows(ROOT / "manifest.jsonl") if not p["copy_of"]], []
    purposes = {(date["id"], date["line"]): date["kind"] for date in rows(ROOT / "purposes.jsonl")}
    groups = {"expdate": (("expdate",), "test"), "off": (("off",), "test"), "tune": (("off",), "tune"), "taught": (("off", "expdate"), "train")}
    for group in sys.argv[1:] or ("expdate", "off", "tune"):
        sources, split = groups[group]
        (ROOT / "tests" / group).mkdir(parents=True, exist_ok=True)
        key, unclear = [], 0
        for photo in photos:
            if photo["split"] != split or photo["id"].split("/")[0] not in sources:
                continue
            photo = purposed(photo, purposes)
            days = photo and truth(photo)
            if days is None or any(day < FIRST for day in days):
                unclear += 1
                continue
            name = f"{group}/{photo['id'].split('/')[1]}.jpg"
            key.append({"file": name.split("/")[1], "days": days, "view": photo["view"], "kind": photo.get("kind") or photo["guess"], "print": photo.get("print"),
                        "form": next((line["date_text"] for line in photo["lines"] if line.get("date_text")), None)})
            if not (ROOT / "tests" / name).exists():
                jobs.append((photo, name))
        save(ROOT / "tests" / group / "key.jsonl", key)
        print(group, len(key), "photos,", sum(not row["days"] for row in key), "without a best-by date,", sum(len(row["days"]) > 1 for row in key), "that can mean two days;", unclear, "not clear or too old")
    with ProcessPoolExecutor(8) as pool:
        list(pool.map(make, jobs, chunksize=8))
