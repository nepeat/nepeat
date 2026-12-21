#!/usr/bin/env -S uv run --script --python /usr/bin/python3.14
# /// script
# requires-python = ">=3.14"
# ///
"""Poll the PSE outage map feed and store it in SQLite.

Raw bodies are kept zstd-compressed and content-addressed; parsed outages are
stored as change-only state rows so unchanged polls cost one tiny row.
"""

import argparse
import gzip
import hashlib
import json
import os
import sqlite3
import sys
import time
import urllib.request
from compression import zstd
from datetime import datetime
from pathlib import Path

URL = "https://www.pse.com/api/sitecore/OutageMap/GetOutagesForAnonymousUser"
DATA_DIR = Path(os.environ.get("PSE_DATA_DIR", "/mnt/data/erin/pse_outages"))
DB_PATH = DATA_DIR / "pse_outages.sqlite"
ZSTD_LEVEL = 19

SCHEMA = """
CREATE TABLE IF NOT EXISTS raw_bodies (
    hash BLOB PRIMARY KEY,                -- sha256 of the decompressed body
    size INTEGER NOT NULL,
    data BLOB NOT NULL                    -- standalone zstd frame, decodable on its own
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS snapshots (
    id           INTEGER PRIMARY KEY,
    fetched_at   INTEGER NOT NULL,        -- unix seconds
    http_status  INTEGER,
    error        TEXT,
    body_hash    BLOB REFERENCES raw_bodies,
    feed_updated TEXT,                    -- top-level "LastUpdated", local time, no year
    n_outages    INTEGER,
    customers    INTEGER
);
CREATE INDEX IF NOT EXISTS snapshots_fetched ON snapshots(fetched_at);

CREATE TABLE IF NOT EXISTS geometries (
    hash BLOB PRIMARY KEY,
    data BLOB NOT NULL                    -- zstd of canonical geometry JSON
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS outages (
    event_id      TEXT PRIMARY KEY,
    start_at      INTEGER,
    planned_start INTEGER,
    area          TEXT,
    lat           REAL,
    lon           REAL,
    planned       INTEGER,
    first_seen    INTEGER NOT NULL,
    last_seen     INTEGER NOT NULL,
    ended_at      INTEGER                 -- first poll it was missing from; NULL while active
);

-- one row per change; present=0 marks the outage dropping off the feed
CREATE TABLE IF NOT EXISTS outage_states (
    event_id     TEXT NOT NULL REFERENCES outages,
    snapshot_id  INTEGER NOT NULL REFERENCES snapshots,
    present      INTEGER NOT NULL,
    customers    INTEGER,
    status       TEXT,
    cause        TEXT,
    order_type   TEXT,
    map_category TEXT,
    etr_at       INTEGER,
    is_hve       INTEGER,
    geom_hash    BLOB REFERENCES geometries,
    PRIMARY KEY (event_id, snapshot_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS outage_states_snap ON outage_states(snapshot_id);
"""

STATE_FIELDS = ("customers", "status", "cause", "order_type", "map_category",
                "etr_at", "is_hve", "geom_hash")


def connect(path: Path = DB_PATH) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=NORMAL")
    db.executescript(SCHEMA)
    return db


def fetch() -> tuple[int, bytes]:
    req = urllib.request.Request(URL, headers={
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) pse-outage-watcher",
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
    })
    with urllib.request.urlopen(req, timeout=45) as resp:
        body = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        return resp.status, body


# --- raw body store ---------------------------------------------------------

def load_body(db: sqlite3.Connection, h: bytes) -> bytes:
    (data,) = db.execute("SELECT data FROM raw_bodies WHERE hash = ?", (h,)).fetchone()
    return zstd.decompress(data)


def store_body(db: sqlite3.Connection, body: bytes) -> bytes:
    h = hashlib.sha256(body).digest()
    db.execute("INSERT OR IGNORE INTO raw_bodies VALUES (?, ?, ?)",
               (h, len(body), zstd.compress(body, ZSTD_LEVEL)))
    return h


# --- parser -----------------------------------------------------------------

def ts(s: str | None) -> int | None:
    if not s:
        return None
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())


def num(s) -> float | None:
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


# every key seen in the feed so far; anything else gets logged as schema drift.
# Ignored on purpose: per-outage LastUpdated (bumps every refresh), IsEPSEnabled
# (always false so far), Attributes (display strings duplicating the fields), bbox.
KNOWN_TOP = {"type", "LastUpdated", "features"}
KNOWN_FEATURE = {"type", "geometry", "properties", "bbox"}
KNOWN_PROPS = {"OutageEventId", "StartDateTime", "PlannedStartDateTime", "EstimatedRestoreDateTime",
               "CustomersAffected", "Cause", "Status", "AreaName", "LastUpdated", "Planned",
               "OrderType", "MapCategory", "Latitude", "Longitude", "IsHve", "IsEPSEnabled",
               "Attributes"}
KNOWN_ATTRS = {"Start time", "Customers impacted", "Status", "Cause", "Last update",
               "Est. restoration time", "Outage ID"}
KNOWN_GEOMS = {"Polygon"}


def check_drift(doc: dict) -> list[str]:
    seen = {"top": set(doc) - KNOWN_TOP, "feature": set(), "property": set(),
            "attribute": set(), "geometry": set()}
    for feat in doc.get("features") or []:
        seen["feature"] |= set(feat) - KNOWN_FEATURE
        p = feat.get("properties") or {}
        seen["property"] |= set(p) - KNOWN_PROPS
        seen["attribute"] |= {a.get("Name") for a in p.get("Attributes") or []} - KNOWN_ATTRS
        if feat.get("geometry"):
            seen["geometry"] |= {feat["geometry"].get("type")} - KNOWN_GEOMS
    return [f"unknown {kind}: {k!r}" for kind, keys in seen.items() for k in sorted(keys, key=str)]


def parse(body: bytes) -> tuple[str | None, list[dict]]:
    """Return (feed LastUpdated, outage dicts) from a feed body."""
    doc = json.loads(body)
    for msg in check_drift(doc):
        print(f"schema drift: {msg}", file=sys.stderr)
    out = {}
    for feat in doc.get("features") or []:
        p = feat.get("properties") or {}
        eid = p.get("OutageEventId")
        if not eid:
            continue
        geom = feat.get("geometry")
        geom_json = json.dumps(geom, separators=(",", ":"), sort_keys=True).encode() if geom else None
        out[eid] = {
            "event_id": eid,
            "start_at": ts(p.get("StartDateTime")),
            "planned_start": ts(p.get("PlannedStartDateTime")),
            "area": p.get("AreaName"),
            "lat": num(p.get("Latitude")),
            "lon": num(p.get("Longitude")),
            "planned": int(bool(p.get("Planned"))),
            "customers": int(p.get("CustomersAffected") or 0),
            "status": p.get("Status"),
            # PSE mixes "Under investigation" / "Under Investigation"
            "cause": (p.get("Cause") or "").strip().capitalize() or None,
            "order_type": p.get("OrderType"),
            "map_category": p.get("MapCategory"),
            "etr_at": ts(p.get("EstimatedRestoreDateTime")),
            "is_hve": int(bool(p.get("IsHve"))),
            "geom_json": geom_json,
            "geom_hash": hashlib.sha256(geom_json).digest()[:16] if geom_json else None,
        }
    return doc.get("LastUpdated"), list(out.values())


# --- ingest -----------------------------------------------------------------

def ingest(db: sqlite3.Connection, fetched_at: int, status: int, body: bytes) -> str:
    prev = db.execute(
        "SELECT body_hash, n_outages, customers, feed_updated FROM snapshots "
        "WHERE body_hash IS NOT NULL AND error IS NULL ORDER BY id DESC LIMIT 1").fetchone()
    h = hashlib.sha256(body).digest()
    if prev and prev[0] == h:
        db.execute("INSERT INTO snapshots (fetched_at, http_status, body_hash, feed_updated, "
                   "n_outages, customers) VALUES (?, ?, ?, ?, ?, ?)",
                   (fetched_at, status, h, prev[3], prev[1], prev[2]))
        return f"unchanged ({prev[1]} outages, {prev[2]} customers)"

    feed_updated, outages = parse(body)
    store_body(db, body)
    customers = sum(o["customers"] for o in outages)
    snap = db.execute(
        "INSERT INTO snapshots (fetched_at, http_status, body_hash, feed_updated, n_outages, "
        "customers) VALUES (?, ?, ?, ?, ?, ?)",
        (fetched_at, status, h, feed_updated, len(outages), customers)).lastrowid
    return apply(db, snap, fetched_at, outages)


def apply(db: sqlite3.Connection, snap: int, fetched_at: int, outages: list[dict]) -> str:
    customers = sum(o["customers"] for o in outages)
    # latest state of every outage still considered active
    current = {}
    for row in db.execute(
            f"SELECT s.event_id, {', '.join('s.' + f for f in STATE_FIELDS)} "
            "FROM outages o JOIN outage_states s ON s.event_id = o.event_id "
            "WHERE o.ended_at IS NULL AND s.snapshot_id = ("
            "  SELECT MAX(snapshot_id) FROM outage_states WHERE event_id = o.event_id)"):
        current[row[0]] = row[1:]

    changed = 0
    for o in outages:
        if o["geom_hash"]:
            db.execute("INSERT OR IGNORE INTO geometries VALUES (?, ?)",
                       (o["geom_hash"], zstd.compress(o["geom_json"], ZSTD_LEVEL)))
        db.execute(
            "INSERT INTO outages (event_id, start_at, planned_start, area, lat, lon, planned, "
            "first_seen, last_seen) VALUES (:event_id, :start_at, :planned_start, :area, :lat, "
            ":lon, :planned, :t, :t) ON CONFLICT (event_id) DO UPDATE SET "
            "start_at = excluded.start_at, planned_start = excluded.planned_start, "
            "area = excluded.area, lat = excluded.lat, lon = excluded.lon, "
            "planned = excluded.planned, last_seen = excluded.last_seen, ended_at = NULL",
            {**o, "t": fetched_at})
        state = tuple(o[f] for f in STATE_FIELDS)
        if current.pop(o["event_id"], None) != state:
            db.execute(f"INSERT INTO outage_states VALUES (?, ?, 1, {', '.join('?' * len(state))})",
                       (o["event_id"], snap, *state))
            changed += 1

    # anything left in `current` fell off the feed: restored (or cancelled)
    for eid in current:
        db.execute("INSERT INTO outage_states (event_id, snapshot_id, present) VALUES (?, ?, 0)",
                   (eid, snap))
        db.execute("UPDATE outages SET ended_at = ? WHERE event_id = ?", (fetched_at, eid))

    return (f"{len(outages)} outages, {customers} customers; "
            f"{changed} changed, {len(current)} ended")


def cmd_poll(args) -> int:
    db = connect()
    fetched_at = int(time.time())
    try:
        status, body = fetch()
    except Exception as e:
        with db:
            db.execute("INSERT INTO snapshots (fetched_at, http_status, error) VALUES (?, ?, ?)",
                       (fetched_at, getattr(e, "code", None), repr(e)[:500]))
        print(f"fetch failed: {e!r}", file=sys.stderr)
        return 1
    try:
        with db:
            print(ingest(db, fetched_at, status, body))
    except (json.JSONDecodeError, ValueError, KeyError, TypeError) as e:
        # keep the body even when the parser chokes so it can be reingested later
        with db:
            db.execute("INSERT INTO snapshots (fetched_at, http_status, error, body_hash) "
                       "VALUES (?, ?, ?, ?)", (fetched_at, status, f"parse: {e!r}"[:500],
                                               store_body(db, body)))
        print(f"parse failed: {e!r}", file=sys.stderr)
        return 1
    return 0


def cmd_rebuild(args) -> int:
    """Re-derive all parsed tables from the stored raw bodies."""
    db = connect()
    with db:
        db.execute("DELETE FROM outage_states")
        db.execute("DELETE FROM outages")
        db.execute("DELETE FROM geometries")
        last = None
        rows = db.execute("SELECT id, fetched_at, body_hash FROM snapshots "
                          "WHERE body_hash IS NOT NULL ORDER BY id").fetchall()
        for sid, fetched_at, h in rows:
            try:
                feed_updated, outages = parse(load_body(db, h))
            except (json.JSONDecodeError, ValueError, KeyError, TypeError) as e:
                db.execute("UPDATE snapshots SET error = ? WHERE id = ?", (f"parse: {e!r}"[:500], sid))
                continue
            db.execute("UPDATE snapshots SET error = NULL, feed_updated = ?, n_outages = ?, "
                       "customers = ? WHERE id = ?", (feed_updated, len(outages),
                                                      sum(o["customers"] for o in outages), sid))
            if h != last:
                apply(db, sid, fetched_at, outages)
                last = h
    print(f"rebuilt from {len(rows)} snapshots")
    db.execute("VACUUM")
    return 0


def cmd_dump(args) -> int:
    """Write the raw body of a snapshot (default: latest) to stdout."""
    db = connect()
    q = "SELECT body_hash FROM snapshots WHERE body_hash IS NOT NULL"
    row = db.execute(q + (" AND id = ?" if args.id else " ORDER BY id DESC LIMIT 1"),
                     (args.id,) if args.id else ()).fetchone()
    if not row:
        print("no such snapshot", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(load_body(db, row[0]))
    return 0


def cmd_stats(args) -> int:
    db = connect()
    for label, q in [
        ("snapshots", "SELECT COUNT(*) FROM snapshots"),
        ("failed polls", "SELECT COUNT(*) FROM snapshots WHERE error IS NOT NULL"),
        ("distinct bodies", "SELECT COUNT(*) FROM raw_bodies"),
        ("raw bytes", "SELECT SUM(size) FROM raw_bodies"),
        ("stored raw bytes", "SELECT SUM(LENGTH(data)) FROM raw_bodies"),
        ("outages seen", "SELECT COUNT(*) FROM outages"),
        ("outages active", "SELECT COUNT(*) FROM outages WHERE ended_at IS NULL"),
        ("state rows", "SELECT COUNT(*) FROM outage_states"),
        ("geometries", "SELECT COUNT(*) FROM geometries"),
    ]:
        print(f"{label:>18}: {db.execute(q).fetchone()[0]}")
    print(f"{'db file bytes':>18}: {DB_PATH.stat().st_size}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("poll", help="fetch once and store").set_defaults(fn=cmd_poll)
    d = sub.add_parser("dump", help="print a stored raw body")
    d.add_argument("id", nargs="?", type=int)
    d.set_defaults(fn=cmd_dump)
    sub.add_parser("rebuild", help="reparse every raw body into fresh tables").set_defaults(
        fn=cmd_rebuild)
    sub.add_parser("stats", help="storage summary").set_defaults(fn=cmd_stats)
    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
