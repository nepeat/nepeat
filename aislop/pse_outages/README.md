# pse_outages

Polls PSE's outage map feed (`GetOutagesForAnonymousUser`) every minute into
SQLite at `/mnt/data/erin/pse_outages/pse_outages.sqlite` and renders graphs to
`/mnt/data/erin/pse_outages/graphs/`.

- `pse_watch.py poll` – fetch once and store (what the timer runs)
- `pse_watch.py stats` – storage summary
- `pse_watch.py dump [snapshot_id]` – print a stored raw body (latest by default)
- `pse_watch.py rebuild` – wipe the parsed tables and reparse every raw body
- `pse_graph.py [--hours N]` – render PNGs

Both are `uv run --script` files pinned to Debian's `/usr/bin/python3.14`
(stdlib `compression.zstd`; nix python can't load the numpy wheels).
Override the data dir with `PSE_DATA_DIR`.

## Storage

| table | contents |
|---|---|
| `raw_bodies` | every distinct response body, keyed by sha256, each a standalone zstd-19 frame (~4.5 MB → ~230 KB) |
| `snapshots` | one row per poll: time, HTTP status/error, body hash, totals |
| `outages` | one row per `OutageEventId`: start, area, lat/lon, first/last seen, `ended_at` |
| `outage_states` | a row only when an outage's customers/status/cause/ETR/geometry changes; `present=0` when it drops off the feed |
| `geometries` | deduplicated outage polygons, zstd JSON |

Identical polls store only a `snapshots` row. The parsed tables are derived and
can always be regenerated from `raw_bodies` with `rebuild`.

## Feed fields

Parsed from each feature's `properties`: `OutageEventId`, `StartDateTime`,
`PlannedStartDateTime`, `EstimatedRestoreDateTime`, `CustomersAffected`, `Cause`
(case-normalised), `Status`, `AreaName`, `Planned`, `OrderType`, `MapCategory`,
`Latitude`/`Longitude` (strings in the feed), `IsHve`, plus the `Polygon` geometry.

Seen but not parsed: per-outage `LastUpdated` (bumps on every refresh),
`IsEPSEnabled` (always false so far), `Attributes` (display strings duplicating
the fields above), `bbox`. Any key outside `KNOWN_*` in `pse_watch.py` logs
`schema drift: ...` to the journal:

```sh
journalctl --user -u pse-outages-poll | grep 'schema drift'
```

## Timers

```sh
for u in systemd/*; do systemctl --user link "$PWD/$u"; done
systemctl --user enable --now pse-outages-poll.timer pse-outages-graph.timer
journalctl --user -u pse-outages-poll -f
```

Needs `loginctl enable-linger erin` to keep running while logged out.
