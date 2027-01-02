# Sugar for iPhone

Sugar is not a medical device and is not for medical purposes. Do not use readings or trends for treatment decisions.

Generate the project with `xcodegen generate` in this directory, open `Sugar.xcodeproj`, select the Sugar scheme and run on an iPhone simulator (iOS 17 or later). Run unit tests with Product → Test. Bundle identifier: `com.nepeat.sugar`.

## Demo and server client

The simulator starts in demo mode. Change the time window, drag on the chart to inspect a point, or pick another demo sensor from the menu at the top to see the warmup, old, low, high and ended states. Demo readings refresh every ten seconds and never contact the server, Bluetooth, or Apple Health.

Save the HTTPS base URL and bearer token in Settings, then turn off demo mode. Loopback HTTP is allowed for local development. The URL and token live in this device’s Keychain. Register sensors from Sensors → + → Enter details by hand with serial, 32 hex kAuth, 8 hex blePin, activation time, and label; the account ID comes from Settings → Sensor account. Registration adds a server record; it does not activate or take over a sensor.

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

The optional BLE reader is off by default. Turn on **Read sensor over Bluetooth** in Settings, select an active sensor and choose how it uses the sensor's single link. Readings are posted to `POST /readings` as `realtime`, `historic`, or `clinical` and deduplicated by `(sensorSerial, lifeCount, kind)`.

- **Keep connected** (default, `HeldLink`): one link for as long as the sensor lives, also in the background. The manufacturer's app gets no readings meanwhile.
- **Take turns** (`SensorEngine`): lease, cached reconnect, pull up to 90 seconds, upload, release the lease, then a 180-second cooldown. Its waits are timers, so it works only while the app is open.

### The held link

- `SugarDelegate` starts the reader at every launch. `CoreBluetoothCentral` is the app's one central manager, with the restoration identifier `com.nepeat.sugar.sensor-link`. iOS relaunches the app for a message from the sensor or a completed connect, also behind a locked screen; such a launch has no window, so nothing may depend on SwiftUI.
- `Info.plist` declares the background mode `bluetooth-central`; a build setting does not put it into the app, and without it iOS wakes the app for nothing.
- The sensor's message each minute is the only wake-up. Nothing relies on a timer firing while the app is suspended; what is due is checked when a message arrives.
- After a drop the connect request has no time limit and stays with iOS. Scanning happens only while the app is open. After three failed setups iOS is asked to start the next connect a minute later, after ten failures 5 minutes later, and 5 minutes later after three refusals of the key.
- The link's own keys and the last outgoing sequence number are kept in the Keychain while the link is up (`LinkSessionStore`), so a relaunched app reads on without a handshake. If they do not fit, the app drops the link and runs the cached reconnect.
- Setup takes 10 to 12 seconds on a live sensor, nearly all of it turning on the seven notifications. All seven stay on.
- A reading is stored in `LocalStore` before anything else happens with it, and the history position after the reading. Each reading is uploaded when it arrives: the sensor sends it a minute after the time it carries (measured: 60 to 64 s on the server), so waiting for a second one would pass two minutes. After three failures the server is tried every five minutes.
- The server lease lasts 15 minutes and is renewed after an upload. Without an answer from the server the reader goes on; another device's lease makes it let go.
- After a gap the sensor is asked once for the missed minutes and for the missed five-minute history.
- The server token, the sensor and link keys and the stored files are readable from the first unlock after a restart of the phone.

What iOS does not allow: after a swipe in the app switcher the reader stays off until the app is opened, because since iOS 26 only apps that use AccessorySetupKit are relaunched then (Apple TN3115). The same holds when Bluetooth is switched off in Settings while the app is not in memory.

The reader performs only the cached reconnect (`0x11` → Challenge → Phase 5 with stored kAuth and blePin → Phase 6, fresh per-connection keys) during routine pulls. It never runs the full certificate/ephemeral handshake, never uses NFC, and never reads credentials out of another app. Sensor credentials are user-supplied and stored by your self-hosted backend. Pairing actions (NFC activation, takeover, full handshake fallback) run only when you start them from the Pair a sensor panel.

Warmup is estimated from the sensor’s activation time and `warmupMinutes` (60-minute default for this family); readings during warmup are suppressed. Remaining wear comes from the sensor’s reported `currentLifeCount` and the configured wear duration (14-day default) and is shown in Sensors. Patch status, error codes, analyte bytes, temperature, rate, and trend are exposed in the diagnostics panel and log. Only the sensor itself ends a sensor: when it reports shutdown, termination or a failed insertion, the reader stops and marks it ended on the server. Past the wear time Sugar says so and goes on reading, showing and uploading. Retries always re-enter the cached path; in **Take turns** they back off from 3 to 60 seconds. A sensor that refuses the stored key drops the link after Phase 5; after three refusals in a row the reader slows down to one attempt every five minutes, and the status bar says so and offers **Pair again** and **Try again**. It never gives up for good, because a dropped link does not prove that the key is wrong. The refusal is remembered on the device as a digest of the credentials, so a relaunch shows the message after one refusal, and new credentials start afresh. The app declares `bluetooth-central` for iOS background BLE, but iOS controls background execution; force-quitting stops BLE until reopened. **Take turns** only helps while the manufacturer's app still has a valid pairing of its own.

### Reading the log from the Mac

```
tools/phone-log last 60    # the last 60 minutes
tools/phone-log live       # new lines as they come
```

The phone must be paired with the Mac and reachable by cable or Wi-Fi. Nothing happens on its screen.

`AppLog` is the only way to log. Each entry has a category (`bluetooth`, `pairing`, `sync`, `upload`, `app`, `sign-in`, `health`) and goes to the unified log of iOS, subsystem `com.nepeat.sugar`, and without `debug` messages to `reader.log` in Application Support, which the command copies. Use `notice` and above for what explains a gap later: connects, drops and their reasons, setup steps, app states, history requests, failures. iOS keeps `info` and `debug` only briefly.

Entries contain no readings, keys, PINs, tokens, serials or account IDs. Error texts from elsewhere may quote one, so `ReaderLog.protect` takes the known values and replaces them.

### History backfill and full resync

The sensor keeps its whole 5-minute history and sends it in pages of up to six values (about six pages per second on a live sensor) after a `historic >= lifeCount` request. The reader requests it once per connection, triggered by the patch status or, when a streaming sensor sends none after a reconnect, by the first realtime reading. The stored history position (`BackfillAnchorStore`, per sensor, on this device) is the highest life count received without a gap since the request, not the newest reading seen: the sensor also pushes its newest page on its own, and a plain maximum would skip everything that had not arrived yet. `BackfillDrain` asks again from the covered position when the stream goes quiet before the target and gives up after three silent requests, keeping the position for the next connection. In connect-and-release mode the link is not released while a backfill is draining (up to 15 minutes). With no stored position the first connection pulls the full history.

Sensors → Sensor diagnostics → Advanced → **Full resync…** resets the stored position after a confirmation and reconnects; nothing is deleted, the server and Apple Health deduplicate. A successful pairing or takeover does the same automatically.

### Connection handling and status

The reader remembers the CoreBluetooth peripheral and the advertised name per sensor on the device (`SensorLinkStore`), connects to the remembered peripheral directly (75-second deadline, the sensor accepts connections about once a minute), and otherwise scans for that name in up to three 30-second windows before reporting that the sensor was not found. Changed credentials on the server record (after a takeover) restart the reader. The Glucose tab shows a sync status bar: phase and reason, backfill progress, live/history/uploaded/pending counts, last sample and upload times, and a countdown to the next pull or retry. Errors are shown as sentences (`ReaderErrorText`), never as a bare "error N". 

Pairing strategies live behind `PairingStrategy`: `CachedReconnectStrategy` (default), `FullHandshakeStrategy` (certificate/ephemeral handshake with the installed app identity), and the NFC pairing flow (`NFCPairingService`, `BLEPairingRunner`) in Sensors → Pair a sensor.

## Pairing the sensor over NFC (fresh activation and takeover)

The manufacturer's activation is no longer required. Each scan from Sensors → **+** uses the account ID saved in Settings → Sensor account (`GET`/`PATCH /me`, also editable on the web account page at `/` and cached locally for offline use). If it is not set, the pairing sheet asks you to set it in Settings first:

- **Start new sensor** (NFC `0xA0`) starts a sensor that has never been activated. Requires NFC on the phone.
- **Take over running sensor** (NFC `0xA8` switch-receiver) rebinds a sensor that is already active. **This rotates the sensor's Bluetooth PIN and displaces the manufacturer's app**. Rescanning with the manufacturer’s app may not restore its readings.
- To reconnect a sensor already paired with Sugar, choose **… → Pair again** on its card. This uses the running-sensor flow, checking the serial before switching the receiver. **Remind me at end** and **End sensor** act on the same card, even when another sensor is selected.

Both scans derive the receiver ID from the first four characters of the account ID, check the sensor type and state over NFC before sending anything (terminated sensors are refused), and then complete the full certificate/ephemeral Bluetooth handshake with the app's own pairing credential. The sheet stays open and shows each step (NFC scan, Bluetooth handshake, save to server, full history resync) with its progress or error. The background reader is stopped for the duration so it does not compete for the sensor's single link. The BLE step makes up to five attempts with the same NFC PIN and retries discovery, connect and link failures, including a link that drops in the middle of the handshake; if it still fails, **Try again** repeats only the unfinished steps with the PIN and key already obtained, so a failed step never needs another NFC tap. The returned key and PIN are saved to your self-hosted backend: a new sensor is created, and an already-registered sensor (for example after a takeover) has its credentials updated in place. They are never logged. Until NFC pairing is validated against a real sensor, the cached reconnect (`0x11` → Challenge → Phase 5 with stored kAuth and blePin → Phase 6) stays the default reader path, and the full handshake is used only for pairing.

The vendored packages under `Packages/` are the NEPE-497 reference reader and its GPL-3 Lingclose-derived protocol fork, renamed to neutral `SensorCore` and `ProtocolKit`. The GPL-3 license is in `Packages/LICENSE.txt`; attribution notices are kept in `Packages/ProtocolKit/NOTICE.md`. Internal protocol notes may mention the sensor family; product UI, paths, and identifiers stay neutral.

## App pairing credential

`Resources/AppIdentity.json` is the app's own pairing credential (a P-256 private key, its 162-byte phone certificate, and the 65-byte public key that verifies sensor certificates), installed at startup through `AppIdentityBootstrap` → `AppIdentities.install`. The key material is published in Juggluco's `Common/src/libre3/java/tk/glucodata/LingoCredentials.java` (Juggluco is GPL-3.0-or-later, Copyright (C) 2021 Jaap Korthals Altes); it is the credential the manufacturer's own app ships to pair sensors, so committing it does not expose any per-sensor secret. Per-sensor values (kAuth, blePin, serial, account ID, receiver ID, activation time) are never committed, logged, or bundled.
