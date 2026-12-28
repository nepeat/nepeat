# Scanning

`ScanPanel({ label, onCode })` in `../scanner.tsx` is the only thing a page needs.
It calls `onCode` with one code at a time. If `onCode` returns a promise, the next
code waits for it, so quick scans are not lost.

`decode(photo)` in `../decoder.ts` reads the code in a photo, or gives `null`. It
never starts the camera.

## Sources

| Source | File | Works |
| --- | --- | --- |
| Camera | `camera.tsx` | After a tap on **Open camera**. Nothing for it loads before that. It stops when it is closed, when the tab is hidden and when the page is left, and stays on into the next step of the same flow. A page that is done after one thing passes `closeCameraAfter`, as the Move page does. |
| Hardware scanner | `keys.ts` | Whenever the panel is on the page. No field has to be selected. |
| Typing | `CodeEntry` in `../ui.tsx` | Always |

Each source hands over a list of codes through a `Report` function. A reader that
sees many tags at once, such as RFID, can be added as one more source that
reports a longer list.

`codes.ts` gives a code the same form from every source. UPC-A, and EAN-13 with a
leading zero, become 12 digits. UPC-E is written in full when the scanner or
camera says that it is UPC-E. AIM codes and control characters are removed. Only the
separators in a message such as `[)>…06…` stay, because its values run into each other
without them. A scanner that types cannot send them.

## Camera

- Only the part of the picture that is on the screen is read, at full resolution
  up to 1280 pixels.
- A worker reads each frame in two passes. `stripes.ts` finds the bars of linear
  codes and straightens them, because ZXing reads those only along rows and
  columns. ZXing then reads QR, Data Matrix and Aztec codes from the whole frame.
  Every fourth frame is read thoroughly, which also finds light codes on a dark label.
- If nothing was read and ZXing reports a failed QR, `pole.ts` looks for three
  finder marks. It checks the black and white runs (1:1:3:1:1) across and down,
  then picks one right-angled group. A failed outline can span two adjacent copies
  or have no area, so it does not say where to sample.
- On a Pole label the top edge of the QR runs along the cylinder. The marks of a
  25-module code are 18 modules apart. The reader bends the sampling grid along
  that edge, leaving the finder rows fixed. A shorter projected edge indicates a
  steeper view; skew also helps correct a square turned away from the camera.
  ZXing gets at most two 120 × 120 crops, one for each direction of the bend.
  Only a valid QR containing a complete inventory address counts. Its corners go
  back through the same mapping for aiming and drawing the outline.
- On a thorough pass that still has no result, look for a failed QR or Aztec
  grid or a patch with repeated edges in both directions. Only then does the
  worker load `recover.ts`. The camera reads on while that loads, and uses it
  from the next thorough pass. It evens out the lighting in that crop by measuring
  the local mean and contrast, tries smoothing dots and noise, and gives small
  marks another look at double size. The video keeps playing.
- `grid.ts` fits one square of 14–49 modules. It moves the corners and bends the
  rows and columns to line up the fixed patterns (for example QR timing lines
  and the Aztec bullseye) and maximise contrast at the centres of data modules.
  At least 86% of the fixed pattern must match. Only those fixed marks are
  redrawn; data comes from the picture, never a dictionary or the inventory.
  ZXing checks the result at up to three thresholds. A valid Data Matrix or Aztec
  also needs 25% of its error correction unused (UEC). A damaged Aztec in the
  benchmark passed the checksum with the wrong text and just 14% left. A QR has
  more check words, and a logo in its middle is meant to use them up, so only
  1-L, 1-M and 2-L need 15%: the standard keeps some of theirs back as well. The dedicated inventory-only pole pass
  still checks the complete address as before.
- For moving glare the worker keeps at most two 224 × 224 greyscale patches
  from missed camera retries, never from photos. `stack.ts` matches edge
  directions in both patches to the latest one, allowing up to eight pixels
  of movement. If both matches are close, average just the unsaturated looks
  at each pixel and try the same matrix reader again. Clear the patches on a
  read, a missing target, a change of camera session or 1.5 seconds without
  a thorough frame. This cannot see through a reflection that stays put.
- Formats: QR, Data Matrix, Aztec, UPC-A, UPC-E, EAN-13, EAN-8, Code 128 and
  Code 39.
- `aim.ts` picks the code under the centre, or else the nearest one. A code beside
  the centre has to stay the nearest for 0.3 seconds. Linear codes must read the
  same in two frames.
- A label can hold several codes for one thing, some with its address and some with
  its code alone. `labelKey` in `src/shared/codes.ts` is the same for all of them, so
  they count as one here, in a photo and in the `barcodes` tool of an assistant. From a
  scanner that types, another code of the same label within a second is left out. The same
  code twice is still two scans.

## Hardware scanners

A scanner that types is told apart from a person by its speed. It should send
Enter after each code. Without Enter, only codes of 6 or more characters are
recognised, and only from a fast scanner. A scan is taken out of the field that
was selected, and its Enter presses nothing.

### Zebra handhelds

None of this has been tested on a real Zebra device.

In DataWedge, create a profile named `binventory` with these settings:

| Section | Setting | Value |
| --- | --- | --- |
| Profile | Associated apps | `com.android.chrome`, activity `*` |
| Barcode input | Enabled, Hardware trigger | On |
| Barcode input > Decoders | On | QR Code, Datamatrix, Aztec, Code 128, Code 39, UPC-A, UPC-E0, EAN-13, EAN-8 |
| Barcode input > Decoders | Off | All others |
| Decoder params > UPC-A | Report Check Digit | On |
| Decoder params > UPC-A | Preamble | Preamble Sys Char |
| Decoder params > UPC-E0 | Convert UPCE0 To UPCA | On |
| Scan params | Code ID Type | Code ID Type Aim. None also works. |
| Keystroke output | Enabled | On |
| Keystroke output | Action key character | None |
| Keystroke output | Inter character delay | 0 ms |
| Keystroke output > Key event options | **Send Characters as Events** | **On** |
| Keystroke output > Key event options | Send Enter as string, Send Tab as string, Send Control Characters as Events | Off |
| Keystroke output > Key event options | Key event delay | 0 ms |
| Keystroke output > Basic data formatting | Enabled, Send data, **Send ENTER key** | **On** |
| Keystroke output > Basic data formatting | Prefix, Suffix | Empty |
| Intent output, IP output | Enabled | Off |

If characters go missing, raise **Key event delay** in small steps. Above about
50 ms per character, a scan looks like typing and is not recognised. A page
cannot start a scan this way. Use the trigger.

## Benchmark

The benchmark draws codes as a phone camera would see them, with perspective,
blur, noise and dim light. Pole cases intersect camera rays with a cylinder,
not the approximation the reader uses. Each picture shows either three copies
of a QR or one full strip of Code 128, so a strip cannot score a QR hit.
The same numbers always give the same pictures.

```sh
pnpm install
pnpm --dir bench install
pnpm exec tsx bench/run.ts 3 200    # pictures per condition and code type, first picture number
pnpm exec vite bench --host         # the same pictures in a browser, for example on a phone
```

To compare two versions on the very same pictures, pass the path to a saved
copy of `read.ts` after the two numbers. Keep its relative imports available
and use the same installation of zxing-wasm. Add `--thorough` after that path
to measure the fourth frame rather than the normal pass.

```sh
pnpm exec tsx bench/hostile-run.ts 6 500 /path/to/before/read.ts
pnpm exec tsx bench/hostile-run.ts 2500 19000 - --stress
pnpm exec tsx bench/hostile-run.ts 8 910 /path/to/before/read.ts --video
```

The first command counts correct reads on identical 640 × 480 pictures in
QR, Aztec, Data Matrix order. Conditions include single faults and pairs.
The stress run makes two sets of 2,500 small targets, starting at seed 19000:
random patterns with or without finder marks, then codes with flipped cells.
It fails if any other text or format is read. Change the starting seed for
another set. Passing is not proof that a wrong read is impossible.
`--video` counts clips read within four thorough frames, moving the reflection
and the label between frames. With `--stress --video` the two random sets
also get three positions of a reflection. `tested` counts the patches that
passed the match and restoration checks and were offered to the reader.

### With cylinders

Node 22.24, Xeon (Skylake), three repeats from 200: 777 pictures, including 18
without codes. Times include empty frames; hit rates count only pictures with
a target. The machine was shared and busy. These are not phone timings.

| Pictures | Before | With pole retry | Before median / p95 | With retry median / p95 |
| --- | ---: | ---: | ---: | ---: |
| All | 562/759 | 643/759 | 27.6 / 121.3 ms | 27.8 / 115.1 ms |
| Without cylinders | 544/654 | 544/654 | 27.1 / 124.2 ms | 26.6 / 111.7 ms |
| Pole QR | 9/96 | 90/96 | 29.4 / 84.1 ms | 41.1 / 122.1 ms |
| Whole pole barcode | 9/9 | 9/9 | | |

Both readers returned the same three wrong retail numbers and no wrong pole
codes. Five of the six remaining QR misses were at turns of −20° or 30° around
the pole. Aim at one square, not the space between two.

### Earlier results without cylinders

These results are from 672 pictures on a virtual machine with an Intel Xeon
(Skylake) processor, under Node 22. They are not from a phone. Work that the
browser's canvas does in the app is not timed.

|  | this module | before this module | zxing-wasm alone | zxing-wasm twice, turned 45° | rxing-wasm | zbar-wasm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **All pictures** | 83% | 49% | 66% | 80% | 53% | 44% |
| Wrong codes | 3 | 4 | 4 | 9 | 52 | 3 |
| Median time | 28.0 ms | 19.9 ms | 31.2 ms | 83.5 ms | 144.7 ms | 101.8 ms |
| 95% are faster than | 59.1 ms | 38.8 ms | 94.3 ms | 172.8 ms | 575.0 ms | 183.9 ms |
| QRCode | 91% | 83% | 89% | 92% | 85% | 80% |
| DataMatrix | 91% | 84% | 87% | 91% | 83% | 0% |
| Aztec | 84% | 65% | 84% | 84% | 8% | 0% |
| Code128 | 83% | 33% | 58% | 80% | 53% | 54% |
| Code39 | 75% | 28% | 49% | 72% | 48% | 54% |
| UPCA | 78% | 25% | 47% | 70% | 45% | 58% |
| EAN13 | 78% | 26% | 49% | 72% | 46% | 59% |
| facing | 100% | 90% | 100% | 100% | 90% | 71% |
| tilt 45 sideways | 100% | 43% | 100% | 100% | 86% | 62% |
| tilt 60 sideways | 76% | 24% | 57% | 57% | 33% | 33% |
| tilt 45 back | 100% | 81% | 100% | 100% | 86% | 71% |
| tilt 60 back | 95% | 62% | 95% | 95% | 76% | 71% |
| rotated 30 | 100% | 43% | 43% | 100% | 24% | 43% |
| rotated 45 | 100% | 43% | 43% | 100% | 29% | 14% |
| rotated 60 | 100% | 38% | 43% | 100% | 29% | 33% |
| rotated 45, tilt 45 | 100% | 43% | 43% | 100% | 19% | 14% |
| blur 1.5 px | 100% | 38% | 76% | 76% | 57% | 67% |
| blur 2.5 px | 14% | 0% | 14% | 24% | 10% | 0% |
| moving 5 px | 52% | 43% | 52% | 52% | 38% | 14% |
| dim | 100% | 76% | 43% | 48% | 24% | 0% |
| dark | 29% | 29% | 10% | 14% | 0% | 0% |
| 0.7 of normal size | 100% | 33% | 100% | 100% | 71% | 71% |
| 0.5 of normal size | 76% | 10% | 76% | 76% | 52% | 67% |
| 0.4 of normal size | 29% | 0% | 29% | 33% | 29% | 5% |
| five codes | 100% | 38% | 100% | 100% | 95% | 71% |
| five codes, middle one rotated 40 | 100% | 38% | 43% | 100% | 29% | 19% |
| three stacked codes | 100% | 0% | 100% | 100% | 100% | 100% |

In desktop browsers on the same machine, with 224 pictures, this module took a
median of 24 ms per frame in Chromium 161 and 23 ms in WebKit 27.2.

A normal linear code has bars 3 pixels wide in these pictures, and a normal
QR code has dots 5 pixels wide. "Before this module" is the first scanner: the
whole camera picture at 1280 pixels, one code, with ZXing's default settings.

ZXing stays the decoder. ZBar and rxing read fewer codes and take longer here, and
ZBar has no Data Matrix or Aztec. Finding and straightening the bars reads
diagonal codes in a third of the time of reading each frame twice. Aztec adds
about 1 ms per frame. iOS Safari may not have BarcodeDetector, and this machine
has none to measure, so it is not used. The page above includes it where it exists.

## Not tested on real devices

- **iPhone:** the camera in Safari, time per frame, small codes held close to the
  lens, and the light button.
- **Zebra:** whether Chrome passes scans to a page with no field selected, whether
  a long address arrives complete at 0 ms, and whether the AIM code arrives.
- **Other USB and Bluetooth scanners:** their real typing speed.
