"""Helpers shared by the provider parsers."""

import hashlib
import json
import sys
from datetime import UTC, datetime

# every parser returns a list of dicts with exactly these keys
OUTAGE_KEYS = ("event_id", "ref", "start_at", "planned_start", "area", "lat", "lon", "planned",
               "customers", "status", "cause", "order_type", "map_category", "etr_at", "is_hve",
               "geom_json", "geom_hash")


def iso_ts(s: str | None) -> int | None:
    if not s:
        return None
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())


def iso_utc(t: int | None) -> str | None:
    """Unix seconds as sortable ISO-8601 UTC; used as each body's feed version."""
    return datetime.fromtimestamp(t, UTC).isoformat() if t else None


def ms_ts(v) -> int | None:
    return int(v) // 1000 if v else None


def num(s) -> float | None:
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def norm_cause(s: str | None) -> str | None:
    # utilities mix "Under investigation" / "Under Investigation"
    return (s or "").strip().capitalize() or None


def geom(g) -> tuple[bytes | None, bytes | None]:
    """Canonical JSON for a geometry and its 16-byte hash."""
    if not g:
        return None, None
    j = json.dumps(g, separators=(",", ":"), sort_keys=True).encode()
    return j, hashlib.sha256(j).digest()[:16]


def outage(geometry=None, **kw) -> dict:
    o = dict.fromkeys(OUTAGE_KEYS)
    o.update(kw)
    o["geom_json"], o["geom_hash"] = geom(geometry)
    return o


def report_drift(kind: str, keys) -> None:
    for k in sorted(keys, key=str):
        print(f"schema drift: unknown {kind}: {k!r}", file=sys.stderr)
