"""Pushover alerts for outages listed in ~/.config/power_outages/watch.

The watch file holds one outage per line: the utility key and the outage ID as shown
in the report (PSE's INC number, SCL's identifier), e.g. `pse INC0000000000`.
Add `critical` as a third word to send changes at Pushover emergency priority, which
repeats until acknowledged. Critical outages also alert on cause (emergency) and on
customer count (normal priority, since it drifts by one or two all the time).
Lines starting with # are ignored. It lives outside the repo because an outage ID
says where someone lives.

Keys come from ~/.config/pushover/env (written by setup-pushover-config).
Alerts never break polling: every failure is logged and swallowed.
"""

import json
import os
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

WATCH_FILE = Path(os.environ.get("POWER_OUTAGES_WATCH",
                                 Path.home() / ".config/power_outages/watch"))
PUSHOVER_ENV = Path(os.environ.get("PUSHOVER_CONFIG_FILE",
                                   Path.home() / ".config/pushover/env"))
REPORT_URL = "https://claude.ai/artifact/1WKqER1DB6rN6xLToD4spB"
FLAP_GRACE = 30 * 60  # matches analysis.FLAP_GRACE: shorter disappearances are feed glitches
TZ = ZoneInfo("America/Los_Angeles")

SCHEMA = """
CREATE TABLE IF NOT EXISTS watch_notified (
    event_id    TEXT PRIMARY KEY,
    status      TEXT,
    etr_at      INTEGER,
    restored_at INTEGER,                  -- set once the restored alert went out
    customers   INTEGER,
    cause       TEXT
) WITHOUT ROWID;
"""
EMERGENCY = 2  # Pushover: repeats every RETRY seconds until acknowledged or EXPIRE passes
RETRY, EXPIRE = 60, 3600


def watched(provider_key: str) -> dict[str, bool]:
    """outage ID -> critical?"""
    try:
        lines = WATCH_FILE.read_text().splitlines()
    except FileNotFoundError:
        return {}
    ids = {}
    for line in lines:
        parts = line.split("#", 1)[0].split()
        if len(parts) in (2, 3) and parts[0].lower() == provider_key:
            ids[parts[1]] = len(parts) == 3 and parts[2].lower() == "critical"
    return ids


def pushover_keys() -> tuple[str, str] | None:
    keys = {"PUSHOVER_USER_KEY": os.environ.get("PUSHOVER_USER_KEY"),
            "PUSHOVER_APP_TOKEN": os.environ.get("PUSHOVER_APP_TOKEN")}
    try:
        for line in PUSHOVER_ENV.read_text().splitlines():
            k, _, v = line.partition("=")
            if k in keys and not keys[k]:
                keys[k] = v.strip()
    except FileNotFoundError:
        pass
    user, token = keys["PUSHOVER_USER_KEY"], keys["PUSHOVER_APP_TOKEN"]
    return (user, token) if user and token else None


def send(title: str, message: str, priority: int = 0) -> bool:
    keys = pushover_keys()
    if not keys:
        print("notify: no Pushover keys; run setup-pushover-config", file=sys.stderr)
        return False
    fields = {"user": keys[0], "token": keys[1], "title": title, "message": message,
              "priority": priority, "url": REPORT_URL, "url_title": "Outage report"}
    if priority == EMERGENCY:
        fields.update(retry=RETRY, expire=EXPIRE)
    data = urllib.parse.urlencode(fields).encode()
    try:
        with urllib.request.urlopen("https://api.pushover.net/1/messages.json", data, timeout=20) as r:
            return json.load(r).get("status") == 1
    except Exception as e:
        print(f"notify: Pushover send failed: {e!r}", file=sys.stderr)
        return False


def fmt(t: int | None) -> str:
    return datetime.fromtimestamp(t, TZ).strftime("%b %-d %-I:%M %p") if t else "none yet"


def check(db: sqlite3.Connection, provider, now: int | None = None) -> None:
    """Alert on status/ETR changes and restoration of watched outages. Call after every poll."""
    try:
        ids = watched(provider.KEY)
        if not ids:
            return
        now = now or int(time.time())
        db.executescript(SCHEMA)
        cols = {r[1] for r in db.execute("PRAGMA table_info(watch_notified)")}
        for c, t in (("customers", "INTEGER"), ("cause", "TEXT")):
            if c not in cols:
                db.execute(f"ALTER TABLE watch_notified ADD COLUMN {c} {t}")
        for eid, ref, area, start, ended in db.execute(
                f"SELECT event_id, ref, area, start_at, ended_at FROM outages "
                f"WHERE event_id IN ({','.join('?' * len(ids))}) OR ref IN ({','.join('?' * len(ids))})",
                (*ids, *ids)).fetchall():
            critical = ids.get(ref, ids.get(eid, False))
            _check_one(db, provider, now, eid, ref or eid, area, start, ended, critical)
    except Exception as e:
        print(f"notify: watch check failed: {e!r}", file=sys.stderr)


def _check_one(db, provider, now, eid, label, area, start, ended, critical=False):
    state = db.execute(
        "SELECT customers, status, cause, etr_at FROM outage_states WHERE event_id = ? AND present = 1 "
        "ORDER BY snapshot_id DESC LIMIT 1", (eid,)).fetchone()
    if not state:
        return
    customers, status, cause, etr = state
    status = status or "Not dispatched"
    seen = db.execute("SELECT status, etr_at, restored_at, customers, cause FROM watch_notified "
                      "WHERE event_id = ?", (eid,)).fetchone()
    title = f"{provider.NAME} {label} ({area or 'unknown area'})"
    hours = f"{(now - start) / 3600:.1f} h" if start else "unknown"

    if ended:
        # wait out the flap window so a feed glitch doesn't announce a restoration
        if now - ended >= FLAP_GRACE and not (seen and seen[2]):
            lasted = f"{(ended - start) / 3600:.1f} h" if start else "unknown"
            if send(f"Restored: {title}", f"Off the outage map at {fmt(ended)} after {lasted}.",
                    EMERGENCY if critical else 1):
                db.execute("INSERT INTO watch_notified (event_id, status, etr_at, restored_at) "
                           "VALUES (?, ?, ?, ?) ON CONFLICT (event_id) "
                           "DO UPDATE SET restored_at = excluded.restored_at",
                           (eid, status, etr, ended))
                db.commit()
        return

    # critical outages also alert on customer count and cause; rows from before those
    # columns existed have no customer count, while a NULL cause alone means "not given yet"
    old_row = seen and seen[3] is None
    unchanged = seen and not seen[2] and (seen[0], seen[1]) == (status, etr) and (
        not critical or old_row or (seen[3], seen[4]) == (customers, cause))
    if unchanged:
        return
    if seen is None:
        head, prio = "Now watching", -1
    elif seen[2]:
        head, prio = "Back out", 1
    elif seen[1] != etr and etr:
        head, prio = "New restore estimate" if seen[1] is None else "Restore estimate changed", 1
    elif seen[1] != etr:
        head, prio = "Restore estimate withdrawn", 0
    elif seen[0] != status:
        head, prio = "Status changed", 0
    elif not old_row and seen[4] != cause:
        head, prio = "Cause updated", 0
    else:
        head, prio = "Customer count changed", 0
    if critical and head not in ("Now watching", "Customer count changed"):
        prio = EMERGENCY
    body = (f"{status} · {customers:,} customers · out {hours}\n"
            f"Est. restore: {fmt(etr)}\nCause: {cause or 'not given'}")
    if seen and seen[0] != status:
        body = f"{seen[0]} → {status}\n" + body
    elif seen and seen[3] is not None and seen[3] != customers:
        body = f"Customers {seen[3]:,} → {customers:,}\n" + body
    if send(f"{head}: {title}", body, prio):
        db.execute("INSERT INTO watch_notified (event_id, status, etr_at, restored_at, customers, cause) "
                   "VALUES (?, ?, ?, NULL, ?, ?) ON CONFLICT (event_id) DO UPDATE SET "
                   "status = excluded.status, etr_at = excluded.etr_at, restored_at = NULL, "
                   "customers = excluded.customers, cause = excluded.cause",
                   (eid, status, etr, customers, cause))
        db.commit()  # a later send that hangs must not undo this and repeat the alert


def send_tests() -> None:
    """One normal and one emergency test alert, so both paths are proven before a real change."""
    ok1 = send("Outage alerts: test", "Normal-priority test from the power outage watcher.", 0)
    ok2 = send("Outage alerts: critical test",
               "Emergency-priority test. It repeats every minute until you acknowledge it.", EMERGENCY)
    print(f"normal test {'sent' if ok1 else 'FAILED'}, critical test {'sent' if ok2 else 'FAILED'}")


if __name__ == "__main__":
    if sys.argv[1:] == ["test"]:
        send_tests()
    else:
        print("usage: notify.py test", file=sys.stderr)
        sys.exit(2)
