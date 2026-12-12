# HP 9815A

Print FizzBuzz or a low-resolution portrait of Emma on the 9815A's 16-character thermal paper. The native executable and browser panel share a Rust MC6800, memory map, printer electronics and keystroke interpreter. The 9815A uses programmable RPN keystrokes. Its 16 KiB ROM address window is separate from user program storage. The stock portrait fills 472 of 472 user steps. With memory option 001 the larger portrait uses 2,004 of 2,008 steps. [HP operating and programming manual](https://oz9wtn.synology.me/~bernhard/HP-museeumV8/data/cd03/manuals/9815ausr.pdf)

## Run it

From this directory, with Rust and Cargo installed, these commands print a transcript to the terminal and save a one-bit paper roll as a portable bitmap (PBM).

```sh
cargo run --release -- fizzbuzz --paper fizzbuzz.pbm
cargo run --release -- emma --paper emma.pbm
cargo run --release -- examples/emma-expanded.txt --expanded --paper emma-large.pbm
cargo run --release -- diagnostic --key 27 --paper diag.pbm
```

The diagnostic boots our test firmware, prints a heading and waits for a key interrupt. Octal 27 is the physical **5** key. The second line should read `KEY 27`. For a user-supplied, address-ordered 16,384-byte image covering $4000–$7FFF, use `cargo run --release -- rom image.bin --steps 1000000 --paper rom.pbm`. The reset vector occupies the last two bytes. Omit `--paper` when testing firmware that produces no paper.

For the browser, install the WebAssembly standard library for your Rust toolchain. With rustup, run the following commands. The build script also uses Python 3.

```sh
rustup target add wasm32-unknown-unknown
./build-web.sh
python3 -m http.server 9815 --bind 127.0.0.1 --directory web
```

Open [the local panel](http://127.0.0.1:9815/). FizzBuzz prints 1 through 100 on startup. Select **Emma · four strips**, press **Run program**, then **Inspect paper → Join strips**. This trims the blank cut lines and places the actual printed strips side by side. **Save PNG** exports whichever view is open. **Emma · two strips** runs with stock memory. The faceplate and keyboard use the unit's case proportions, key groups, shifted legends and key layout as visual references. [Front-panel and key photographs](https://www.oldcalculatormuseum.com/hp9815a.html) · [Hardware photographs](https://madrona.ca/e/eec/calcs/HP9815A.html)

Edit the source under the program controls, import a local file or feed the CLI a file path or stdin (`-`). [FizzBuzz](examples/fizzbuzz.keys) illustrates the emulator's source notation, including symbolic branch labels. [Emma's sheet](examples/emma.txt) contains the physical keystrokes for the portrait. To generate a new key sheet and preview, install Pillow and run `python3 portrait.py photo.jpg output`, optionally adding `--expanded`. The converter selects glyphs from the same printer ROM table the calculator uses.

## Direct-dot Emma

Choose **Emma · direct dots (custom ROM)** and press **Run program**, or open [the local direct-dot demo](http://127.0.0.1:9815/?demo=emma-dots). It prints for about 15.4 seconds, then **Inspect paper → Join strips** assembles the image. On the CLI, run `cargo run --release -- emma-dots --paper emma-dots.pbm` to export the physical roll. Add `--fast` for a batch export.

The thermal head has 80 heaters. Stock alpha printing selects 5 × 7 characters from a ROM font. I found no documented stock keystroke for supplying a bitmap. This demo boots replacement MC6800 firmware that supplies its own row buffer. It retains HP's shift, pulse and density-splitting routines, with two changes to keep interrupts masked and return after each scan. Each group containing more than ten black dots uses HP's split heating pass. Execution and timing have been tested in the emulator. Physical hardware would need a way to execute the custom machine code. [HP printer circuitry, fig. 26A](https://patents.google.com/patent/US4089059A/en) · [HP printer firmware listing](https://patentimages.storage.googleapis.com/aa/6f/3e/4833abe1a35c1e/US4089059.pdf#page=293)

The [source bitmap](examples/emma-dots.pbm) contains 160 × 176 independently chosen dots (3,520 bytes). The ROM prints two 80-dot-wide strips, separated by ten blank feeds. The joined canvas preserves the emulator's one spacer column after each five heaters, giving 192 × 176 displayed pixels. The earlier four-strip portrait has 53 × 37 character choices. Regenerate the bitmap with `python3 portrait.py photo.jpg examples/emma-dots --dots`, optionally with `--crop L T R B`, then rebuild. The tests compare all 28,160 addressable image dots with the source and walk a single dot across every heater.

## Hardware evidence

HP's patent gives the overall hardware block diagram in fig. 4, firmware organization in fig. 5 and memory maps in figs. 6–10. The trace of the physical machine also shows A15 disconnected and the processor, ROM selects and I/O wiring. [HP patent drawings](https://patentimages.storage.googleapis.com/aa/6f/3e/4833abe1a35c1e/US4089059.pdf) · [Traced 9815A schematics](https://madrona.ca/e/eec/calctd/HP9815A.pdf)

| Part | Implementation and check |
| --- | --- |
| MC6800 and address decoding | Reset and interrupt vectors, stack frames, direct/indexed/extended access and A15 mirroring are exercised by machine code. Boundary tests check basic RAM through $02FF and expanded RAM through $08FF (fig. 8). |
| Keyboard and display | The panel passes the fig. 29 six-bit physical key positions to the diagnostic. A key wakes the CPU from WAI. Firmware reads the active-low input, acknowledges it, prints the key code, writes the display and executes RTI. The test exercises all 64 possible codes. Display persistence and scan timing are approximate. |
| Thermal printer | Both demos execute HP's published printer routine at $6034. Its writes clock a 20-bit shift register, select the four strobe groups and advance paper. Tests cover all 16 character positions and dense rows. Each stored scan line has 80 heating sites. PBM and canvas output add one horizontal spacer per five-dot group. [Figs. 20–26 and the printer listing](https://patentimages.storage.googleapis.com/aa/6f/3e/4833abe1a35c1e/US4089059.pdf#page=286) |
| Actual printed output | A photograph of A–P and Q–Z in HP's manual provides an independent reference. All 910 sampled black/white sites (26 × 5 × 7) match the rendered output, and the interpreter wraps at P. This checks glyphs, orientation and line breaks. Paper pitch, motor timing and thermal darkness still need physical measurements. [Operating manual, printed p. 29](https://oz9wtn.synology.me/~bernhard/HP-museeumV8/data/cd03/manuals/9815ausr.pdf#page=41) |
| Native and browser | A real Chromium run compares its full canvas pixels against native PBMs for 100 FizzBuzz lines, both portraits and a two-line diagnostic. This detects differences between targets. The independent manual sample above checks agreement with HP. |

### Clock and front-panel behavior

* The browser and CLI pace ROM execution at **1 MHz**, from HP's 4 MHz crystal divided by four. The core counts Motorola instruction cycles and adds a 1 μs wait on modeled accesses to the RAM address selects. ROM fetches, PIA registers and the input port use normal cycles. Interrupt entry from WAI reuses the frame already on the stack. The clock starts at reset-vector fetch. Browser pause and background suspension freeze playback. For native batch exports, `--fast` bypasses wall-clock waits. [HP clock waveforms, fig. 12](https://patentimages.storage.googleapis.com/aa/6f/3e/4833abe1a35c1e/US4089059.pdf#page=15) · [Motorola MC6800 operation summary](https://www.bitsavers.org/components/motorola/6800/MC6800_Microcomputer_System_Design_Data_1976.pdf)
* Keystroke-mode printing replays each feed at the cycle where HP's routine fires it. The browser reveals individual scan lines. The CLI flushes each completed text line. The printer routine takes 340,496 cycles for `FIZZBUZZ` and 389,800 for sixteen `#` characters. HP specified 2.8 lines/s. The demos use host arithmetic, so intervals spent in the missing math firmware remain uncalibrated. [HP Journal, June 1976, p. 26](https://www.hparchive.com/Journals/HPJ-1976-06.pdf#page=26)
* Scroll or swipe directly on the paper to review earlier lines. New output respects your reading position. Returning to the bottom resumes automatic following. Clicking the paper opens its larger view. The adjacent thumbwheel feeds a blank line mechanically even in ROM mode, with the printer set to OFF or the calculator set to PRGM. The viewer retains the latest 16,000 scan lines.
* **Printer paper → Empty** in the program drawer changes the optical paper-sensor input. In the diagnostic, HP's driver sets error byte $17 and returns before energizing the head. The keystroke interpreter pauses queued printing and resumes on **Loaded**. The native switch is `--no-paper`. [Paper-sense schematic and printer driver](https://patentimages.storage.googleapis.com/aa/6f/3e/4833abe1a35c1e/US4089059.pdf#page=292)
* In ROM mode a pressed key latches its six-bit code. The scanner rearms after both physical release and firmware acknowledgement, in either order. A held key generates one interrupt. The gas-discharge display shows sixteen minus signs after the 140 ms busy delay. Contact bounce and analog segment persistence are approximations. [HP keyboard and display circuits, figs. 24–29](https://patents.google.com/patent/US4089059A/en)

### Reproduce the checks

```sh
cargo test --locked
cargo build --locked --release
./build-web.sh
# With the browser panel being served, Node 22+ and Chromium installed
node tests/browser.mjs
# To regenerate the reference from the linked manual scan, with Poppler and Pillow
python3 tests/manual_scan.py 9815ausr.pdf | diff - tests/manual-alphabet.dots
```

The browser test creates its own temporary profile. Set `WEB_URL`, `CHROMIUM` or `HP9815` to select a different server, browser binary or native executable.

### What would improve fidelity

1. **Stock firmware boot and numerical results.** HP published listings for ROMs 0 and 3–6. The patent explicitly omits ROM 1 (floating point) and ROM 2 (CORDIC). The printer portion is transcribed here. A complete verified ROM set would allow tracing a stock boot and comparing numeric results against the original firmware. Until then, the demos execute a high-level subset of keystroke programming using host floating point. Tape keys, several shifted functions, trace printing and programmable memory partitioning are incomplete. [HP firmware description](https://patents.google.com/patent/US4089059A/en)
2. **Bus and mechanical timing.** Compare reads, writes, display-enable, printer strobes and feed pulses with logic-analyzer captures from a physical unit. Scheduling currently resolves instruction boundaries. Dummy bus reads, sub-cycle PIA propagation, segment brightness and thermal darkness still need measurements. [Clock and peripheral timing diagrams](https://patents.google.com/patent/US4089059A/en)
3. **DC100 cassette and peripheral I/O.** Figs. 30–31 divide the transport into motor/speed control and the recording path. Fig. 41 details the handshake and track selector. A next test could drive those registers from a diagnostic and verify a known tape block through write, rewind and read. Figs. 50–53 cover the optional parallel I/O handshake. Both interfaces are currently unimplemented. [HP transport and I/O drawings](https://patents.google.com/patent/US4089059A/en)
