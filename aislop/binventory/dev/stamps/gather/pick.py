"""Chooses which of the photos with a date in their text are worth getting, spread over kinds of package, sizes and languages.

Usage: pick.py COUNT [SEED]    reads sources/off/found/*.jsonl and sources/off/meta, writes sources/off/picked.jsonl
"""
import collections
import math
import random
import statistics
import sys
from datetime import datetime, timezone

import duckdb

from common import ROOT, rows, save
from dates import is_clean

HOME = ROOT / "sources" / "off"
# The first that fits is the kind. The shares are of all that is picked, and what a kind cannot fill goes to the others.
KINDS = [
    ("store label", .06, None),
    ("can", .22, r"en:can\b|canned|drink-can|tin\b|conserve|canette|steel|food-can|boite-(de-)?conserve|boite-metal|dose\b|lata\b"),
    ("cap or lid", .14, r"bottle-cap|\blid|couvercle|capsule|bouchon|deckel|crown|en:metal|alumin"),
    ("eggs", .04, r"\begg|oeuf|eier\b"),
    ("jar", .10, r"\bjar|bocal|glas\b|en:glass"),
    ("bottle", .10, r"bottle|bouteille|flasche|botella|flacon"),
    ("carton", .12, r"cardboard|carton|\bbox|brick|tetra|paperboard|karton|etui"),
    ("bag or film", .12, r"bag|sachet|film|pouch|wrapper|beutel|bolsa|tray|barquette|plastic"),
    ("unknown", .10, r""),
]


def tall(shot):
    sizes = [math.dist(c[0], c[3]) for _, c in shot["date_boxes"] if len(c) == 4]
    return statistics.median(sizes) if sizes else 0


def likely(day, uploaded):
    """A date on a package lies between a year before the photo and six years after it."""
    if len(day) == 5:
        return True
    year, month = int(day[:4]), int(day[5:7])
    return -12 <= (year - uploaded.year) * 12 + month - uploaded.month <= 72


def main(count, seed):
    rng = random.Random(seed)
    db = duckdb.connect()
    found = [row for path in sorted((HOME / "found").glob("*.jsonl")) for row in rows(path)]
    for row in found:
        *code, number = row["key"].split("/")[1:]
        row["code"], row["id"] = "".join(code), number
    db.execute("create table wanted(code varchar, id varchar)")
    db.executemany("insert into wanted values (?, ?)", [(r["code"], r["id"]) for r in found]) if len(found) < 5000 else db.execute(
        "insert into wanted select unnest(?), unnest(?)", [[r["code"] for r in found], [r["id"] for r in found]])
    about = {(r[0], r[1]): r[2:] for r in db.execute(f"""
        select w.code, w.id, i.uploaded_t, i.uploader, p.expiration_date, p.packaging || ',' || p.shapes || ',' || p.materials || ',' || p.categories, p.countries, p.name
        from wanted w join '{HOME}/meta/images-*.parquet' i on i.code = w.code and i.imgid = w.id join '{HOME}/meta/products-*.parquet' p on p.code = w.code""").fetchall()}
    import re
    why, kinds = collections.Counter(), collections.defaultdict(list)
    for row in found:
        known = about.get((row["code"], row["id"]))
        if not known or not known[0] or not known[1]:
            why["no author or time"] += 1
            continue
        when, author, typed, packing, countries, name = known
        uploaded = datetime.fromtimestamp(when, timezone.utc)
        if author.startswith("org-"):
            why["from a producer"] += 1
            continue
        dates = [d | {"tall": round(tall(d), 1)} for d in row["dates"] if d["date_boxes"] and is_clean(d["kind"], d["text"]) and any(likely(day, uploaded) for day in d["days"])]
        dates = [d for d in dates if d["tall"] >= 12]
        if not dates:
            why["not likely or too small"] += 1
            continue
        kind = next(k for k, _, pattern in KINDS if (row["code"].startswith("02") if pattern is None else re.search(pattern, packing)))
        share = max(d["tall"] for d in dates) / max(row["w"], row["h"])
        row |= {"dates": dates[:3], "author": author, "uploaded": uploaded.date().isoformat(), "typed": typed, "kind": kind, "countries": countries, "name": name,
                "view": "near" if share > .028 else "middle" if share > .013 else "far"}
        kinds[kind].append(row)
    picked, spare, products, authors = [], [], collections.Counter(), collections.Counter()
    # What an earlier round got is not picked again, and counts for the limits.
    had = rows(HOME / "fetched.jsonl")
    known = {row["id"] for row in had}
    products.update(row["product"] for row in had)
    authors.update(row["author"] for row in had)
    kinds = {kind: [row for row in group if f"off/{row['code']}-{row['id']}" not in known] for kind, group in kinds.items()}

    def take(row):
        # One product and one person must not fill the set.
        if products[row["code"]] >= 2 or authors[row["author"]] >= (count + len(had)) * (.3 if row["author"] == "kiliweb" else .06):
            return False
        products[row["code"]] += 1
        authors[row["author"]] += 1
        picked.append(row)
        return True

    for kind, part, _ in KINDS:
        groups = collections.defaultdict(list)
        for row in kinds.get(kind, []):
            groups[row["view"], row["locale"]].append(row)
        for group in groups.values():
            # Large photos first, but with luck in it, so that small ones are there too.
            group.sort(key=lambda r: rng.random() * (.4 + min(1, r["w"] * r["h"] / 8e6)))
        order, room = list(groups.values()), round(count * part)
        while order and room > 0:
            for group in list(order):
                if not group:
                    order.remove(group)
                elif room > 0 and take(group.pop()):
                    room -= 1
        spare += [row for group in order for row in group]
    rng.shuffle(spare)
    for row in spare:
        if len(picked) >= count:
            break
        if row["kind"] != "store label":
            take(row)
    save(HOME / "picked.jsonl", picked)
    print(len(found), "found;", dict(why))
    for field in ("kind", "view", "locale"):
        print(field, collections.Counter(row[field] for row in picked).most_common(20))


if __name__ == "__main__":
    main(int(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 1)
