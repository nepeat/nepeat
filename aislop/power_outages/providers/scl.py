"""Seattle City Light: DataCapable/utilisocial JSON list of events."""

import json

from .common import iso_utc, ms_ts, norm_cause, outage, report_drift

KEY = "scl"
NAME = "Seattle City Light"
DIR = "seattle_city_light"
URL = "https://utilisocial.io/datacapable/v2/p/scl/map/events"

# Ignored on purpose: lastUpdatedTime (feed-wide refresh stamp), state (always "WA").
# etrTime and status are omitted on some events rather than null.
KNOWN_EVENT = {"id", "startTime", "lastUpdatedTime", "title", "numPeople", "status", "cause",
               "identifier", "latitude", "longitude", "polygons", "city", "state", "etrTime"}
KNOWN_POLYGON = {"type", "spatialReference", "rings", "hasM", "hasZ"}
KNOWN_POLY_TYPES = {"polygon"}


def check_drift(doc: list) -> None:
    events, poly, ptypes = set(), set(), set()
    for e in doc:
        events |= set(e) - KNOWN_EVENT
        if isinstance(e.get("polygons"), dict):
            poly |= set(e["polygons"]) - KNOWN_POLYGON
            ptypes |= {e["polygons"].get("type")} - KNOWN_POLY_TYPES
    report_drift("event key", events)
    report_drift("polygon key", poly)
    report_drift("polygon type", ptypes)


def parse(body: bytes) -> tuple[str | None, list[dict]]:
    """Return (newest lastUpdatedTime as ISO, outages)."""
    doc = json.loads(body)
    if not isinstance(doc, list):
        raise ValueError(f"expected an event list, got {body[:80]!r}")
    check_drift(doc)
    out, newest = {}, 0
    for e in doc:
        if e.get("id") is None:
            continue
        newest = max(newest, e.get("lastUpdatedTime") or 0)
        eid = str(e["id"])
        out[eid] = outage(
            event_id=eid,
            ref=e.get("identifier"),
            start_at=ms_ts(e.get("startTime")),
            area=e.get("city"),
            lat=e.get("latitude"),
            lon=e.get("longitude"),
            planned=0,
            customers=int(e.get("numPeople") or 0),
            status=e.get("status"),
            cause=norm_cause(e.get("cause")),
            order_type=e.get("title"),
            etr_at=ms_ts(e.get("etrTime")),
            geometry=e.get("polygons"),
        )
    return iso_utc(newest // 1000 if newest else None), list(out.values())
