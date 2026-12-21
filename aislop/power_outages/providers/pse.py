"""Puget Sound Energy: GeoJSON FeatureCollection from the outage map."""

import json

from .common import iso_ts, iso_utc, norm_cause, num, outage, report_drift

KEY = "pse"
NAME = "Puget Sound Energy"
DIR = "puget_sound_energy"
URL = "https://www.pse.com/api/sitecore/OutageMap/GetOutagesForAnonymousUser"

# every key seen in the feed so far; anything else gets logged as schema drift.
# Ignored on purpose: IsEPSEnabled (always false so far), Attributes (display strings
# duplicating the fields), bbox, top-level LastUpdated (local time, no year).
# Per-outage LastUpdated is only used to version the feed.
KNOWN_TOP = {"type", "LastUpdated", "features"}
KNOWN_FEATURE = {"type", "geometry", "properties", "bbox"}
KNOWN_PROPS = {"OutageEventId", "StartDateTime", "PlannedStartDateTime", "EstimatedRestoreDateTime",
               "CustomersAffected", "Cause", "Status", "AreaName", "LastUpdated", "Planned",
               "OrderType", "MapCategory", "Latitude", "Longitude", "IsHve", "IsEPSEnabled",
               "Attributes"}
# Attributes' display Name is sometimes localized (Spanish, Chinese) by PSE's cache, so key on RefName
KNOWN_ATTR_REFS = {"StartDate", "Customers impacted", "Status", "Cause", "LastUpdated",
                   "Est. Restoration time", "OutageEventId"}
KNOWN_GEOMS = {"Polygon"}


def check_drift(doc: dict) -> None:
    feature, props, attrs, geoms = set(), set(), set(), set()
    for feat in doc.get("features") or []:
        feature |= set(feat) - KNOWN_FEATURE
        p = feat.get("properties") or {}
        props |= set(p) - KNOWN_PROPS
        attrs |= {a.get("RefName") for a in p.get("Attributes") or []} - KNOWN_ATTR_REFS
        if feat.get("geometry"):
            geoms |= {feat["geometry"].get("type")} - KNOWN_GEOMS
    report_drift("top-level key", set(doc) - KNOWN_TOP)
    report_drift("feature key", feature)
    report_drift("property", props)
    report_drift("attribute RefName", attrs)
    report_drift("geometry", geoms)


def parse(body: bytes) -> tuple[str | None, list[dict]]:
    """Return (newest per-outage LastUpdated as ISO, outages)."""
    doc = json.loads(body)
    # PSE sometimes answers 200 with a bare {}; that is not "zero outages"
    if not isinstance(doc, dict) or not isinstance(doc.get("features"), list):
        raise ValueError(f"no features list in {body[:80]!r}")
    check_drift(doc)
    out, newest = {}, 0
    for feat in doc.get("features") or []:
        p = feat.get("properties") or {}
        eid = p.get("OutageEventId")
        if not eid:
            continue
        newest = max(newest, iso_ts(p.get("LastUpdated")) or 0)
        out[eid] = outage(
            event_id=eid,
            start_at=iso_ts(p.get("StartDateTime")),
            planned_start=iso_ts(p.get("PlannedStartDateTime")),
            area=p.get("AreaName"),
            lat=num(p.get("Latitude")),
            lon=num(p.get("Longitude")),
            planned=int(bool(p.get("Planned"))),
            customers=int(p.get("CustomersAffected") or 0),
            status=p.get("Status"),
            cause=norm_cause(p.get("Cause")),
            order_type=p.get("OrderType"),
            map_category=p.get("MapCategory"),
            etr_at=iso_ts(p.get("EstimatedRestoreDateTime")),
            is_hve=int(bool(p.get("IsHve"))),
            geometry=feat.get("geometry"),
        )
    # the top-level LastUpdated has no year, so the per-outage ISO stamps order versions
    return iso_utc(newest), list(out.values())
