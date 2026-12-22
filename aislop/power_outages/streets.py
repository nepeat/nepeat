#!/usr/bin/env -S uv run --script --python /usr/bin/python3.14
# /// script
# requires-python = ">=3.14"
# dependencies = ["mapbox-vector-tile>=2.1", "shapely>=2.1", "numpy"]
# ///
"""Build the street-level map files the report loads once someone zooms in.

Side roads and street names for every area that has had an outage, cut into square
files so a viewer downloads only the part they look at. Same source and coordinates
as basemap.py. Output goes to <data root>/streets/ (not committed); the source tiles are cached, so
a rebuild only fetches new ones. Alleys, driveways and parking aisles go in separate "-s" files that load
later still. `--measure` also reports what building outlines would weigh.
"""

import argparse
import gzip
import json
import math
import re
import sqlite3
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import mapbox_vector_tile
import numpy as np
from shapely import get_parts, line_merge, make_valid, set_precision, transform, union_all
from shapely.geometry import box, shape

from basemap import K, SIZE, SOURCE, X0, Y0, deltas, get, merc
from outages import DATA_ROOT
from providers import PROVIDERS

OUT = DATA_ROOT / "streets"
CACHE = Path.home() / ".cache/power-outages-basemap"
ZOOM = 14   # the first level with every street name
CHUNK = 2000  # units per file side, about 12 km
SIDE = {"tertiary", "minor"}
NAMED = SIDE | {"secondary", "primary", "trunk", "motorway"}
ABBR = {"Northeast": "NE", "Northwest": "NW", "Southeast": "SE", "Southwest": "SW", "North": "N", "South": "S",
        "East": "E", "West": "W", "Street": "St", "Avenue": "Ave", "Road": "Rd", "Drive": "Dr", "Place": "Pl",
        "Boulevard": "Blvd", "Court": "Ct", "Lane": "Ln", "Highway": "Hwy", "Parkway": "Pkwy", "Circle": "Cir",
        "Terrace": "Ter"}


def short(name):
    """'Southeast 248th Street' -> 'SE 248th St'; leaves 'East Way' style lone words readable."""
    words = name.split()
    return " ".join(ABBR.get(w, w) for w in words) if len(words) > 2 or re.match(r"\d", words[0]) else (
        " ".join([words[0], *(ABBR.get(w, w) for w in words[1:])]))


def wanted():
    """Tiles that have had an outage, plus their neighbours."""
    n, tiles = 2 ** ZOOM, set()
    for p in PROVIDERS.values():
        path = DATA_ROOT / p.DIR / "outages.sqlite"
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        for lon, lat in db.execute("SELECT DISTINCT lon, lat FROM outages WHERE lat IS NOT NULL"):
            mx, my = merc(lon, lat)
            x, y = int(mx * n), int(my * n)
            tiles |= {(x + i, y + j) for i in (-1, 0, 1) for j in (-1, 0, 1)}
    return sorted(tiles)


def fetch(template, build, x, y):
    path = CACHE / build / f"{ZOOM}-{x}-{y}.pbf"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        body = get(template.format(z=ZOOM, x=x, y=y))
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(body)
        tmp.rename(path)
    return path


def chunk_of(x, y):
    n = 2 ** ZOOM
    return int(((x + 0.5) / n - X0) * K // CHUNK), int(((y + 0.5) / n - Y0) * K // CHUNK)


def lines_of(geoms, tol):
    if not geoms:
        return []
    merged = line_merge(set_precision(union_all(geoms), 1))
    return [g for g in get_parts(merged.simplify(tol)) if g.geom_type == "LineString" and g.length >= 4]


def build(job):
    (cx, cy), tiles, measure = job
    n = 2 ** ZOOM
    roads, names, service, houses = [], defaultdict(list), [], []
    for x, y, path in tiles:
        raw = Path(path).read_bytes()
        layers = mapbox_vector_tile.decode(raw, default_options={"y_coord_down": True}) if raw else {}

        def feats(name):
            layer = layers.get(name, {"features": [], "extent": 4096})
            s = layer["extent"]
            clip = box(0, 0, s, s)  # tiles carry a margin; without this every edge doubles up
            for f in layer["features"]:
                g = shape(f["geometry"]).intersection(clip) if "Line" in f["geometry"]["type"] else shape(f["geometry"])
                if not g.is_empty:
                    yield f["properties"], transform(g, lambda c: ((np.array([x, y]) + c / s) / n - [X0, Y0]) * K)
        for p, g in feats("transportation"):
            if "Line" in g.geom_type and not p.get("ramp"):
                if p.get("class") in SIDE:
                    roads.append(g)
                elif p.get("class") == "service":
                    service.append(g)
        for p, g in feats("transportation_name"):
            if "Line" in g.geom_type and p.get("class") in NAMED and p.get("name"):
                names[short(p["name"])].append(g)
        if measure:
            houses += [g for _, g in feats("building") if "Polygon" in g.geom_type]

    labels = []
    for name, geoms in names.items():
        for line in lines_of(geoms, 1):
            if line.length < 20:
                continue
            count = max(1, round(line.length / 160))
            for i in range(count):
                at = line.length * (i + 0.5) / count
                a, b = line.interpolate(max(0, at - 6)), line.interpolate(min(line.length, at + 6))
                angle = math.degrees(math.atan2(b.y - a.y, b.x - a.x))
                angle = (angle + 90) % 180 - 90  # never upside down
                mid = line.interpolate(at)
                labels.append([name, round(mid.x), round(mid.y), round(angle), round(line.length / count)])
    labels.sort(key=lambda v: -v[4])  # longest stretch first
    out = {"roads": [deltas(g.coords) for g in lines_of(roads, 0.8)], "names": labels}

    def dump(o):
        return json.dumps(o, separators=(",", ":"), ensure_ascii=False).encode()
    body = dump(out)
    lanes = [deltas(g.coords) for g in lines_of(service, 0.8)]
    sizes = {"service": dump(lanes), "side roads": dump(out["roads"]), "street names": dump(labels)}
    if measure:
        sizes["buildings"] = dump([deltas(np.array(q.exterior.coords) * 4) for g in houses for q in get_parts(make_valid(g))
                                   if q.geom_type == "Polygon"])
    if out["roads"] or labels:
        (OUT / f"{cx}-{cy}.json").write_bytes(body)
    if lanes:
        (OUT / f"{cx}-{cy}-s.json").write_bytes(dump({"roads": lanes}))
    return (cx, cy), (bool(out["roads"] or labels), bool(lanes)), {k: (len(v), len(gzip.compress(v))) for k, v in sizes.items()}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--measure", action="store_true", help="also size up building outlines")
    args = ap.parse_args()
    template = json.loads(get(SOURCE))["tiles"][0]
    build_id = template.split("/planet/")[1].split("/")[0]
    tiles = wanted()
    with ThreadPoolExecutor(8) as pool:
        paths = list(pool.map(lambda t: fetch(template, build_id, *t), tiles))
    groups = defaultdict(list)
    for (x, y), path in zip(tiles, paths):
        groups[chunk_of(x, y)].append((x, y, str(path)))
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.json"):
        old.unlink()
    with ProcessPoolExecutor(8) as pool:
        done = list(pool.map(build, [(c, t, args.measure) for c, t in groups.items()]))
    keys = sorted(f"{cx}-{cy}{suffix}" for (cx, cy), used, _ in done for suffix, on in zip(("", "-s"), used) if on)
    (OUT / "index.json").write_text(json.dumps({"chunk": CHUNK, "files": keys}, separators=(",", ":")))
    print(f"{len(tiles)} tiles -> {len(keys)} files in {OUT}")
    for kind in done[0][2]:
        raw = [d[2][kind][0] for d in done]
        gz = sorted(d[2][kind][1] for d in done)
        print(f"{kind:13} total {sum(raw) / 1e6:6.2f} MB raw {sum(gz) / 1e6:6.2f} MB gz | per file gz: "
              f"median {gz[len(gz) // 2] / 1000:.0f} kB, largest {gz[-1] / 1000:.0f} kB")


if __name__ == "__main__":
    main()
