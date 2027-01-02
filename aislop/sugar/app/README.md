# Sugar for iPhone

Sugar is not a medical device and is not for medical purposes. Do not use readings or trends for treatment decisions.

Generate the project with `xcodegen generate` in this directory, open `Sugar.xcodeproj`, select the Sugar scheme and run on an iPhone simulator (iOS 17 or later). Run unit tests with Product → Test. Bundle identifier: `com.nepeat.sugar`.

## Demo and server client

The simulator starts in demo mode. Change the time window, drag on the chart to inspect a point, or select the previous sensor for the empty state. Demo readings refresh every ten seconds and never contact the server, Bluetooth, or Apple Health.

Save the HTTPS base URL and bearer token in Settings, then turn off demo mode. Loopback HTTP is allowed for local development. The URL and token live in this device’s Keychain. Register sensors from Sensors → Add sensor with serial, account ID, 32 hex kAuth, 8 hex blePin, activation time, and label. Registration adds a server record; it does not activate or take over a sensor.

Sugar polls the selected sensor’s latest value and summary every 30 seconds in the foreground. Failed requests retry with 3-second exponential backoff capped at 60 seconds. The graph keeps local extrema for long windows. Health access is optional and write-only; with authorization, Sugar reconciles up to 14 days of server history into Apple Health using `<sensorSerial>:<lifeCount>` as the sync identifier.

## App icon

`Assets.xcassets/AppIcon.appiconset/AppIcon.png` is a single 1024×1024 opaque sRGB image for iOS 17+; `project.yml` compiles the catalog and sets `ASSETCATALOG_COMPILER_APPICON_NAME` to `AppIcon`. The icon is a gold gradient tile with three cream sugar cubes — two side by side with a third resting across their seam — and a soft shadow underneath. The geometry, palette and shading live in `icon/generate_icon.py`, which writes both the PNG and the matching vector source `icon/AppIcon.svg`:

```
python3 icon/generate_icon.py
```

Rebuilds are byte-identical. The icon uses no text or sensor branding.

## Sensor reader

The optional BLE reader is off by default. Enable it in Settings, choose **Connect and release** (default: lease, cached reconnect, pull up to 90 seconds, upload, release lease, then 180-second cooldown) or **Hold** (keep the link and stream), and select an active sensor. Each pull cycle takes a server lease with `POST /sensors/{serial}/lease` before touching Bluetooth and releases it with `DELETE /sensors/{serial}/lease` afterward, even when capture or upload fails. Readings are posted to `POST /readings` as `realtime`, `historic`, or `clinical` and deduplicated by `(sensorSerial, lifeCount, kind)`. Backfill anchors advance only after an accepted upload; failed uploads stay queued in memory for the next cycle.

The reader performs only the cached reconnect (`0x11` → Challenge → Phase 5 with stored kAuth and blePin → Phase 6, fresh per-connection keys). It never runs the full certificate/ephemeral handshake, never uses NFC, and never reads credentials out of another app. Sensor credentials are user-supplied and stored by your self-hosted backend.

Warmup is estimated from the sensor’s activation time and `warmupMinutes` (60-minute default for this family); readings during warmup are suppressed. Remaining wear comes from the sensor’s reported `currentLifeCount` and the configured wear duration (14-day default) and is shown in Sensors. Patch status, error codes, analyte bytes, temperature, rate, and trend are exposed in the diagnostics panel and log. End-of-wear or terminal errors stop the reader, show attention in the UI, and mark the sensor ended on the server. Connection loss drops the link; retries use 3-second doubling backoff to 60 seconds and always re-enter the cached path. The app declares `bluetooth-central` for iOS background BLE, but iOS controls background execution; force-quitting stops BLE until reopened. Connect-and-release is the recommended coexistence mode.

Fresh pairing and takeover are deferred in v1. `PairingStrategy` has `CachedReconnectStrategy` now and `DeferredActivationStrategy` as a documented placeholder for future NFC activation/takeover, which requires hardware validation and explicit approval. Activate a fresh sensor in the manufacturer’s app first; this app does not perform activation, PIN rotation, or full pairing.

The vendored packages under `Packages/` are the NEPE-497 reference reader and its GPL-3 Lingclose-derived protocol fork, renamed to neutral `SensorCore` and `ProtocolKit`. The GPL-3 license is in `Packages/LICENSE.txt`; attribution notices are kept in `Packages/ProtocolKit/NOTICE.md`. Internal protocol notes may mention the sensor family; product UI, paths, and identifiers stay neutral.
