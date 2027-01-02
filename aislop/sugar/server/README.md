# sugar server

The backend for Sugar, a self-hosted service that keeps continuous glucose sensor records (sensors,
their BLE keys, leases, and readings) for one household. A companion iOS app reads a sensor over
Bluetooth and syncs readings here; this server stores them, hands the same sensor record to any
device, and exports every reading to VictoriaMetrics so Grafana can graph it.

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
  `sugar_glucose_mgdl{sensor="<serial>"} <value> <measuredAt>` (Prometheus import endpoint).

Out of scope in v1: BLE on the server, pairing/takeover, coexistence with the stock sensor app.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUGAR_TOKEN` | (required) | Bearer token every request except `GET /healthz` must present |
| `SUGAR_DB` | `data/sugar.sqlite` | SQLite database file; the folder is created if missing |
| `HOST` | `0.0.0.0` | Address to listen on |
| `PORT` | `8080` | Port to listen on |
| `VM_URL` | (unset) | VictoriaMetrics base URL, e.g. `http://localhost:8428`. When unset, metric writes are skipped and this is logged once |

Sensor keys (`kAuth`, `blePin`) are stored as given so a second device can take over reading. They
are never logged.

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

`docker-compose.yml` starts the server on port 8080 and VictoriaMetrics on 8428 with a volume for
its data. To point at a VictoriaMetrics instance you already run, set `VM_URL` and omit the
`victoriametrics` service.

Quick check:

```sh
curl http://localhost:8080/healthz
curl -H "Authorization: Bearer change-me" http://localhost:8080/sensors
```

## Endpoints

All responses are JSON; errors are `{ "error": { "code": "...", "message": "..." } }`.
`Authorization: Bearer <SUGAR_TOKEN>` is required everywhere except `/healthz`.

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /healthz` | | `200 { ok: true, version }` |
| `GET /sensors` | | `200 { sensors }` |
| `POST /sensors` | `{ serial, lingoId, kAuth, blePin, activationTime, label? }` | `201 Sensor`; `409` if the serial exists |
| `GET /sensors/{serial}` | | `200 Sensor`, `404` |
| `PATCH /sensors/{serial}` | `{ label?, state?, kAuth?, blePin? }` | `200 Sensor` |
| `DELETE /sensors/{serial}` | | `204`; soft delete sets `state: "ended"`, readings are kept |
| `GET /sensors/{serial}/lease` | | `200 { lease }` (null when free) |
| `POST /sensors/{serial}/lease` | `{ deviceId, deviceName?, ttlSeconds? }` | `200 Lease`, or `409 { error: { code: "leased", holder } }` |
| `DELETE /sensors/{serial}/lease` | `{ deviceId }` | `204`; releases only if that device holds it |
| `POST /readings` | `{ readings: Reading[] }` | `200 { accepted, duplicates }`; idempotent per `(sensorSerial, lifeCount, kind)` |
| `GET /readings` | `?sensor=&from=&to=&limit=` | `200 { readings }` ascending by `measuredAt`; limit default 2000, max 10000 |
| `GET /readings/latest` | `?sensor=` | `200 { reading }`; newest realtime reading or null |
| `GET /readings/summary` | `?sensor=&window=1h\|6h\|24h\|7d\|14d` | `200 { min, max, avg, count, firstAt, lastAt, readings }`; default window `24h` |

`Sensor` fields: `serial`, `lingoId`, `receiverId`, `kAuth`, `blePin`, `activationTime`,
`wearDurationDays` (14), `warmupMinutes` (60), `label`, `state` (`active` | `ended`),
`lastReadingAt`. `receiverId` is derived by the server: the first 4 ASCII bytes of `lingoId` read as
a big-endian uint32.

`Reading` fields: `sensorSerial`, `valueMgdl`, `measuredAt`, `kind` (`realtime` | `historic` |
`clinical`), `lifeCount`, `quality`. When `measuredAt` is absent the server fills it as
`activationTime + 60 * lifeCount`.

`Lease` fields: `sensorSerial`, `deviceId`, `deviceName`, `grantedAt`, `expiresAt` (unix seconds).
A lease is granted when free, expired, or already held by the requesting device; the default TTL is
120 seconds and the maximum 3600.

## Grafana

Point a Grafana Prometheus data source at the same VictoriaMetrics URL (`http://victoriametrics:8428`
inside the compose network). Then graph:

```promql
sugar_glucose_mgdl{sensor="SERIAL-001"}
```

or all sensors with `sugar_glucose_mgdl`. A one-day overview with 5-minute averages:

```promql
avg_over_time(sugar_glucose_mgdl{sensor="SERIAL-001"}[5m])
```

Readings are exported only when first accepted, so retried uploads do not duplicate points.

## Tests

```sh
pnpm test     # vitest: API, leases, idempotency, metrics export, auth
pnpm run lint # tsc6 --noEmit && eslint
```
