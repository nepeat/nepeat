#!/usr/bin/env -S uv run --script --python /usr/bin/python3.14
# /// script
# requires-python = ">=3.14"
# dependencies = ["mapbox-vector-tile>=2.1", "shapely>=2.1", "numpy"]
# ///
"""Build basemap.json, the map background inlined into the report.

The published report can't load map tiles (its security policy blocks other hosts), so
this takes OpenStreetMap vector tiles once and keeps only what the report draws:
water, main roads and place names, merged across tiles and simplified. The output is
committed; run this again only to change the area or the detail.

Coordinates are web mercator scaled to SIZE units across the box, y down. Lines are
delta-encoded: [x0, y0, dx, dy, dx, dy, ...].
"""

import gzip
import json
import math
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mapbox_vector_tile
import numpy as np
from shapely import make_valid, set_precision, transform
from shapely.geometry import LineString, box, shape
from shapely.ops import linemerge, unary_union

OUT = Path(__file__).with_name("basemap.json")
SOURCE = "https://tiles.openfreemap.org/planet"
BOX = (-124.0, 46.55, -119.9, 49.05)  # lon/lat around both service areas
ZOOM = 11
SIZE = 50000  # units across the box; one is about 6 m on the ground
ROADS = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2}  # 1 and 2 are drawn only once zoomed in
PLACES = {"city": 0, "town": 1, "village": 2}


def merc(lon, lat):
    return (lon + 180) / 360, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2


X0, Y0 = merc(BOX[0], BOX[3])
X1, Y1 = merc(BOX[2], BOX[1])
K = SIZE / (X1 - X0)


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "basemap-builder"})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
    return gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body


def tile(template, x, y):
    raw = get(template.format(z=ZOOM, x=x, y=y))
    layers = mapbox_vector_tile.decode(raw, default_options={"y_coord_down": True}) if raw else {}
    n = 2 ** ZOOM

    def feats(name):
        layer = layers.get(name)
        if not layer:
            return
        s = layer["extent"]
        for f in layer["features"]:
            yield f["properties"], transform(
                shape(f["geometry"]), lambda c: ((np.array([x, y]) + c / s) / n - [X0, Y0]) * K)
    return {k: list(feats(k)) for k in ("water", "transportation", "place")}


def deltas(coords):
    out, px, py = [], 0, 0
    for a, b in coords:
        a, b = round(a), round(b)
        if out and (a, b) == (px, py):
            continue
        out += [a - px, b - py]
        px, py = a, b
    return out


def parts(g, kind):
    return [p for p in getattr(g, "geoms", [g]) if p.geom_type == kind]


def main():
    template = json.loads(get(SOURCE))["tiles"][0]
    n = 2 ** ZOOM
    coords = [(x, y) for x in range(int(X0 * n), int(X1 * n) + 1) for y in range(int(Y0 * n), int(Y1 * n) + 1)]
    with ThreadPoolExecutor(6) as pool:
        tiles = list(pool.map(lambda c: tile(template, *c), coords))
    frame = box(0, 0, SIZE, (Y1 - Y0) * K)

    # tiles overlap a little at their edges; the union removes the seams
    water = unary_union([make_valid(g).buffer(0.5) for t in tiles for p, g in t["water"]
                         if g.geom_type.endswith("Polygon") and p.get("class") != "swimming_pool"])
    water = make_valid(water.intersection(frame).simplify(7))
    polys = []
    for poly in parts(water, "Polygon"):
        if poly.area < 6000:  # about 0.2 km²
            continue
        polys.append([deltas(r.coords) for r in (poly.exterior, *poly.interiors)
                      if r is poly.exterior or abs(LineString(r).convex_hull.area) > 5000])

    roads = [[], [], []]
    for level in range(3):
        lines = [g for t in tiles for p, g in t["transportation"]
                 if ROADS.get(p.get("class")) == level and not p.get("ramp") and "LineString" in g.geom_type]
        merged = set_precision(unary_union(lines).intersection(frame), 2)
        merged = linemerge(parts(merged, "LineString"))
        for line in parts(merged.simplify(9 if level < 2 else 6), "LineString"):
            if line.length > (60, 150, 100)[level]:
                roads[level].append(deltas(line.coords))

    places = {}
    for t in tiles:
        for p, g in t["place"]:
            level = PLACES.get(p.get("class"))
            if level is None or g.geom_type != "Point" or not frame.contains(g):
                continue
            name = p.get("name:en") or p.get("name")
            places[name, round(g.x / 200), round(g.y / 200)] = [name, round(g.x), round(g.y), level, p.get("rank", 99)]
    labels = sorted(places.values(), key=lambda v: (v[3], v[4], v[0]))

    out = {"box": [X0, Y0, K], "size": [SIZE, round((Y1 - Y0) * K)],
           "water": polys, "roads": roads, "places": [v[:4] for v in labels]}
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    print(f"{len(tiles)} tiles -> {OUT} ({OUT.stat().st_size / 1000:.0f} kB): {len(polys)} water, "
          f"{'+'.join(str(len(r)) for r in roads)} roads, {len(labels)} places")


if __name__ == "__main__":
    main()
