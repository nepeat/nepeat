# sugar server

The backend for Sugar, a self-hosted service that keeps continuous glucose sensor records (sensors,
their BLE keys, leases, and readings) for one household. A companion iOS app reads a sensor over
Bluetooth and syncs readings here; this server stores them, hands the same sensor record to any
device, and exports every reading to VictoriaMetrics so Grafana can graph it. It is built for
sensors of the Lingo family.

> **Not a medical device.** This project is not for medical purposes. Readings shown in the app,
> Grafana or anywhere else are a personal hobby export and must not be used for treatment
> decisions. Always use the sensor manufacturer's official app and your clinician's advice for
> dosing and care.

## What it is

- HTTP JSON API for sensors, leases, readings and summaries, shared with the iOS app in
  `../app`.
- SQLite storage in one file (`node:sqlite`, no external database). Schema migrations run in code
  on startup.
- A lease per sensor decides which device may hold the single BLE link at a time.
- Every accepted reading is written to VictoriaMetrics as the gauge
  `sugar_glucose_mgdl{sensor="<serial>",kind="<kind>"} <value> <measuredAt>` (Prometheus import
  endpoint).

Out of scope in v1: BLE on the server, pairing/takeover, coexistence with the stock sensor app.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUGAR_TOKEN` | (required) | Bearer token every request except `GET /healthz` must present |
| `SUGAR_DB` | `data/sugar.sqlite` | SQLite database file; the folder is created if missing |
| `HOST` | `0.0.0.0` | Address to listen on |
| `PORT` | `8080` | Port to listen on (integer 1–65535) |
| `VM_URL` | (unset) | VictoriaMetrics base URL, e.g. `http://victoriametrics:8428`. When unset, metric writes are skipped and this is logged once |

Sensor keys (`kAuth`, `blePin`) are stored as given so a second device can take over reading. They
are never logged. The API serves those keys over plain HTTP: put the server behind TLS (a reverse
proxy or a private tailnet) and do not expose it to the open internet.

## Run

Node 24 and the pnpm version in `../package.json`. From `aislop/`:

```sh
pnpm install --frozen-lockfile
cd sugar/server
SUGAR_TOKEN=change-me pnpm start
```

Or with Docker, alongside VictoriaMetrics:

```sh
cd sugar/server
SUGAR_TOKEN=change-me docker compose up --build
```

`docker-compose.yml` starts the server on port 8080 and VictoriaMetrics on the compose network
(not published on the host) with a volume for its data. To point at a VictoriaMetrics instance you
already run, set `VM_URL` and omit the `victoriametrics` service. The image runs as user `1000:1000`
and builds only from `Dockerfile.dockerignore`, so a local database or `.env` is never copied in.

Quick check:

```sh
curl http://localhost:8080/healthz
curl -H "Authorization: Bearer change-me" http://localhost:8080/sensors
```

## Endpoints

All responses are JSON; errors are `{ "error": { "code": "...", "message": "..." } }`, including
unknown routes (404) and bodies over 2 MB (413). `Authorization: Bearer <SUGAR_TOKEN>` is required
everywhere except `/healthz`; the scheme is case-insensitive.

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /healthz` | | `200 { ok: true, version }` |
| `GET /sensors` | | `200 { sensors }` |
| `POST /sensors` | `{ serial, accountId, kAuth, blePin, activationTime, label? }` | `201 Sensor`; `409` if the serial exists |
| `GET /sensors/{serial}` | | `200 Sensor`, `404` |
| `PATCH /sensors/{serial}` | `{ label?, state?, kAuth?, blePin? }` | `200 Sensor` |
| `DELETE /sensors/{serial}` | | `204`; soft delete sets `state: "ended"` and drops any lease; readings are kept |
| `GET /sensors/{serial}/lease` | | `200 { lease }` (null when free or expired) |
| `POST /sensors/{serial}/lease` | `{ deviceId, deviceName?, ttlSeconds? }` | `200 Lease`, or `409 { error: { code: "leased", holder } }`; `409` `ended` on an ended sensor |
| `DELETE /sensors/{serial}/lease` | `{ deviceId }` | `204`; releases only if that device holds it |
| `POST /readings` | `{ readings: Reading[] }` | `200 { accepted, duplicates }`; `409` `ended` on an ended sensor; `400` `unknown_sensor` |
| `GET /readings` | `?sensor=&from=&to=&limit=` | `200 { readings }` ascending by `measuredAt`; limit default 2000, max 10000 |
| `GET /readings/latest` | `?sensor=` | `200 { reading }`; newest realtime reading or null |
| `GET /readings/summary` | `?sensor=&window=1h\|6h\|24h\|7d\|14d&kind=` | `200 { min, max, avg, count, firstAt, lastAt, readings }`; default window `24h` |

`Sensor` fields: `serial`, `accountId`, `receiverId`, `kAuth`, `blePin`, `activationTime`,
`wearDurationDays` (14), `warmupMinutes` (60), `label`, `state` (`active` | `ended`),
`lastReadingAt`. `receiverId` is derived by the server: the first 4 ASCII bytes of `accountId` read
as a big-endian uint32. Hex keys are stored lowercase.

`Reading` fields: `sensorSerial`, `valueMgdl`, `measuredAt`, `kind` (`realtime` | `historic` |
`clinical`), `lifeCount`, `quality`. `measuredAt` is always `activationTime + 60 * lifeCount`; a
request that sends a different value is rejected with 400.

`Lease` fields: `sensorSerial`, `deviceId`, `deviceName`, `grantedAt`, `expiresAt` (unix seconds).
A lease is granted when free, expired, or already held by the requesting device; the default TTL is
120 seconds and the maximum 3600. `GET` reports an expired lease as `null`.

Limits: `serial` ≤ 128 characters, `accountId` ≤ 128, `label` ≤ 200, `deviceId` ≤ 128,
`deviceName` ≤ 200; `lifeCount` 0–1,000,000; timestamps (unix seconds) 946,684,800–4,102,444,800;
`valueMgdl` 1–2000; `quality` 0–65535; at most 10,000 readings per request.

An `ended` sensor is read-only: `POST /readings` and `POST /sensors/{serial}/lease` answer
`409 { error: { code: "ended", message } }`, and its lease is cleared when it ends. Reading history
stays available through `GET /readings`, `/readings/latest` and `/readings/summary`.

`GET /readings/summary` returns every reading in the window ordered by `measuredAt`, with `min`,
`max`, `avg` and `count` across all kinds unless `kind` is given. The window ends at the newer of
the server clock and the sensor's newest reading, so a phone or server with a skewed clock does not
hide fresh points.

## Metrics export

Each newly accepted reading is posted to `VM_URL/api/v1/import/prometheus` as

```
sugar_glucose_mgdl{sensor="SERIAL-001",kind="realtime"} 123.5 1700000060
```

The timestamp is `measuredAt` in unix seconds. The `kind` label keeps a realtime and a historic
reading for the same minute apart. Every reading is tracked in the database until VictoriaMetrics
accepts it: a write that fails or takes longer than 5 seconds is logged, the ingest still succeeds,
and the pending readings are retried on the next ingest and when the server starts. An unset
`VM_URL` skips writes and logs once.

## Grafana

Point a Grafana Prometheus data source at the same VictoriaMetrics URL
(`http://victoriametrics:8428` inside the compose network). Then graph:

```promql
sugar_glucose_mgdl{sensor="SERIAL-001"}
```

or one kind only:

```promql
sugar_glucose_mgdl{sensor="SERIAL-001",kind="realtime"}
```

A one-day overview with 5-minute averages:

```promql
avg_over_time(sugar_glucose_mgdl{sensor="SERIAL-001"}[5m])
```

Retried uploads do not duplicate points, and neither does a retried metrics export.

## Tests

```sh
pnpm test     # vitest: API, leases, idempotency, bounds, metrics export and retry, auth
pnpm run lint # tsc6 --noEmit && eslint
```
