# Sugar for iPhone

Sugar is not a medical device and is not for medical purposes. Do not use readings or trends for treatment decisions.

Generate the project with `xcodegen generate` in this directory, open `Sugar.xcodeproj`, select the Sugar scheme and run on an iPhone simulator (iOS 17 or later). Run the unit tests with Product → Test. The bundle identifier is `com.nepeat.sugar`.

The simulator starts in demo mode. Change the time window, drag on the chart to inspect a point, or select the previous sensor for the empty state. Demo readings refresh every ten seconds and never go to the server or Apple Health.

To connect, save the HTTPS base URL and bearer token in Settings, then turn off demo mode. Loopback HTTP is supported for local development. The URL and token are stored together in this device’s Keychain. Register sensors from Sensors → Add sensor. Only submit credentials to a server you trust. Registration creates a server record, not a Bluetooth connection.

Sugar polls the selected sensor’s latest value and summary every 30 seconds in the foreground. Trend compares the latest reading with a point 4–10 minutes earlier. The graph retains local extrema for longer windows. Health access is optional and write-only. With authorization, Sugar checks the selected sensor’s last 14 days and writes samples using the sensor serial and life count as the sync identifier. No background collection is configured.

This client displays readings supplied by the server. It does not connect to Bluetooth devices, claim leases, perform pairing, or use NFC. The upload client is covered by a mock transport test; the app has no local hardware producer.
