# Sugar for iPhone

Sugar is not a medical device and is not for medical purposes. Do not use readings or trends for treatment decisions.

Generate the project with `xcodegen generate` in this directory, open `Sugar.xcodeproj`, select the Sugar scheme and run on an iPhone simulator (iOS 17 or later). Run the unit tests with Product → Test. The bundle identifier is `com.nepeat.sugar`.

The simulator starts in demo mode. Change the time window, drag on the chart to inspect a point, or select the previous sensor for the empty state. Demo readings refresh every ten seconds and never go to the server or Apple Health.

To connect, save the HTTPS base URL and bearer token in Settings, then turn off demo mode. Loopback HTTP is supported for local development. The URL and token are stored together in this device’s Keychain. Register sensors from Sensors → Add sensor. Only submit credentials to a server you trust. Registration creates a server record, not a Bluetooth connection.

Sugar polls the selected sensor’s latest value and summary every 30 seconds in the foreground. Trend compares the latest reading with a point 4–10 minutes earlier. The graph retains local extrema for longer windows. Health access is optional and write-only. With authorization, Sugar checks the selected sensor’s last 14 days and writes samples using the sensor serial and life count as the sync identifier. No background collection is configured.

This client displays readings supplied by the server. It does not connect to Bluetooth devices, claim leases, perform pairing, or use NFC. The upload client is covered by a mock transport test; the app has no local hardware producer.

## Sensor lifecycle

Activate new sensors in the manufacturer’s app first. Registering an existing sensor does not transfer ownership. Fresh activation, takeover, device telemetry, radio recovery and direct history retrieval are deferred pending a supported device interface and separate hardware validation. A future device adapter should supply timestamped readings and confirmed lifecycle events separately from the estimates below.

Sugar estimates warmup and wear from the server’s activation time, warmup minutes (60 if missing or zero) and wear duration (default 14 days). It excludes warmup and out-of-wear readings from the chart, statistics and Health. Sensors shows the estimated end date and last reading time. Select an active sensor to schedule a local reminder or explicitly mark it ended on the server. An estimate never changes server state. Reminders are local, not alarms, and may be delayed or suppressed by iOS.

Foreground server requests retry after 3, 6, 12, 24, 48 and then 60 seconds, returning to 30-second polling after success. iOS can suspend the app in the background; there is no continuous polling guarantee. On return the app refreshes the selected window and, when authorized, reconciles up to 14 days of server history with Health.
