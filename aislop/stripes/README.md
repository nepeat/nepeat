# stripes

A web page for Zebra barcode scanners, made for the DS2278 and its cradle: watch scans, read and change settings, keep profiles, make setting and pairing barcodes, take pictures, and play with the beeper and lights. Everything runs in the browser. There is no server, and nothing is sent anywhere.

## Browser and system

Chrome or Edge on a computer (WebHID, WebUSB, Web Serial). The scanner has to be in SNAPI mode, which the Scanner page shows a barcode for; in this mode it stops typing like a keyboard.

- Linux: the browser needs access to the devices. The probe page shows the udev rule.
- Windows: close 123Scan and the CoreScanner service. Pictures also need a WinUSB driver.

## Run and build

Use Node 24 and the pnpm version in `../package.json`. From this directory:

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm build      # static files in dist
pnpm single     # adds dist/stripes.html and dist/stripes-probe.html, each a whole page in one file
```

`dist` is static. Serve it over HTTPS or from localhost, where the browser allows device access.

## Simulator

Add `?simulate` to the address, or press **Simulate**, for a made-up DS2278 behind a cradle. Its panel scans example codes, sleeps, goes out of range and turns into a model with a camera.

## Probe page

`probe.html` asks a real scanner what it supports and exports the answers as JSON. Serial numbers and addresses are removed from the export; read it before sharing. `stripes-probe.html` is the same page in one file.

## What is proven

Nothing has run on a real scanner. The protocol code follows Zebra's published guide and open implementations (see [PROTOCOL.md](PROTOCOL.md), which also lists the open questions) and is tested only against the simulator, which was written from the same reading. Unproven, in particular: connecting in each USB mode, reading and writing settings, serial (SSI), pictures and video, signature capture, and whether the setting, combined and pairing barcodes are accepted.

## Checks

```sh
pnpm lint
pnpm test
pnpm browser    # the built app in Chromium against the simulator
pnpm run shots  # pictures of every page, in .data/shots
```

`browser` and `shots` use Chrome, or the file named by `CHROME`.

## Layout

| Directory | Holds |
| --- | --- |
| `src/protocol` | HID, bulk and serial links, management messages; `types.ts` is the contract |
| `src/sim` | the simulated scanner |
| `src/settings`, `src/data` | setting values, profiles, and the catalogue of settings and commands |
| `src/barcode`, `src/pairing`, `src/imager`, `src/extras`, `src/probe` | logic behind the pages of those names |
| `src/client` | the pages (Preact) and the one shared connection, `lab.ts` |
| `dev` | tours for the pictures |
| `test` | unit tests and the browser run |
