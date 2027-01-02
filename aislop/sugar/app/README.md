# Sugar for iPhone

Sugar is not a medical device and is not for medical purposes. Do not use readings or trends for treatment decisions.

Generate the project with `xcodegen generate` in this directory, open `Sugar.xcodeproj`, select the Sugar scheme and run on an iPhone simulator (iOS 17 or later). Run unit tests with Product → Test. Bundle identifier: `com.nepeat.sugar`.

## Demo and server client

The simulator starts in demo mode. Change the time window, drag on the chart to inspect a point, or pick another demo sensor from the menu at the top to see the warmup, old, low, high and ended states. Demo readings refresh every ten seconds and never contact the server, Bluetooth, or Apple Health.

Save the HTTPS base URL and bearer token in Settings, then turn off demo mode. Loopback HTTP is allowed for local development. The URL and token live in this device’s Keychain. Register sensors from Sensors → Add sensor with serial, 32 hex kAuth, 8 hex blePin, activation time, and label; the account ID comes from Settings → Sensor account. Registration adds a server record; it does not activate or take over a sensor.

Sugar polls the selected sensor’s latest value and summary every 30 seconds in the foreground. Failed requests retry with 3-second exponential backoff capped at 60 seconds. The graph keeps local extrema for long windows. Health access is optional and write-only; with authorization, Sugar reconciles up to 14 days of server history into Apple Health using `<sensorSerial>:<lifeCount>` as the sync identifier.

## Reading states

- From 6 minutes the number turns grey and its age replaces the unit. The trend goes away after 10 minutes. From 15 minutes the number becomes a dash with the last value and its age below it.
- Readings outside the target range (Settings, default 70 to 180 mg/dL) are coloured and labelled **Low** or **High**. The chart shows the range as a faint band.
- The trend compares the newest reading with one 4 to 10 minutes older: rising or falling from 1 mg/dL per minute, fast from 2.
- Without the server, Sugar shows the last selected sensor and its saved readings under "Offline · saved data".

## App icon

`Assets.xcassets/AppIcon.appiconset/AppIcon.png` is a single 1024×1024 opaque sRGB image for iOS 17+; `project.yml` compiles the catalog and sets `ASSETCATALOG_COMPILER_APPICON_NAME` to `AppIcon`. The icon is a gold gradient tile with three cream sugar cubes — two side by side with a third resting across their seam — and a soft shadow underneath. The geometry, palette and shading live in `icon/generate_icon.py`, which writes both the PNG and the matching vector source `icon/AppIcon.svg`:

```
python3 icon/generate_icon.py
```

Rebuilds are byte-identical. The icon uses no text or sensor branding.

## Sensor reader

The optional BLE reader is off by default. Turn on **Read sensor over Bluetooth** in Settings, choose **Take turns** (default: lease, cached reconnect, pull up to 90 seconds, upload, release lease, then 180-second cooldown) or **Keep connected** (keep the link and stream), and select an active sensor. Each pull cycle takes a server lease with `POST /sensors/{serial}/lease` before touching Bluetooth and releases it with `DELETE /sensors/{serial}/lease` afterward, even when capture or upload fails. Readings are posted to `POST /readings` as `realtime`, `historic`, or `clinical` and deduplicated by `(sensorSerial, lifeCount, kind)`. Readings are uploaded every few seconds while the link is up (not only when it is released), the lease is renewed during a long hold, and failed uploads stay queued for the next attempt.

The reader performs only the cached reconnect (`0x11` → Challenge → Phase 5 with stored kAuth and blePin → Phase 6, fresh per-connection keys) during routine pulls. It never runs the full certificate/ephemeral handshake, never uses NFC, and never reads credentials out of another app. Sensor credentials are user-supplied and stored by your self-hosted backend. Pairing actions (NFC activation, takeover, full handshake fallback) run only when you start them from the Pair a sensor panel.

Warmup is estimated from the sensor’s activation time and `warmupMinutes` (60-minute default for this family); readings during warmup are suppressed. Remaining wear comes from the sensor’s reported `currentLifeCount` and the configured wear duration (14-day default) and is shown in Sensors. Patch status, error codes, analyte bytes, temperature, rate, and trend are exposed in the diagnostics panel and log. End-of-wear or terminal errors stop the reader, show attention in the UI, and mark the sensor ended on the server. Connection loss drops the link; retries use 3-second doubling backoff to 60 seconds and always re-enter the cached path. A sensor that refuses the stored key drops the link after Phase 5; after three refusals in a row the reader slows down to one attempt every five minutes, and the status bar says so and offers **Pair again** and **Try again**. It never gives up for good, because a dropped link does not prove that the key is wrong. The refusal is remembered on the device as a digest of the credentials, so a relaunch shows the message after one refusal, and new credentials start afresh. The app declares `bluetooth-central` for iOS background BLE, but iOS controls background execution; force-quitting stops BLE until reopened. **Take turns** is the recommended coexistence mode.

### History backfill and full resync

The sensor keeps its whole 5-minute history and sends it in pages of up to six values (about six pages per second on a live sensor) after a `historic >= lifeCount` request. The reader requests it once per connection, triggered by the patch status or, when a streaming sensor sends none after a reconnect, by the first realtime reading. The stored history position (`BackfillAnchorStore`, per sensor, on this device) is the highest life count received without a gap since the request, not the newest reading seen: the sensor also pushes its newest page on its own, and a plain maximum would skip everything that had not arrived yet. `BackfillDrain` asks again from the covered position when the stream goes quiet before the target and gives up after three silent requests, keeping the position for the next connection. In connect-and-release mode the link is not released while a backfill is draining (up to 15 minutes). With no stored position the first connection pulls the full history.

Sensors → Sensor diagnostics → Advanced → **Full resync…** resets the stored position after a confirmation and reconnects; nothing is deleted, the server and Apple Health deduplicate. A successful pairing or takeover does the same automatically.

### Connection handling and status

The reader remembers the CoreBluetooth peripheral and the advertised name per sensor on the device (`SensorLinkStore`), connects to the remembered peripheral directly (75-second deadline, the sensor accepts connections about once a minute), and otherwise scans for that name in up to three 30-second windows before reporting that the sensor was not found. Changed credentials on the server record (after a takeover) restart the reader. The Glucose tab shows a sync status bar: phase and reason, backfill progress, live/history/uploaded/pending counts, last sample and upload times, and a countdown to the next pull or retry. Errors are shown as sentences (`ReaderErrorText`), never as a bare "error N". The reader log is mirrored to the unified log (subsystem `com.nepeat.sugar`, category `reader`); it carries no keys, PINs or sensor identifiers.

Pairing strategies live behind `PairingStrategy`: `CachedReconnectStrategy` (default), `FullHandshakeStrategy` (certificate/ephemeral handshake with the installed app identity), and the NFC pairing flow (`NFCPairingService`, `BLEPairingRunner`) in Sensors → Pair a sensor.

## Pairing the sensor over NFC (fresh activation and takeover)

The manufacturer's activation is no longer required. Sensors → **Pair a sensor** runs one NFC scan with the account ID saved in Settings → Sensor account (`GET`/`PATCH /me`, also editable on the web account page at `/` and cached locally for offline use). If it is not set, the pairing sheet asks you to set it in Settings first:

- **Activate new sensor** (NFC `0xA0`) starts a sensor that has never been activated. Requires NFC on the phone.
- **Take over active sensor** (NFC `0xA8` switch-receiver) rebinds a sensor that is already active. **This rotates the sensor's Bluetooth PIN and displaces the manufacturer's app**: it shows "reconnecting" or stops updating until an NFC rescan in that app. There is no verified return path for every app version, so treat a takeover as one-directional until the manufacturer app has rescanned.

Both scans derive the receiver ID from the first four characters of the account ID, check the sensor type and state over NFC before sending anything (terminated sensors are refused), and then complete the full certificate/ephemeral Bluetooth handshake with the app's own pairing credential. The sheet stays open and shows each step (NFC scan, Bluetooth handshake, save to server, full history resync) with its progress or error. The background reader is stopped for the duration so it does not compete for the sensor's single link. The BLE step makes up to five attempts with the same NFC PIN and retries discovery, connect and link failures, including a link that drops in the middle of the handshake; if it still fails, **Try again (no NFC scan needed)** repeats only the unfinished steps with the PIN and key already obtained, so a failed step never needs another NFC tap. The returned key and PIN are saved to your self-hosted backend: a new sensor is created, and an already-registered sensor (for example after a takeover) has its credentials updated in place. They are never logged. Until NFC pairing is validated against a real sensor, the cached reconnect (`0x11` → Challenge → Phase 5 with stored kAuth and blePin → Phase 6) stays the default reader path, and the full handshake is used only for pairing.

The vendored packages under `Packages/` are the NEPE-497 reference reader and its GPL-3 Lingclose-derived protocol fork, renamed to neutral `SensorCore` and `ProtocolKit`. The GPL-3 license is in `Packages/LICENSE.txt`; attribution notices are kept in `Packages/ProtocolKit/NOTICE.md`. Internal protocol notes may mention the sensor family; product UI, paths, and identifiers stay neutral.

## App pairing credential

`Resources/AppIdentity.json` is the app's own pairing credential (a P-256 private key, its 162-byte phone certificate, and the 65-byte public key that verifies sensor certificates), installed at startup through `AppIdentityBootstrap` → `AppIdentities.install`. The key material is published in Juggluco's `Common/src/libre3/java/tk/glucodata/LingoCredentials.java` (Juggluco is GPL-3.0-or-later, Copyright (C) 2021 Jaap Korthals Altes); it is the credential the manufacturer's own app ships to pair sensors, so committing it does not expose any per-sensor secret. Per-sensor values (kAuth, blePin, serial, account ID, receiver ID, activation time) are never committed, logged, or bundled.
