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

Both are `uv run --script` files pinned to Debian's `/usr/bin/python3.14`
(stdlib `compression.zstd`; nix python can't load the numpy wheels).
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
can always be regenerated from `raw_bodies` with `rebuild`.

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

Seen but not parsed: per-outage `LastUpdated` (bumps on every refresh),
`IsEPSEnabled` (always false so far), `Attributes` (display strings duplicating
the fields above), `bbox`.

### SCL (`providers/scl.py`)

Parsed from each event: `id` → event id, `identifier` → `ref`, `startTime` and
`etrTime` (epoch ms; `etrTime` sometimes absent), `numPeople` → customers,
`status` (absent until a crew is dispatched), `cause`, `title` → `order_type`,
`city` → area, `latitude`/`longitude`, plus `polygons` (ESRI JSON polygon,
`rings` in WGS84). The newest `lastUpdatedTime` becomes the snapshot's `feed_updated`.

Seen but not parsed: per-event `lastUpdatedTime`, `state` (always "WA").

## Timers

```sh
for u in systemd/*; do systemctl --user link "$PWD/$u"; done
systemctl --user enable --now power-outages-poll@pse.timer power-outages-poll@scl.timer \
    power-outages-graph.timer
journalctl --user -u 'power-outages-*' -f
```

Needs `loginctl enable-linger erin` to keep running while logged out.
