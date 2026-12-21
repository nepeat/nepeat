"""Puget Sound Energy: GeoJSON FeatureCollection from the outage map."""

import json

from .common import iso_ts, norm_cause, num, outage, report_drift

KEY = "pse"
NAME = "Puget Sound Energy"
DIR = "puget_sound_energy"
URL = "https://www.pse.com/api/sitecore/OutageMap/GetOutagesForAnonymousUser"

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


def check_drift(doc: dict) -> None:
    feature, props, attrs, geoms = set(), set(), set(), set()
    for feat in doc.get("features") or []:
        feature |= set(feat) - KNOWN_FEATURE
        p = feat.get("properties") or {}
        props |= set(p) - KNOWN_PROPS
        attrs |= {a.get("Name") for a in p.get("Attributes") or []} - KNOWN_ATTRS
        if feat.get("geometry"):
            geoms |= {feat["geometry"].get("type")} - KNOWN_GEOMS
    report_drift("top-level key", set(doc) - KNOWN_TOP)
    report_drift("feature key", feature)
    report_drift("property", props)
    report_drift("attribute", attrs)
    report_drift("geometry", geoms)


def parse(body: bytes) -> tuple[str | None, list[dict]]:
    """Return (feed LastUpdated, outages)."""
    doc = json.loads(body)
    check_drift(doc)
    out = {}
    for feat in doc.get("features") or []:
        p = feat.get("properties") or {}
        eid = p.get("OutageEventId")
        if not eid:
            continue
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
    return doc.get("LastUpdated"), list(out.values())
