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

- HTTP JSON API for sensors, leases, readings, summaries, per-user key/value data and admin
  allowlist management, shared with the iOS app in `../app`.
- **Multi-user with strict isolation.** Every sensor, lease, reading and data document belongs to
  one user (`users.id`, a stable internal id such as `household` or `u_<uuid>`). There is no sensor
  sharing in v1. Users sign in through OIDC (Authentik at `https://sugar.owo.me`), and the iOS app
  authenticates only through the device-code sign-in, which issues an expiring device credential.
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
| `SUGAR_TOKEN` | (unset) | Legacy household bearer token, for CLI/scripts only; maps to the `household` bootstrap user. Not used by the iOS app (it signs in with the device flow). Can be left unset. At least one of `SUGAR_TOKEN` and the OIDC trio must be set |
| `OIDC_ISSUER` | (unset) | OIDC issuer URL, e.g. `https://auth.generalprogramming.org/application/o/sugar/` (trailing slash) |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | (unset) | OIDC client credentials (must be set together with `OIDC_ISSUER`) |
| `PUBLIC_URL` | (unset) | Public base URL of the deployment, e.g. `https://sugar.owo.me`; required with OIDC. Used for the redirect URI `<PUBLIC_URL>/auth/callback` and CSRF origin checks |
| `OIDC_TRUST_EMAILS` | (unset) | `1` treats the provider's email as verified. Authentik reports `email_verified: false`, so the sea1 deployment sets it. Sugar trusts that email only to admit a new account on its first sign-in (see [Email trust and identity](#email-trust-and-identity)); it is only safe while Authentik emails are stable and cannot be changed by users |
| `FIRST_USER` | (unset) | Display name of the first admin (like binventory's `FIRST_USER`). Used when the first allowed OIDC user claims the `household` bootstrap user |
| `FIRST_USER_EMAILS` | (unset) | Comma-separated email addresses seeded into the allowlist on startup. The first becomes admin; the rest are members. Without it only an existing allowlist entry (or an admin adding one) lets somebody in |
| `SUGAR_DEVICE_TOKEN_DAYS` | `90` | Lifetime in days of the device credential issued by a device sign-in. Integer 1–365 (a larger value is capped at 365; a non-integer stops startup). Device credentials always carry `expiresAt`; none is issued without an expiry |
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
2. **Device credential** as `Authorization: Bearer sgr_…` for the data API and `/me`. The only
   way to get one is a completed device sign-in (below): there is no personal access token
   feature and no endpoint that mints a token on demand. Credentials are 32 random bytes
   (base64url) prefixed `sgr_`; only their SHA-256 is stored (`api_tokens.token_hash`, table name
   kept from v2). Each credential is named `Device sign-in: <deviceName>`, records the device
   name and client, always has an expiry (`SUGAR_DEVICE_TOKEN_DAYS`, default 90), and can be
   signed out from the account page (`POST /account/devices/{id}/revoke`, session + CSRF), which
   revokes it immediately.
3. **Legacy `SUGAR_TOKEN`** as `Authorization: Bearer <token>`, kept only for CLI/scripts and
   tests. It always maps to the `household` bootstrap user. With OIDC, the first allowed admin who
   signs in *claims* the bootstrap user (its `issuer`/`subject`/email/name are attached), so all
   migrated sensors and readings belong to that person. After that the legacy token keeps acting as
   that same user; it is not a personal access token and the app never uses it. Unset
   `SUGAR_TOKEN` in Vault to turn it off.

**The iOS app has no browser session.** It uses the OAuth 2.0 Device Authorization Grant through
this server, with a confirmation step on the Sugar origin so that a device cannot get a
credential just because somebody opened a link:

1. The app calls `POST /auth/device/start` with `{ "deviceName": "<name>", "client": "<short client description>" }`
   (`deviceName` ≤ 200 chars, `client` ≤ 100, both optional; the body may be empty). The server
   records the request (name, client, a hash of the device code, a hash of the client address) and
   returns the provider's `userCode`/`verificationUri`/`verificationUriComplete`/`expiresIn`/`interval`.
   Starts are rate-limited per client address (`x-real-ip`, as set by Traefik): at most 10 per hour
   and at most 5 waiting at once, answered `429 rate_limited` or `429 too_many_pending`.
2. The app shows the code or opens `verificationUriComplete`; the person approves in Authentik.
3. The app polls `POST /auth/device/token` with `{ "deviceCode": "…" }`:
   - Before the provider approval: `202 { "status": "pending" }` (or `"slow_down"`).
   - After the provider approval the server **does not mint yet**. It creates a pending
     confirmation (valid 5 minutes; at most 5 pending per user) and answers
     `202 { "status": "pending_confirmation", "confirmId", "confirmUrl", "deviceName", "expiresIn", "tokenExpiresInDays", "user" }`.
     `confirmUrl` is `<PUBLIC_URL>/auth/device/confirm?id=<confirmId>`; the app should tell the
     person that a final confirmation in the browser is needed and open `confirmUrl`.
   - The person opens `GET /auth/device/confirm?id=<confirmId>` while signed in to Sugar with
     their session (signed out, they are redirected to `/auth/login?next=…` and come back). The
     page asks "Approve sign-in for **&lt;deviceName&gt;**?" and states that the token expires in
     `tokenExpiresInDays` days, with Approve and Deny buttons. Only the account that approved at
     the provider can see or decide it. Both buttons POST to `/auth/device/confirm` with the
     session cookie and the CSRF token (hidden form field `csrf`, `id`, `decision=approve|deny`).
   - Approve → the next poll returns `200 { "status": "ok", "token", "tokenId", "expiresAt", "user" }`
     and the sign-in is single-use (later polls `410 expired`). The issued device credential is
     named `Device sign-in: <deviceName>` (or `Device sign-in` when no name was given), is listed
     on the account page under **Signed-in devices** with its device name, client, `createdAt`,
     `expiresAt` and last use, and expires after `SUGAR_DEVICE_TOKEN_DAYS` days (default 90, never
     null). The provider's own access token never leaves this server.
   - Deny → the poll returns `403 { "error": { "code": "denied" } }`.
   - The pending confirmation expires after 5 minutes; the poll then returns `410 expired` and
     the confirmation page `404`/`410`. If the server has no record of a `deviceCode` (for
     example after restoring an older database), the first provider-approved poll still creates a
     pending confirmation rather than minting directly.

**The app uses device sign-in only.** There is no personal access token feature, no token
creation endpoint and no pasted-token fallback: a phone gets its credential only from the device
flow above. It stores the returned `sgr_…` token in the Keychain and re-runs sign-in when the
server answers 401 (revoked or expired). To cut off a lost or replaced phone, sign it out on the
account page (**Signed-in devices** → **Sign out**, `POST /account/devices/{id}/revoke`), which
revokes that device's credential immediately. Admins see the users in `GET /admin/users` but
there is no admin listing or revocation of other users' devices.

### Allowlist

Sign-up is closed. An OIDC identity may sign in only if its email is on the allowlist
(`allowed_emails` table, seeded from `FIRST_USER_EMAILS`, managed by an admin at
`POST/DELETE /admin/allowed-emails`). The first OIDC user to claim the bootstrap user is an admin;
others get the role from their allowlist entry (`admin` or `member`). Members can use everything
scoped to their own user; only admins see `/admin/*`. With OIDC disabled, the legacy token's
bootstrap user is an admin.

### Email trust and identity

Sugar identifies an account by its OIDC **issuer + subject** (`users.issuer`, `users.subject`),
never by email. `admit()` looks up an existing user by issuer + subject first, so once an account
has signed in, it stays bound to that subject; changing the email in Authentik later does not
change which Sugar user it is, and the email allowlist is **not** consulted again for an existing
subject. The email allowlist is admission-only, checked the first time a subject signs in.

That matters because Authentik can be configured to let people change their own email, and the
sea1 deployment sets `OIDC_TRUST_EMAILS=1` (Authentik reports `email_verified: false`). Trusting
the provider's email is only sound while Authentik's email addresses are stable and controlled by
an admin:

- If users can edit their own email in Authentik, a user who already has an Authentik account
  could change its address to an allowlisted one and be admitted as a new subject (or take over an
  allowed address). The subject binding stops an existing Sugar user from being impersonated,
  but it does not stop a new admission through a changed address.
- Mitigation on the Authentik side (recommended): a policy that prevents users from changing their
  email, or bind the Sugar application to an Authentik group and keep `FIRST_USER_EMAILS` as a
  second check. Do not leave the application's group binding open ("one binding per person") and
  rely on the email allowlist alone.
- On the Sugar side there is nothing to configure: keep `FIRST_USER_EMAILS` and
  `/admin/allowed-emails` to addresses whose Authentik owner you trust.

### Why the app uses device sign-in

Authentik's device authorization grant is not enabled on the shared `default` provider in
megarepo, and the app cannot keep a browser session. Signing in through the device grant
(a) works with any Authentik provider that allows the device code grant, (b) gives each app
install a revocable, expiring credential listed on the account page, and (c) needs no browser
on the phone for the OIDC part. Because opening a verification link is not a decision to hand a
credential to whoever started the flow, Sugar adds its own browser confirmation of the named
device (above) before issuing the credential, and the credential always expires. Persistent
user-managed tokens were removed because they are clumsy for a mobile app and one more secret to
copy around; the device flow is the only app credential. If Authentik does not offer
`device_authorization_endpoint`, the app cannot sign in until the provider allows the device code
grant (there is no fallback).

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
only `Authorization: Bearer <token>` (a device credential from device sign-in, or the legacy
`SUGAR_TOKEN`); the account API (`/me*`, `/admin*`) accepts a bearer token or a session cookie. `/healthz`, `/auth/login`, `/auth/callback`,
`/auth/device/start`, `/auth/device/token` and `/auth/device/confirm` are public at the
middleware level: the two device endpoints need no credential (the device has none yet), and
`/auth/device/confirm` checks the Sugar session itself (a signed-out browser is redirected to
sign-in; the POST requires the session and CSRF). The scheme is case-insensitive.

### Public

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /healthz` | | `200 { ok: true, version }` |
| `GET /auth/login` | `?next=/auth/device/confirm…` (optional; only that path is honoured) | `302` to the provider's authorization endpoint |
| `GET /auth/callback` | `?code=&state=` | `302 /` (or the saved `next`) with session cookie; `400`/`401`/`403` on failure |
| `POST /auth/device/start` | `{ deviceName?, client? }` (body may be empty) | `200 { deviceCode, userCode, verificationUri, verificationUriComplete, expiresIn, interval }`; `400` on bad input; `429 rate_limited` (10 starts/hour per address); `429 too_many_pending` (5 waiting per address) |
| `POST /auth/device/token` | `{ deviceCode }` | `202 { status: "pending" \| "slow_down" }`; `202 { status: "pending_confirmation", confirmId, confirmUrl, deviceName, expiresIn, tokenExpiresInDays, user }`; `200 { status: "ok", token, tokenId, expiresAt, user }`; `410 expired`; `403 denied`; `429 too_many_pending` (5 pending confirmations per user); `502 oidc_unavailable` |
| `GET /auth/device/confirm` | `?id=<confirmId>` | HTML page asking "Approve sign-in for &lt;deviceName&gt;?" with Approve/Deny forms (session required; signed out → `302 /auth/login?next=…`); `403` for another account's request; `404` unknown/decided/expired |
| `POST /auth/device/confirm` | form `{ csrf, id, decision: "approve" \| "deny" }` | `200` HTML result page; `401` without a session; `403` missing CSRF; `400` bad input; `404` unknown or another account's request; `410` already decided or expired |
| `GET /metrics` (metrics port only) | | Prometheus text exposition (see below) |

### Account (`/me*`, bearer or session)

| Method and path | Body / query | Response |
| --- | --- | --- |
| `GET /` | | Account page (HTML): signed in user, read-only list of signed-in devices (device name, client, created, expires, last used) with a Sign out button per device, and the sensor account ID form; redirects to `/auth/login` when signed out and OIDC is on |
| `GET /me` | | `200 { user: { id, email, name, role, bootstrap, accountId } }` (`accountId` is `string \| null`) |
| `PATCH /me` | `{ accountId: string \| null }` | `200 { user }`; `400 invalid_request` for a missing, non-string or invalid value |
| `POST /account/account-id` | form `{ csrf, accountId }` (session only) | `302 /` on save (an empty `accountId` clears it); `400` re-renders the account page with the error; `403` without a session or CSRF token |
| `POST /account/devices/{id}/revoke` | form `{ csrf }` (session only; `id` is the credential `tokenId`) | `302 /`; revokes that device's credential (its bearer token answers 401 from then on); `404` unknown, already revoked or another user's device; `403` without a session or CSRF token |
| `POST /auth/logout` | | `204`; ends the session |
| `GET /me/data` | `?namespace=&since=` | `200 { documents: DataDocument[], now }`; `since` filters `updatedAt > since` (delta sync) |
| `GET /me/data/{namespace}/{key}` | | `200 DataDocument`, `404` |
| `PUT /me/data/{namespace}/{key}` | `{ value, ifVersion? }` | `200 DataDocument`; `412 { error: { code: "conflict", current } }` when `ifVersion` differs; `413 payload_too_large`; `409 quota` |
| `DELETE /me/data/{namespace}/{key}` | | `204`, `404` |

`DataDocument` = `{ namespace, key, value, version, updatedAt }`. `value` is any JSON value (object,
array, string, number, boolean, null). `namespace` matches `[A-Za-z0-9._-]{1,64}`; `key` matches
`[A-Za-z0-9._:-]{1,128}`. Limits: value JSON ≤ 64 KiB; ≤ 2000 keys and ≤ 16 MiB total per user.
`version` starts at 1 and increments on every write; `ifVersion: 0` creates only if absent.

### Sensor account ID

Each user may store their own Lingo account ID (`users.account_id`, nullable) on the account page
or with `PATCH /me` (`{ "accountId": "<uuid>" }`, `null` to clear). Sugar uses it to derive the
receiver ID for NFC pairing and takeover: the first 4 ASCII bytes of the account ID read as a
big-endian uint32, the same derivation as a sensor's `accountId` → `receiverId`. A value must be
at least 4 ASCII characters (usually the 36-character dashed UUID from the app's debug screen or
the `customerProfileDetails` GraphQL response) and at most 64; surrounding whitespace is trimmed
and an empty form submission clears it. The account page form (`POST /account/account-id`) saves
and redirects to `/`. The value is a public identifier, not a secret, and is never logged.

### Admin (bearer or session, admin role)

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /admin/users` | | `200 { users: [{ id, email, name, role, bootstrap, createdAt, lastSeenAt }], allowedEmails: [{ email, role, createdAt }] }` |
| `POST /admin/allowed-emails` | `{ email, role? }` | `201 { email, role, createdAt }`; `409 exists` |
| `DELETE /admin/allowed-emails/{email}` | | `204`, `404` |

### Data API (bearer only; every result is scoped to the bearer's user)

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
- `sugar_users`, `sugar_device_tokens_active`, `sugar_sessions_active`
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
