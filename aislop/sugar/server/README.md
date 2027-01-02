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

- HTTP JSON API for sensors, leases, readings, summaries, per-user key/value data, personal access
  tokens and admin allowlist management, shared with the iOS app in `../app`.
- **Multi-user with strict isolation.** Every sensor, lease, reading and data document belongs to
  one user (`users.id`, a stable internal id such as `household` or `u_<uuid>`). There is no sensor
  sharing in v1. Users sign in through OIDC (Authentik at `https://sugar.owo.me`), and the iOS app
  authenticates with a personal access token minted per user.
- SQLite storage in one file (`node:sqlite`, no external database). Schema migrations run in code
  on startup; the upgrade from the single-token schema moves existing sensors, leases and readings
  to the `household` bootstrap user with no data loss.
- A lease per sensor decides which device may hold the single BLE link at a time.
- Every accepted reading is written to VictoriaMetrics as the gauge
  `sugar_glucose_mgdl{user="<user id>",sensor="<serial>",kind="<kind>"} <value> <measuredAt>`
  (Prometheus import endpoint), and the server exposes its own Prometheus scrape endpoint on a
  separate metrics port.

Out of scope in v1: BLE on the server, pairing/takeover, coexistence with the stock sensor app,
sharing sensors between users, and refresh of OIDC tokens after sign-in.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUGAR_TOKEN` | (unset) | Legacy household bearer token; maps to the `household` bootstrap user. Kept working so existing clients do not break. At least one of `SUGAR_TOKEN` and the OIDC trio must be set |
| `OIDC_ISSUER` | (unset) | OIDC issuer URL, e.g. `https://auth.generalprogramming.org/application/o/sugar/` (trailing slash) |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | (unset) | OIDC client credentials (must be set together with `OIDC_ISSUER`) |
| `PUBLIC_URL` | (unset) | Public base URL of the deployment, e.g. `https://sugar.owo.me`; required with OIDC. Used for the redirect URI `<PUBLIC_URL>/auth/callback` and CSRF origin checks |
| `OIDC_TRUST_EMAILS` | (unset) | `1` treats the provider's email as verified. Authentik reports `email_verified: false`; set this when people cannot change their own email in Authentik |
| `FIRST_USER` | (unset) | Display name of the first admin (like binventory's `FIRST_USER`). Used when the first allowed OIDC user claims the `household` bootstrap user |
| `FIRST_USER_EMAILS` | (unset) | Comma-separated email addresses seeded into the allowlist on startup. The first becomes admin; the rest are members. Without it only an existing allowlist entry (or an admin adding one) lets somebody in |
| `SUGAR_DB` | `data/sugar.sqlite` | SQLite database file; the folder is created if missing |
| `HOST` | `0.0.0.0` | Address to listen on |
| `PORT` | `8080` | Public HTTP port (integer 1–65535) |
| `METRICS_PORT` | (unset) | Port for `GET /metrics` and `GET /healthz` of the scrape endpoint. When unset, `/metrics` is not served. Must differ from `PORT`; the Kubernetes Service does not publish it, only `VMPodScrape` reaches the pod port |
| `VM_URL` | (unset) | VictoriaMetrics base URL. The server posts to `<VM_URL>/api/v1/import/prometheus`; on sea1 that is `http://vminsert-sea1-victoriametrics.victoriametrics.svc.cluster.local:8480/insert/0/prometheus`. When unset, metric writes are skipped and this is logged once |

Sensor keys (`kAuth`, `blePin`) are stored as given so a second device can take over reading. They
are never logged. The API serves those keys over plain HTTP: put the server behind TLS (a reverse
proxy or a private tailnet) and do not expose it to the open internet.

## Users, sign-in and tokens

There are three ways a request authenticates:

1. **OIDC browser session** (for the account page at `/` and `/me`). `GET /auth/login` starts the
   Authorization Code flow with PKCE (S256) against `OIDC_ISSUER`; the ID token is validated
   (issuer, audience, signature through the provider's JWKS, nonce, expiry) by `openid-client`.
   The session is a random 256-bit id in an `HttpOnly`, `SameSite=Lax` cookie (`sugar_session`,
   30 days), stored hashed nowhere but kept in the `sessions` table with a CSRF token. Session
   mutations need `x-csrf-token` or an `Origin` equal to `PUBLIC_URL` (the account page forms carry
   the token in a hidden field).
2. **Personal access token (PAT)** as `Authorization: Bearer sgr_…` for the data API and `/me`.
   Tokens are 32 random bytes (base64url) prefixed `sgr_`; only their SHA-256 is stored
   (`api_tokens.token_hash`). They can be created in the account page or with
   `POST /me/tokens`; `expiresInDays` is optional (1–365). Up to 100 active tokens per user.
3. **Legacy `SUGAR_TOKEN`** as `Authorization: Bearer <token>`. It always maps to the `household`
   bootstrap user, so an existing app configuration keeps working. With OIDC, the first allowed
   admin who signs in *claims* the bootstrap user (its `issuer`/`subject`/email/name are attached),
   so all migrated sensors and readings belong to that person. After that the legacy token keeps
   acting as that same user; unset `SUGAR_TOKEN` in Vault to turn it off.

**The iOS app has no browser session.** It uses the OAuth 2.0 Device Authorization Grant through
this server: `POST /auth/device/start` returns the provider's `userCode`/`verificationUri` (the
app shows them or opens the link); the person approves in their browser (Authentik); the app polls
`POST /auth/device/token` until this server exchanges the provider token, resolves the user, and
mints a fresh PAT (`sgr_…`) which the app stores in its Keychain and sends as its bearer token.
The provider's own access token never leaves this server. The existing Settings screen (URL +
bearer token) works unchanged; a "Sign in with Authentik" screen can call the two device endpoints
and then keep the returned token.

### Allowlist

Sign-up is closed. An OIDC identity may sign in only if its email is on the allowlist
(`allowed_emails` table, seeded from `FIRST_USER_EMAILS`, managed by an admin at
`POST/DELETE /admin/allowed-emails`). The first OIDC user to claim the bootstrap user is an admin;
others get the role from their allowlist entry (`admin` or `member`). Members can use everything
scoped to their own user; only admins see `/admin/*`. With OIDC disabled, the legacy token's
bootstrap user is an admin.

### Why the app uses PATs + device flow

Authentik's device authorization grant is not enabled on the shared `default` provider in
megarepo, and the app cannot keep a browser session. Minting a long-lived PAT through the device
grant (a) works with any Authentik provider that allows the device code grant, (b) gives each app
install a revocable credential visible in the account page, and (c) needs no browser on the phone.
If Authentik does not offer `device_authorization_endpoint`, the app can instead paste a PAT
created in the account page (that flow needs no server changes).

## Run

Node 24 and the pnpm version in `../package.json`. From `aislop/`:

```sh
pnpm install --frozen-lockfile
cd sugar/server
SUGAR_TOKEN=change-me pnpm start
```

With OIDC (Authentik), set `PUBLIC_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`,
`OIDC_TRUST_EMAILS=1`, `FIRST_USER`, `FIRST_USER_EMAILS` and (optionally) `SUGAR_TOKEN`.

Or with Docker, alongside VictoriaMetrics:

```sh
cd sugar/server
SUGAR_TOKEN=change-me docker compose up --build
```

`docker-compose.yml` starts the server on port 8080 (metrics on 127.0.0.1:9090) and VictoriaMetrics
on the compose network (not published on the host) with a volume for its data. To point at a
VictoriaMetrics instance you already run, set `VM_URL` and omit the `victoriametrics` service. The
image runs as user `1000:1000` and builds only from `Dockerfile.dockerignore`, so a local database
or `.env` is never copied in.

Quick check:

```sh
curl http://localhost:8080/healthz
curl -H "Authorization: Bearer change-me" http://localhost:8080/sensors
```

## Endpoints

All responses are JSON; errors are `{ "error": { "code": "...", "message": "..." } }`, including
unknown routes (404) and bodies over 2 MB (413). The data API (`/sensors*`, `/readings*`) accepts
only `Authorization: Bearer <token>` (legacy token or PAT); the account API (`/me*`, `/admin*`)
accepts a bearer token or a session cookie. `/healthz`, `/auth/login`, `/auth/callback`,
`/auth/device/*` are public. The scheme is case-insensitive.

### Public

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /healthz` | | `200 { ok: true, version }` |
| `GET /auth/login` | | `302` to the provider's authorization endpoint |
| `GET /auth/callback` | `?code=&state=` | `302 /` with session cookie; `400`/`401`/`403` on failure |
| `POST /auth/device/start` | | `200 { deviceCode, userCode, verificationUri, verificationUriComplete, expiresIn, interval }` |
| `POST /auth/device/token` | `{ deviceCode, deviceName? }` | `202 { status: "pending" \| "slow_down" }`, `200 { status: "ok", token, tokenId, user }`, `410 expired`, `403 denied`, `502 oidc_unavailable` |
| `GET /metrics` (metrics port only) | | Prometheus text exposition (see below) |

### Account (`/me*`, bearer or session)

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /` | | Account page (HTML): signed in user, token list, create/revoke token; redirects to `/auth/login` when signed out and OIDC is on |
| `GET /me` | | `200 { user: { id, email, name, role, bootstrap } }` |
| `GET /me/tokens` | | `200 { tokens: [{ id, name, createdAt, lastUsedAt, expiresAt }] }` |
| `POST /me/tokens` | `{ name, expiresInDays? }` | `201 { token, meta: { id, name, createdAt, expiresAt } }`; the token is shown only here |
| `DELETE /me/tokens/{id}` | | `204`; revokes that token |
| `POST /me/tokens/revoke-all` | | `200 { revoked }`; revokes every token of the caller |
| `POST /auth/logout` | | `204`; ends the session |
| `GET /me/data` | `?namespace=&since=` | `200 { documents: DataDocument[], now }`; `since` filters `updatedAt > since` (delta sync) |
| `GET /me/data/{namespace}/{key}` | | `200 DataDocument`, `404` |
| `PUT /me/data/{namespace}/{key}` | `{ value, ifVersion? }` | `200 DataDocument`; `412 { error: { code: "conflict", current } }` when `ifVersion` differs; `413 payload_too_large`; `409 quota` |
| `DELETE /me/data/{namespace}/{key}` | | `204`, `404` |

`DataDocument` = `{ namespace, key, value, version, updatedAt }`. `value` is any JSON value (object,
array, string, number, boolean, null). `namespace` matches `[A-Za-z0-9._-]{1,64}`; `key` matches
`[A-Za-z0-9._:-]{1,128}`. Limits: value JSON ≤ 64 KiB; ≤ 2000 keys and ≤ 16 MiB total per user.
`version` starts at 1 and increments on every write; `ifVersion: 0` creates only if absent.

### Admin (bearer or session, admin role)

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /admin/users` | | `200 { users: [{ id, email, name, role, bootstrap, createdAt, lastSeenAt }], allowedEmails: [{ email, role, createdAt }] }` |
| `POST /admin/allowed-emails` | `{ email, role? }` | `201 { email, role, createdAt }`; `409 exists` |
| `DELETE /admin/allowed-emails/{email}` | | `204`, `404` |

### Data API (bearer only; every result is scoped to the token's user)

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /sensors` | | `200 { sensors }` (only the caller's sensors) |
| `POST /sensors` | `{ serial, accountId, kAuth, blePin, activationTime, label? }` | `201 Sensor`; `409` if the serial exists (serial is globally unique; another user's serial also conflicts) |
| `GET /sensors/{serial}` | | `200 Sensor`, `404` (also when another user owns it) |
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

### Offline sync with `/me/data`

The app keeps its own state offline and reconciles with the server on reconnect. Recommended
namespaces (all under the caller's user):

- `app` — settings (for example `app/theme`, `app/selected-sensor`).
- `anchors` — one document per sensor serial (`anchors/<serial>`): the backfill anchor
  `{ lifeCount, kind, updatedAt }` advanced only after a successful `POST /readings`.
- `devices` — the list of app installs and their `deviceId`s.
- `queue` — optional pending upload metadata if the app wants the queue on the server too; readings
  themselves are idempotent on `POST /readings`, so replaying a queue is safe.

Sync algorithm: on start or reconnect, `GET /me/data?since=<lastSyncAt>` returns every document
changed since the previous sync (`now` in the response is the next `since`). Push dirty documents
with `PUT /me/data/{namespace}/{key}` including `ifVersion` equal to the last version the app saw;
on `412` take `error.current` as the winner (last write wins by server version) and retry. Delete
with `DELETE`. Every reading upload is already idempotent per `(sensorSerial, lifeCount, kind)`, so
a replayed batch counts duplicates rather than failing.

## Storage: SQLite, and when to move

Readings live in the `readings` table in SQLite (`node:sqlite`, WAL), keyed
`(sensor_serial, life_count, kind)` with `user_id` denormalized for per-user queries and indices on
`(user_id, measured_at)` and `(sensor_serial, measured_at)`. A household writes about 1,440
readings per sensor-day (one a minute across three kinds, fewer in practice); a 14-day sensor is
under 25,000 rows and a year of one sensor under 1 MiB of pages. SQLite handles millions of rows
and a handful of readers without trouble, and one file means backup is one copy.

We evaluated time-series options and kept SQLite for the source of truth:

- **VictoriaMetrics** is already the export target and is excellent at time series, but it is a
  metrics store: it downsamples or drops old points by retention, has no transactions or
  idempotency contract with the app, and would make the API's exact-history, summary and lease
  semantics depend on a second system. It stays the Grafana read path, not the record of truth.
- **PostgreSQL/TimescaleDB (CloudNativePG)** would give concurrent writers and SQL time functions,
  but adds a database cluster, backups and a second failure mode for data that fits in one file
  for years. The deploy already runs CloudNativePG for other apps, so it is the natural upgrade if
  multi-replica writers or SQL analytics are ever needed.
- **SQLite with per-user indices** is the simplest thing that works at household scale and keeps
  the "one file, copy to back up" property.

The storage layer is behind the `SugarStorage` interface in `src/store.ts`; `Store` is the SQLite
implementation. Swapping in PostgreSQL means implementing that interface and changing the
construction in `src/main.ts`; the HTTP app and exporter only use the interface.

## Metrics export

Each newly accepted reading is posted to `VM_URL/api/v1/import/prometheus` as

```
sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"} 123.5 1700000060
```

`user` is the owning user's internal id (`household` for the bootstrap user, `u_<uuid>` for OIDC
users); `sensor` is the serial; `kind` keeps a realtime and a historic reading for the same minute
apart. The timestamp is `measuredAt` in unix seconds. Every reading is tracked in the database until
VictoriaMetrics accepts it: a write that fails or takes longer than 5 seconds is logged, the ingest
still succeeds, and the pending readings are retried on the next ingest and when the server starts.
An unset `VM_URL` skips writes and logs once.

### Scrape endpoint (`METRICS_PORT`)

When `METRICS_PORT` is set, the server serves `GET /metrics` (and `/healthz`) on that port only,
with no sign-in. On sea1 the Service does not publish it; `VMPodScrape` scrapes the pod port and
the NetworkPolicy allows only vmagent to reach it. It exposes:

- `sugar_build_info{version="..."}` 1
- `sugar_users`, `sugar_tokens_active`, `sugar_sessions_active`
- `sugar_sensors{user,state="active"|"ended"}`
- `sugar_readings{user}`, `sugar_readings_pending_export{user}`, `sugar_data_keys{user}`

## Grafana

Point a Grafana Prometheus data source at the same VictoriaMetrics URL. Then graph one sensor:

```promql
sugar_glucose_mgdl{user="household",sensor="SERIAL-001"}
```

or one kind only:

```promql
sugar_glucose_mgdl{user="household",sensor="SERIAL-001",kind="realtime"}
```

All sensors of one user:

```promql
avg_over_time(sugar_glucose_mgdl{user="household",kind="realtime"}[5m])
```

A one-day overview with 5-minute averages:

```promql
avg_over_time(sugar_glucose_mgdl{user="household",sensor="SERIAL-001"}[5m])
```

Retried uploads do not duplicate points, and neither does a retried metrics export.

## Deploy (sea1)

`argocd/sea1/sugar/` holds the manifests (Deployment, Service, Ingress for `sugar.owo.me`, PVC,
VaultStaticSecret, CiliumNetworkPolicy, authentik-proxy, VMPodScrape). The workflow
`.github/workflows/sugar.yml` runs lint, typecheck, tests and an image smoke test, and pushes
`ghcr.io/nepeat/nepeat/sugar-server:sha-<short>` on master. Pin the image digest in
`argocd/sea1/sugar/kustomization.yaml` to roll out. `argocd/sea1/sugar/README.md` has the
megarepo, Vault and Authentik setup steps.

## Tests

```sh
pnpm test     # vitest: API, leases, idempotency, bounds, metrics export and retry, users, OIDC, data store, migration
pnpm run lint # tsc6 --noEmit && eslint
```

The OIDC tests run against an in-process test IdP (`test/idp.ts`) implementing discovery, JWKS,
authorization code with PKCE and the device authorization grant.
