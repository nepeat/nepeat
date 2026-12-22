#!/usr/bin/env -S uv run --script --python /usr/bin/python3.14
# /// script
# requires-python = ">=3.14"
# ///
"""Poll utility outage map feeds and store them in SQLite, one database per provider.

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
from pathlib import Path

import notify
from providers import PROVIDERS

DATA_ROOT = Path(os.environ.get("POWER_OUTAGES_DIR", "/mnt/data/erin/power_outages"))
ZSTD_LEVEL = 19
STALE_GRACE = 10 * 60  # an "older" feed that persists this long is the real one
PARSE_ERRORS = (json.JSONDecodeError, ValueError, KeyError, TypeError, AttributeError)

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
    feed_updated TEXT,                    -- provider's own "last updated" stamp, as given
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
    ended_at      INTEGER,                -- first poll it was missing from; NULL while active
    ref           TEXT                    -- provider's secondary id (SCL "identifier")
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


def db_path(provider) -> Path:
    return DATA_ROOT / provider.DIR / "outages.sqlite"


def connect(provider) -> sqlite3.Connection:
    path = db_path(provider)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=NORMAL")
    db.executescript(SCHEMA)
    # databases created before the ref column existed
    if "ref" not in {r[1] for r in db.execute("PRAGMA table_info(outages)")}:
        db.execute("ALTER TABLE outages ADD COLUMN ref TEXT")
    return db


def fetch(url: str) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) power-outage-watcher",
        "Accept": "application/json",
        "Accept-Encoding": "gzip",
    })
    with urllib.request.urlopen(req, timeout=45) as resp:
        body = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        return resp.status, body


def load_body(db: sqlite3.Connection, h: bytes) -> bytes:
    (data,) = db.execute("SELECT data FROM raw_bodies WHERE hash = ?", (h,)).fetchone()
    return zstd.decompress(data)


def store_body(db: sqlite3.Connection, body: bytes) -> bytes:
    h = hashlib.sha256(body).digest()
    db.execute("INSERT OR IGNORE INTO raw_bodies VALUES (?, ?, ?)",
               (h, len(body), zstd.compress(body, ZSTD_LEVEL)))
    return h


def ingest(db: sqlite3.Connection, provider, fetched_at: int, status: int, body: bytes) -> str:
    db.execute("BEGIN IMMEDIATE")  # so a rebuild can't swap the tables between our reads and writes
    prev = db.execute(
        "SELECT body_hash, n_outages, customers, feed_updated, id FROM snapshots "
        "WHERE body_hash IS NOT NULL AND error IS NULL ORDER BY id DESC LIMIT 1").fetchone()
    h = hashlib.sha256(body).digest()
    if prev and prev[0] == h:
        db.execute("INSERT INTO snapshots (fetched_at, http_status, body_hash, feed_updated, "
                   "n_outages, customers) VALUES (?, ?, ?, ?, ?, ?)",
                   (fetched_at, status, h, prev[3], prev[1], prev[2]))
        return f"unchanged ({prev[1]} outages, {prev[2]} customers)"

    feed_updated, outages = provider.parse(body)
    store_body(db, body)
    customers = sum(o["customers"] for o in outages)
    error = None
    if prev:
        since = db.execute("SELECT MIN(fetched_at) FROM snapshots WHERE id > ? AND error LIKE 'stale:%'",
                           (prev[4],)).fetchone()[0]
        error = stale(feed_updated, prev[3], fetched_at, since)
    snap = db.execute(
        "INSERT INTO snapshots (fetched_at, http_status, error, body_hash, feed_updated, "
        "n_outages, customers) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (fetched_at, status, error, h, feed_updated, len(outages), customers)).lastrowid
    if error:
        return f"skipped {error}"
    return apply(db, snap, fetched_at, outages)


def stale(feed_updated: str | None, last_applied: str | None, now: int, since: int | None) -> str | None:
    """CDN edges sometimes serve an older copy; those must not un-restore outages.

    The stamp is the newest one among listed outages, so it also drops when that outage
    is restored. `since` is when the current run of older bodies began; CDN copies
    clear up within a few minutes, so a longer run is applied.
    """
    if feed_updated and last_applied and feed_updated < last_applied:
        if since is not None and now - since >= STALE_GRACE:
            return None
        return f"stale: feed {feed_updated} older than {last_applied}"
    return None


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
        # compressing is the slow part, so only do it for polygons we haven't stored
        if o["geom_hash"] and not db.execute("SELECT 1 FROM geometries WHERE hash = ?",
                                             (o["geom_hash"],)).fetchone():
            db.execute("INSERT INTO geometries VALUES (?, ?)",
                       (o["geom_hash"], zstd.compress(o["geom_json"], ZSTD_LEVEL)))
        db.execute(
            "INSERT INTO outages (event_id, start_at, planned_start, area, lat, lon, planned, "
            "first_seen, last_seen, ref) VALUES (:event_id, :start_at, :planned_start, :area, "
            ":lat, :lon, :planned, :t, :t, :ref) ON CONFLICT (event_id) DO UPDATE SET "
            "start_at = excluded.start_at, planned_start = excluded.planned_start, "
            "area = excluded.area, lat = excluded.lat, lon = excluded.lon, "
            "planned = excluded.planned, last_seen = excluded.last_seen, ref = excluded.ref, "
            "ended_at = NULL",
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


def cmd_poll(provider, args) -> int:
    db = connect(provider)
    fetched_at = int(time.time())
    try:
        status, body = fetch(provider.URL)
    except Exception as e:
        with db:
            db.execute("INSERT INTO snapshots (fetched_at, http_status, error) VALUES (?, ?, ?)",
                       (fetched_at, getattr(e, "code", None), repr(e)[:500]))
        print(f"{provider.KEY}: fetch failed: {e!r}", file=sys.stderr)
        return 1
    try:
        with db:
            print(f"{provider.KEY}: {ingest(db, provider, fetched_at, status, body)}")
        # every poll, unchanged ones too: the restored alert waits out the flap window
        with db:
            notify.check(db, provider, fetched_at)
    except PARSE_ERRORS as e:
        # keep the body even when the parser chokes so it can be rebuilt later
        with db:
            db.execute("INSERT INTO snapshots (fetched_at, http_status, error, body_hash) "
                       "VALUES (?, ?, ?, ?)", (fetched_at, status, f"parse: {e!r}"[:500],
                                               store_body(db, body)))
        print(f"{provider.KEY}: parse failed: {e!r}", file=sys.stderr)
        return 1
    return 0


DERIVED = ("geometries", "outages", "outage_states")


class Replay:
    """Re-derives the parsed tables in memory from stored bodies, only reading `db`."""

    def __init__(self, db: sqlite3.Connection, provider):
        self.db, self.provider = db, provider
        self.mem = sqlite3.connect(":memory:")
        self.mem.executescript(SCHEMA)
        self.last_id = self.count = 0
        self.fixes = []  # (error, feed_updated, n_outages, customers, id) where the stored row differs
        self.last_hash = self.last = self.since = None

    def catch_up(self) -> int:
        """Replay snapshots newer than the last one seen; returns how many there were."""
        rows = self.db.execute(
            "SELECT id, fetched_at, body_hash, error, feed_updated, n_outages, customers "
            "FROM snapshots WHERE id > ? AND body_hash IS NOT NULL ORDER BY id", (self.last_id,)).fetchall()
        for sid, fetched_at, h, *stored in rows:
            result = self.replay(sid, fetched_at, h, stored)
            if result != stored:
                self.fixes.append((*result, sid))
            self.last_id = sid
        self.count += len(rows)
        return len(rows)

    def replay(self, sid: int, fetched_at: int, h: bytes, stored: list) -> list:
        if h == self.last_hash:  # same body as the one in effect, as in ingest()
            self.since = None
            return [None, *self.last]
        try:
            feed_updated, outages = self.provider.parse(load_body(self.db, h))
        except PARSE_ERRORS as e:
            return [f"parse: {e!r}"[:500], *stored[1:]]
        result = [feed_updated, len(outages), sum(o["customers"] for o in outages)]
        error = stale(feed_updated, self.last[0] if self.last else None, fetched_at, self.since)
        if error:
            self.since = self.since or fetched_at
        else:
            self.since = None
            apply(self.mem, sid, fetched_at, outages)
            self.last_hash, self.last = h, result
        return [error, *result]

    def swap(self) -> None:
        """Replace the derived tables. Call inside a write transaction on `db`."""
        for table in DERIVED:
            cols = [c[1] for c in self.mem.execute(f"PRAGMA table_info({table})")]
            self.db.execute(f"DELETE FROM {table}")
            self.db.executemany(
                f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                self.mem.execute(f"SELECT {', '.join(cols)} FROM {table}"))
        self.db.executemany("UPDATE snapshots SET error = ?, feed_updated = ?, n_outages = ?, "
                            "customers = ? WHERE id = ?", self.fixes)


def cmd_rebuild(provider, args) -> int:
    """Re-derive all parsed tables from the stored raw bodies; safe while polls are running."""
    db = connect(provider)
    replay = Replay(db, provider)
    # the slow part takes no lock; go round again for polls that landed meanwhile
    while replay.catch_up() > 2:
        pass
    with db:
        db.execute("BEGIN IMMEDIATE")
        t = time.monotonic()
        replay.catch_up()
        replay.swap()
    print(f"{provider.KEY}: rebuilt from {replay.count} snapshots, {len(replay.fixes)} corrected; "
          f"polls were held for {time.monotonic() - t:.1f} s")
    return 0


def cmd_dump(provider, args) -> int:
    """Write the raw body of a snapshot (default: latest) to stdout."""
    db = connect(provider)
    q = "SELECT body_hash FROM snapshots WHERE body_hash IS NOT NULL"
    row = db.execute(q + (" AND id = ?" if args.id else " ORDER BY id DESC LIMIT 1"),
                     (args.id,) if args.id else ()).fetchone()
    if not row:
        print("no such snapshot", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(load_body(db, row[0]))
    return 0


def cmd_stats(provider, args) -> int:
    db = connect(provider)
    print(f"[{provider.NAME}]")
    for label, q in [
        ("snapshots", "SELECT COUNT(*) FROM snapshots"),
        ("failed polls", "SELECT COUNT(*) FROM snapshots WHERE error IS NOT NULL "
                         "AND error NOT LIKE 'stale:%'"),
        ("stale bodies", "SELECT COUNT(*) FROM snapshots WHERE error LIKE 'stale:%'"),
        ("distinct bodies", "SELECT COUNT(*) FROM raw_bodies"),
        ("raw bytes", "SELECT SUM(size) FROM raw_bodies"),
        ("stored raw bytes", "SELECT SUM(LENGTH(data)) FROM raw_bodies"),
        ("outages seen", "SELECT COUNT(*) FROM outages"),
        ("outages active", "SELECT COUNT(*) FROM outages WHERE ended_at IS NULL"),
        ("state rows", "SELECT COUNT(*) FROM outage_states"),
        ("geometries", "SELECT COUNT(*) FROM geometries"),
    ]:
        print(f"{label:>18}: {db.execute(q).fetchone()[0]}")
    print(f"{'db file bytes':>18}: {db_path(provider).stat().st_size}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, fn, help_ in [("poll", cmd_poll, "fetch once and store"),
                            ("rebuild", cmd_rebuild, "reparse every raw body into fresh tables"),
                            ("dump", cmd_dump, "print a stored raw body"),
                            ("stats", cmd_stats, "storage summary")]:
        p = sub.add_parser(name, help=help_)
        # dump writes one body, so it takes exactly one provider
        p.add_argument("provider", choices=sorted(PROVIDERS),
                       nargs=None if name == "dump" else "*")
        if name == "dump":
            p.add_argument("id", nargs="?", type=int)
        p.set_defaults(fn=fn)
    args = ap.parse_args()
    keys = [args.provider] if isinstance(args.provider, str) else args.provider or sorted(PROVIDERS)
    rc = 0
    for key in keys:
        rc |= args.fn(PROVIDERS[key], args)
    return rc


if __name__ == "__main__":
    sys.exit(main())
