# power_outages

Polls utility outage map feeds every minute into one SQLite database per
provider and renders graphs next to it.

| key | provider | feed | data dir |
|---|---|---|---|
| `pse` | Puget Sound Energy | `pse.com/api/sitecore/OutageMap/GetOutagesForAnonymousUser` (GeoJSON) | `/mnt/data/erin/power_outages/puget_sound_energy/` |
| `scl` | Seattle City Light | `utilisocial.io/datacapable/v2/p/scl/map/events` (JSON list) | `/mnt/data/erin/power_outages/seattle_city_light/` |

Each data dir holds `outages.sqlite` and `graphs/*.png`.

- `outages.py poll [pse|scl ...]` – fetch once and store (default: all providers)
- `outages.py stats [pse|scl ...]` – storage summary
- `outages.py dump pse|scl [snapshot_id]` – print a stored raw body (latest by default)
- `outages.py rebuild [pse|scl ...]` – wipe the parsed tables and reparse every raw body
- `graph.py [pse|scl ...] [--hours N]` – render PNGs
- `report.py [--out FILE]` – fill `report_template.html` into a self-contained
  `report.html` (default `/mnt/data/erin/power_outages/report.html`) with
  interactive SVG charts; it is also valid as a Claude Artifact page.
  "Power lost vs restored" sums the change in each utility's total per poll, not per
  outage: PSE often swaps outage IDs within one poll, and counting by outage would call
  the same customers both restored and newly out (379k vs 78k lost in the first 50 hours)
- `streets.py [--measure]` – rebuild the street-level map files in
  `<data root>/streets/`: side roads and street names for every area that has had
  an outage, as about 110 square files, plus alleys, driveways and parking aisles in
  matching `-s` files. The map fetches only the ones on screen, `-s` files last. They are not
  committed. After a rebuild, publish all of them beside
  the page under `streets/` together with a fresh report, because the
  report lists which files exist. Republishing only `index.html` keeps them.
  Opened from disk, the report can't fetch them and just shows less detail.
  `--measure` also sizes up building outlines.
- `basemap.py` – rebuild `basemap.json`, the report's map background: shoreline,
  lakes, main roads and place names from OpenStreetMap (via OpenFreeMap vector
  tiles), simplified to about 410 kB. It is committed and inlined because the
  published page can't load map tiles. Rerun only to change the area or detail.
  The map must keep its OpenMapTiles and OpenStreetMap credit.

All are `uv run --script` files pinned to Debian's `/usr/bin/python3.14`
(stdlib `compression.zstd`; nix python can't load the numpy wheels). Only
`graph.py`, `basemap.py` and `streets.py` have dependencies; `analysis.py` holds the replay shared by `graph.py` and `report.py`.
Override the data root with `POWER_OUTAGES_DIR`.

## Adding a provider

Drop a module in `providers/` with `KEY`, `NAME`, `DIR`, `URL` and
`parse(body) -> (feed_updated, [outage dicts])`, build each dict with
`common.outage(...)` (keys in `common.OUTAGE_KEYS`), then register it in
`providers/__init__.py` and enable `power-outages-poll@<key>.timer`.

## Storage

| table | contents |
|---|---|
| `raw_bodies` | every distinct response body, keyed by sha256, each a standalone zstd-19 frame |
| `snapshots` | one row per poll: time, HTTP status/error, body hash, totals |
| `outages` | one row per event id: start, area, lat/lon, `ref`, first/last seen, `ended_at` |
| `outage_states` | a row only when an outage's customers/status/cause/ETR/geometry changes; `present=0` when it drops off the feed |
| `geometries` | deduplicated outage polygons, zstd JSON as the provider sent them |

Identical polls store only a `snapshots` row. The parsed tables are derived and
can always be regenerated from `raw_bodies` with `rebuild`. It is safe while the
pollers run: it replays into memory without a lock, then swaps the tables in a
fraction of a second. Killing it midway changes nothing.

## Feed quirks

- **Empty bodies.** PSE sometimes answers 200 with `{}`. Parsers raise on a body
  without a feature/event list, so the poll is recorded as a parse error (body
  still stored) instead of "every outage restored".
- **Stale CDN copies.** Both feeds occasionally serve an older version for a
  minute. Each body's `feed_updated` is the newest per-outage update stamp (ISO
  UTC); a body older than the last applied one is stored with
  `error = 'stale: ...'` and not applied. That stamp also drops when the most recently
  updated outage is restored, so after `STALE_GRACE` (10 min) of older bodies they are applied.
- **Flapping.** Even in newer versions, PSE drops batches of outages for a few
  minutes and then lists them again. `outage_states` records that exactly as the feed
  showed it; `graph.py` ignores disappearances shorter than `FLAP_GRACE` (30 min).
- **Localized attributes.** PSE's `Attributes[].Name` is sometimes Spanish or
  Chinese; the parsed top-level properties stay English.

## Feed fields

Unknown keys log `schema drift: ...` to the journal:

```sh
journalctl --user -u 'power-outages-poll@*' | grep 'schema drift'
```

### PSE (`providers/pse.py`)

Parsed from each feature's `properties`: `OutageEventId` → event id, `StartDateTime`,
`PlannedStartDateTime`, `EstimatedRestoreDateTime`, `CustomersAffected`, `Cause`
(case-normalised), `Status`, `AreaName`, `Planned`, `OrderType`, `MapCategory`,
`Latitude`/`Longitude` (strings in the feed), `IsHve`, plus the GeoJSON `Polygon`.

Seen but not parsed: `IsEPSEnabled` (always false so far), `Attributes`
(display strings duplicating the fields above, drift-checked by `RefName`),
`bbox`, top-level `LastUpdated` (local time without a year). Per-outage
`LastUpdated` only becomes the snapshot's `feed_updated`.

### SCL (`providers/scl.py`)

Parsed from each event: `id` → event id, `identifier` → `ref`, `startTime` and
`etrTime` (epoch ms; `etrTime` sometimes absent), `numPeople` → customers,
`status` (absent until a crew is dispatched), `cause`, `title` → `order_type`,
`city` → area, `latitude`/`longitude`, plus `polygons` (ESRI JSON polygon,
`rings` in WGS84). The newest `lastUpdatedTime` becomes the snapshot's `feed_updated`.

Seen but not parsed: `state` (always "WA").

## Pushover alerts

`notify.py` pings you when a watched outage changes. List outages in
`~/.config/power_outages/watch`, one `<utility> <outage ID>` per line (IDs as
the report shows them). It lives outside the repo because an outage ID is a location.

```sh
mkdir -p ~/.config/power_outages
echo "pse INC0000000000" >> ~/.config/power_outages/watch
```

Add `critical` as a third word (`pse INC… critical`) to send changes at
Pushover emergency priority, repeating each minute for up to an hour until
acknowledged. Critical outages also alert on cause changes, and on customer count
changes at normal priority.
`notify.py test` sends one normal and one emergency test alert.

Alerts: "Now watching" on the first poll, then new or changed restore estimates,
status changes, "Back out", and "Restored" once the outage has been off the
map for 30 minutes (so feed flaps don't fire it). Keys come from
`~/.config/pushover/env`, written by `setup-pushover-config` from the nix flake.
A failed send never breaks polling; it is retried on the next poll.

## Timers

```sh
for u in systemd/*; do systemctl --user link "$PWD/$u"; done
systemctl --user enable --now power-outages-poll@pse.timer power-outages-poll@scl.timer \
    power-outages-graph.timer
journalctl --user -u 'power-outages-*' -f
```

Needs `loginctl enable-linger erin` to keep running while logged out.
