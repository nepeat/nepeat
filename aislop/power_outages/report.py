#!/usr/bin/env -S uv run --script --python /usr/bin/python3.14
# /// script
# requires-python = ">=3.14"
# ///
"""Render report_template.html with the current numbers from every provider."""

import argparse
import json
import statistics
import time
from collections import Counter
from pathlib import Path

from analysis import DATA_ROOT, open_ro, replay
from providers import PROVIDERS

TEMPLATE = Path(__file__).with_name("report_template.html")
BASEMAP = Path(__file__).with_name("basemap.json")  # built by basemap.py
STREETS = DATA_ROOT / "streets/index.json"  # built by streets.py; optional
BASEMAP_PLACEHOLDER = "/*__BASEMAP__*/null"
PLACEHOLDER = "/*__REPORT_DATA__*/null"
DURATION_BINS = [0, 2, 4, 6, 8, 10, 12, 16, 20, 24]  # hours; last bin is open-ended


def provider_data(provider) -> dict | None:
    db = open_ro(provider)
    if db is None:
        return None
    series, last, active = [], None, {}
    for t, active in replay(db):
        point = (sum(s[0] for s in active.values()), len(active))
        if point != last:
            series.append([t, *point])
            last = point
    if not series:
        return None
    now_t = db.execute("SELECT MAX(fetched_at) FROM snapshots WHERE error IS NULL").fetchone()[0]
    first_t = series[0][0]
    peak = max(series, key=lambda p: p[1])

    meta = {eid: {"area": area, "lat": lat, "lon": lon, "start": start, "ref": ref}
            for eid, area, lat, lon, start, ref in db.execute(
                "SELECT event_id, area, lat, lon, start_at, ref FROM outages WHERE ended_at IS NULL")}
    unknown = {"area": None, "lat": None, "lon": None, "start": None, "ref": None}
    etr = dict(db.execute(
        "SELECT s.event_id, s.etr_at FROM outage_states s JOIN outages o USING (event_id) "
        "WHERE o.ended_at IS NULL AND s.present = 1 AND s.snapshot_id = "
        "(SELECT MAX(snapshot_id) FROM outage_states WHERE event_id = o.event_id)"))

    def breakdown(key) -> list:
        n, cust = Counter(), Counter()
        for eid, (c, status, cause) in active.items():
            k = {"status": status, "cause": cause, "area": meta.get(eid, unknown)["area"]}[key]
            n[k or "(none)"] += 1
            cust[k or "(none)"] += c
        return [[k, n[k], v] for k, v in cust.most_common()]

    # a utility can revise the start past the end; count those as zero length
    durs = [max(0, end - start) / 3600 for start, end in db.execute(
        "SELECT start_at, ended_at FROM outages WHERE ended_at IS NOT NULL AND start_at IS NOT NULL")]
    hist = [0] * len(DURATION_BINS)
    for d in durs:
        hist[max(i for i, lo in enumerate(DURATION_BINS) if d >= lo)] += 1

    q = lambda sql: db.execute(sql).fetchone()[0]
    return {
        "key": provider.KEY,
        "name": provider.NAME,
        "series": series,
        "now": {"t": now_t, "customers": series[-1][1], "outages": series[-1][2]},
        "first": {"t": first_t, "customers": series[0][1], "outages": series[0][2]},
        "peak": {"t": peak[0], "customers": peak[1]},
        "restored": len(durs),
        "median_hours": round(statistics.median(durs), 1) if durs else None,
        "new_since_first": q(f"SELECT COUNT(*) FROM outages WHERE first_seen > {first_t + 120}"),
        "with_etr": sum(1 for eid in active if etr.get(eid)),
        "status": breakdown("status"),
        "cause": breakdown("cause"),
        "areas": breakdown("area")[:12],
        "durations": {"bins": DURATION_BINS, "counts": hist},
        "points": [[round(m["lon"], 4), round(m["lat"], 4), active[eid][0], eid]
                   for eid, m in meta.items() if eid in active and m["lat"] is not None],
        "outages": all_outages(db),
        "quality": {
            "polls": q("SELECT COUNT(*) FROM snapshots"),
            "failed": q("SELECT COUNT(*) FROM snapshots WHERE error IS NOT NULL "
                        "AND error NOT LIKE 'stale:%'"),
            "stale": q("SELECT COUNT(*) FROM snapshots WHERE error LIKE 'stale:%'"),
            "bodies": q("SELECT COUNT(*) FROM raw_bodies"),
            "raw_bytes": q("SELECT SUM(size) FROM raw_bodies"),
            "stored_bytes": q("SELECT SUM(LENGTH(data)) FROM raw_bodies"),
        },
    }


def status_history(db) -> dict[str, list]:
    """event_id -> [(status, first seen at)] with repeats collapsed.

    The time is None when the status was already showing on the watcher's first poll,
    since it may have started earlier.
    """
    first_poll = db.execute("SELECT MIN(id) FROM snapshots WHERE error IS NULL "
                            "AND body_hash IS NOT NULL").fetchone()[0]
    hist = {}
    for eid, sid, t, status in db.execute(
            "SELECT s.event_id, s.snapshot_id, n.fetched_at, s.status FROM outage_states s "
            "JOIN snapshots n ON n.id = s.snapshot_id WHERE s.present = 1 "
            "ORDER BY s.event_id, s.snapshot_id"):
        h = hist.setdefault(eid, [])
        if not h or h[-1][0] != status:
            h.append((status, None if sid == first_poll else t))
    return hist


def all_outages(db) -> list[tuple]:
    """Every outage ever seen:
    (event_id, id, area, customers, peak, status, cause, start, ended, etr, history)."""
    hist = status_history(db)
    rows = db.execute("""
        WITH last AS (
            SELECT event_id, customers, status, cause, etr_at,
                   ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY snapshot_id DESC) AS rn
            FROM outage_states WHERE present = 1),
        peak AS (SELECT event_id, MAX(customers) AS peak FROM outage_states GROUP BY event_id)
        SELECT o.event_id, COALESCE(o.ref, o.event_id), o.area, l.customers, p.peak, l.status, l.cause,
               o.start_at, o.ended_at, l.etr_at
        FROM outages o JOIN last l ON l.event_id = o.event_id AND l.rn = 1
        JOIN peak p ON p.event_id = o.event_id""").fetchall()
    return [(*r, hist.get(r[0], [])) for r in rows]


def encode_table(providers: list[dict], base: int) -> dict:
    """Merge every provider's outages into one compact table with shared string dictionaries.

    Times are whole minutes relative to `base` (the report time) to keep the JSON small.
    """
    rel = lambda t: None if t is None else round((t - base) / 60)
    dicts = {"area": [], "status": [], "cause": []}
    index = {k: {} for k in dicts}

    def code(kind, value):
        value = value or ""
        if value not in index[kind]:
            index[kind][value] = len(dicts[kind])
            dicts[kind].append(value)
        return index[kind][value]

    rows = []
    for pi, p in enumerate(providers):
        row_of = {}
        for eid, oid, area, cust, peak, status, cause, start, ended, etr, hist in p.pop("outages"):
            row_of[eid] = len(rows)
            rows.append([pi, oid, code("area", area), cust, peak, code("status", status),
                         code("cause", cause), rel(start), rel(ended), rel(etr),
                         [[code("status", st), rel(t)] for st, t in hist]])
        # map dots point at their table row so a click can open the same popover
        p["points"] = [[lon, lat, c, row_of[eid]] for lon, lat, c, eid in p["points"] if eid in row_of]
    return {"base": base, "dict": dicts, "rows": rows}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=DATA_ROOT / "report.html")
    args = ap.parse_args()
    data = {"generated": int(time.time()),
            "providers": [d for p in PROVIDERS.values() if (d := provider_data(p))]}
    data["table"] = encode_table(data["providers"], data["generated"])
    # keep "</script>" inside the JSON from closing the data tag
    blob = json.dumps(data, separators=(",", ":")).replace("</", "<\\/")
    html = TEMPLATE.read_text()
    assert PLACEHOLDER in html, f"{TEMPLATE.name} lost its {PLACEHOLDER} marker"
    assert BASEMAP_PLACEHOLDER in html, f"{TEMPLATE.name} lost its {BASEMAP_PLACEHOLDER} marker"
    basemap = json.loads(BASEMAP.read_text())
    # which street files exist beside the page; the map fetches them once zoomed in
    basemap["streets"] = json.loads(STREETS.read_text()) if STREETS.exists() else None
    html = html.replace(BASEMAP_PLACEHOLDER,
                        json.dumps(basemap, separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/"))
    args.out.write_text(html.replace(PLACEHOLDER, blob))
    print(args.out)


if __name__ == "__main__":
    main()
