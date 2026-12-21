"""Read-side helpers shared by graph.py and report.py; stdlib only."""

import os
import sqlite3
from collections import defaultdict
from pathlib import Path

DATA_ROOT = Path(os.environ.get("POWER_OUTAGES_DIR", "/mnt/data/erin/power_outages"))
FLAP_GRACE = 30 * 60  # an outage gone for less than this was a feed glitch


def open_ro(provider) -> sqlite3.Connection | None:
    path = DATA_ROOT / provider.DIR / "outages.sqlite"
    if not path.exists():
        return None
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)


def replay(db, since: int = 0):
    """Yield (fetched_at, {event_id: (customers, status, cause)}) per applied poll, oldest first."""
    snap_t = dict(db.execute("SELECT id, fetched_at FROM snapshots"))
    states, by_event = defaultdict(list), defaultdict(list)
    for eid, sid, present, cust, status, cause in db.execute(
            "SELECT event_id, snapshot_id, present, customers, status, cause FROM outage_states "
            "ORDER BY snapshot_id"):
        states[sid].append((eid, present, cust, status, cause))
        by_event[eid].append((sid, present))
    # PSE's feed drops batches of outages for a few minutes; don't count those as restorations
    blips = {(eid, sid) for eid, rows in by_event.items()
             for (sid, present), (nxt, _) in zip(rows, rows[1:])
             if not present and snap_t[nxt] - snap_t[sid] <= FLAP_GRACE}
    active = {}
    for sid, t in db.execute(
            "SELECT id, fetched_at FROM snapshots WHERE error IS NULL AND body_hash IS NOT NULL "
            "ORDER BY id"):
        for eid, present, cust, status, cause in states.get(sid, ()):
            if present:
                active[eid] = (cust, status, cause)
            elif (eid, sid) not in blips:
                active.pop(eid, None)
        if t >= since:
            yield t, active
