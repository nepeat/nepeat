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
pnpm build      # dist/index.html, the whole app in one file, and the forwarding probe.html
```

Serve `dist` over HTTPS or from localhost, or open `index.html` from the disk.

## Simulator

Add `?simulate` to the address, or press **Simulate**, for a made-up DS2278 behind a cradle. Its panel holds the trigger, scans example codes, sleeps, goes out of range and turns into a model with a camera.

## Connection

`src/client/lab.ts` holds the one connection for all pages: the HID device for reports, its USB interface for pictures, or one serial port. Nothing else asks for devices or opens them. The picture interface stays open for all pages, and everything comes back after unplugging.

WebUSB has its own permission, which a WebHID permission does not cover. So Chrome asks once more before the first picture, with only that product in the list. After that the permission is reused.

## Photo mode

**Photo** on the Imager page keeps the scanner in a picture mode: holding its trigger aims, letting go takes one picture. **Take picture** does the same with the mouse, a finger, Space or Enter; letting go outside it or pressing Escape takes none. Leaving the page, hiding the tab and errors put the scanner back to barcodes. After unplugging, or a page that was closed hard, the next connection does. [PROTOCOL.md](PROTOCOL.md#photo-mode) says how this works on the wire.

Zebra's guide says that the DS2278 sends no pictures, so this needs another model. Only the simulator has run it.

## Probe page

`#probe` asks the connected scanner what it supports and which commands it follows. "Trace", there and on other pages, exports the answers and all reports as JSON. Serial number and own Bluetooth address are masked unless switched off; read the file before sharing. `probe.html` forwards to this page.

## What is proven

On a real CR2278 cradle with a DS2278: connecting in SNAPI mode, reading attributes, also long ones. The cradle answers for itself, so the Settings page shows its settings and not those of the scanner. Signature scans arrive in parts.

Everything else has only run against the simulator, which was written from the same reading of the protocol: see "Open" in [PROTOCOL.md](PROTOCOL.md).

## Checks

```sh
pnpm lint
pnpm test
pnpm run check   # types, lint and both suites together; only changed tests for a test-only change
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
| `src/client` | the pages (Preact) and the one shared connection, `lab.ts`; styled with Tailwind's classes from `../frontend/src/theme.css` and the parts in `../frontend/src/parts.tsx`; what is printed is in `paper.css` |
| `dev` | tours for the pictures |
| `test` | unit tests and the browser run |
