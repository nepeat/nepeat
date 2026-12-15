# thunderwire

A bus-powered **Thunderbolt 3/4 (USB-C) to FireWire 800** adapter: one board, two chips, a printed shell.
It replaces the Apple TB3-to-TB2 dongle plus Thunderbolt-to-FireWire dongle chain, both discontinued.

```
 USB-C (your own TB cable) ── ASM2464PD ── PCIe x1 ── L-FW643E-2 ── 1394b 9-pin bilingual socket
      5 V, up to 12 W            │                         │
                                 └ 3V3 / 1V9 / 1V05        └ 3V3 / 1V0 / 12 V cable power (0.46 A, about 5 W)
```

Renders of the board, the assembled unit and the unit with cables are in **[RENDERS.md](RENDERS.md)**.
Part choices, the chipset survey and sourcing are in **[BOM.md](BOM.md)**. The schematic is
[docs/schematic.pdf](docs/schematic.pdf).

![assembled, cables plugged in](docs/renders/cables_usbc_side.png)

## Status: revision D, never built

Nothing here has been built or powered. It is a one-off for personal use, and it leans on a FireWire
chip that has no public datasheet: the LSI L-FW643E-2, the controller in Apple's own Thunderbolt to
FireWire adapter. Its ball map and hookup come from Apple board schematics that are not in this
repository ([BOM.md](BOM.md#firewire-side-lsi-l-fw643e-2) says what is known and what is inferred).
Earlier revisions: A, with TI's XIO2213B, is commit `b1a54d8`; B, the first FW643E board (58 x 30 mm,
227 parts), is commit `437b152`; C, which is B with nine parts removed and the board cut to 53 x 28.5 mm,
is commit `c4eeaaf`. Revision D puts two status LEDs back, one beside each port, with openings for
them in the enclosure.

Two model reviews were run over revisions A and B; what they found was fixed or is listed under
[Known compromises](#known-compromises). A third review of B looked only for parts and board area to
take out, and revision C is what came of it: **C and D have not been reviewed**, only checked by the
build. No electrical engineer has looked at any of it. Treat it as a complete first pass for review.

| Item | State |
|---|---|
| Schematic | generated; KiCad ERC 0 violations; the netlist KiCad extracts matches the design model net for net |
| BOM | 58 lines for the 223 fitted parts, from 18 resistor and 13 capacitor values ([BOM.md](BOM.md#keeping-the-list-short)) |
| Placement | 247 footprints placed: 223 fitted parts, 9 DNP options, 15 test pads |
| Routing | complete: 0 unconnected pads. High-speed pairs and BGA fan-out are scripted by hand, the rest is autorouted |
| DRC | 0 errors, schematic parity clean. 98 silkscreen warnings are left (text over pads and over other text) |
| Enclosure | two printable halves, valid solids, 54.2 x 32.4 x 17.2 mm. Never printed |
| Fab outputs | `./run fab` writes gerbers, drill, placement, STEP and the BOM to `fab/` |
| Firmware | not included: the bridge needs ASMedia's image in its SPI flash. The FW643E runs without an EEPROM, but then has no GUID of its own |

## Before anyone orders boards

1. **This is not a cheap board.** Six layers, 0.089 mm tracks and gaps, 0.2 mm drills, and 123 vias in
   pads that must be filled and capped. The ASM2464PD's 0.46 mm ball rings and the FW643E's 0.5 mm grid
   leave no other way out.
2. **Hold an FW643E against the footprint first.** The pitch (0.5 mm), the land (0.23 mm) and the height
   are inferred, not taken from a package drawing, and the chip also exists in an 11x11 mm package that
   does not fit. The ball map itself was transcribed twice and reviewed twice, from schematics of boards
   that work.
3. **Buzz out the FireWire socket.** The pad-to-contact map of J2 is derived from the YWF drawing plus the
   1394 Trade Association plug figure. If it is mirrored, cable power lands on the ground contact.
4. **Try an ASM2464PD on your actual host** (any NVMe enclosure built on it will do). Thunderbolt-3-only
   Intel Macs and PCs are the uncertain case.
5. **Have the fab confirm the impedances** on its own stack-up: 85 ohm (USB4, PCIe) is 0.111/0.102 mm over
   0.076 mm of prepreg, taken from the open Leaves232 board; 110 ohm (1394) is scaled from that with
   microstrip formulas.
6. **Review the high-speed layout.** Each pair is length-matched end to end, but lanes are not matched to
   each other, the two B-row USB4 lanes change layer twice, and nothing has been simulated.
7. **Review the autorouted power.** 56 supply and ground pads had no room for a via of their own and are
   tied in by routed tracks. +1V9 and +1V0_FW have no polygon at all. +1V9 is tracks, 0.25 mm where
   there is room and down to 0.13 mm at the bridge's balls. +1V0_FW (0.14 A) is a 0.3 mm feed on In2 into
   a 0.25 mm ring under the FW643E, with a 0.09 mm neck to one of its balls. Nobody has worked out the
   drop along them.
8. USB 2.0 D+/D- are routed as two single 0.1 mm tracks, not as a coupled 90 ohm pair.
9. The boost loop compensation, the FW643E crystal's load capacitors and both crystal part numbers are
   calculated or assembled from ordering codes, not verified (details in BOM.md).

## Build

Everything in `hw/`, `bom/`, `case/out/`, `docs/` and `fab/` is generated. The source of truth is
`gen/circuit.py`. The tools (KiCad 10, FreeCAD, Blender, Rust) come from one pinned nixpkgs revision, so
the only thing to install is nix.

```sh
./run all      # everything below, in order; about four minutes on 32 cores
./run sch      # schematic, ERC, netlist check, BOM
./run case     # enclosure, 3D models, render props
./run pcb      # placement, fan-out, hand-specified pairs, planes
./run route    # router tests, then autoroute the rest
./run drc      # DRC, schematic parity, board checks
./run fab      # gerbers, drill, placement, STEP
./run render   # the pictures in RENDERS.md
./run tune     # re-learn the placement keep-outs (only after moving parts around)
```

Every stage stops on its first failure. The same sources give the same board: KiCad's item ids are
seeded, and the router's output is byte-identical from run to run for a given thread count.

| Path | What |
|---|---|
| `gen/circuit.py` | the netlist: every part, every pin, every net, with the reasons in comments |
| `gen/catalog.py`, `bom.py` | the house resistors, capacitors and bead (the netlist takes no others: one entry, one BOM line); the BOM writer |
| `gen/parts.py`, `mksym.py`, `mkfp.py` | project symbols and footprints (ASM2464PD, FW643E, 1394b socket, TPD4S1394) |
| `gen/data/` | the two ball maps (ASM2464PD, FW643E-2) |
| `gen/sheets.py`, `mksch.py`, `check_sch.py` | schematic generator; the check diffs KiCad's netlist against the model |
| `gen/mkpcb.py`, `board.py`, `autoplace.py` | placement, BGA fan-out, the hand-specified differential pairs, planes |
| `gen/stitch.py` | a plane via for every supply and ground pad that has room for one, outside the local pours of other nets |
| `gen/rroute.py`, `router/` | board dump, the Rust autorouter, import of its result |
| `gen/tune.py`, `placement_keepouts.json` | spots the router could not reach, kept free by the placer (none needed at present) |
| `gen/check_pcb.py` | board checks KiCad's DRC does not make |
| `case/shell.py`, `case/mech.json` | enclosure, 3D models for the custom footprints, render props (FreeCAD); `mech.json` holds the board size, the connector tongues, screws, supports and the two LED positions for both the board and the shell |
| `render/render.py` | assembly renders (Blender) |
| `hw/` | KiCad 10 project: 5 schematic sheets and the board |

## Board

53 x 28.5 mm, 1.6 mm, six layers, ENIG. The two connectors ride on short tongues that pass through the end
walls of the shell.

| Layer | | Use |
|---|---|---|
| F.Cu | 35 um | parts; the two A-row USB4 lanes, the PCIe lane and REFCLK, both 1394 pairs; autorouted signals |
| | 0.076 mm prepreg (1080) | |
| In1.Cu | 17.5 um | solid ground, the reference of everything on F.Cu |
| | 0.50 mm core | |
| In2.Cu | 17.5 um | autorouted low-speed signals; the FW643E's 1.0 V ring and its feed |
| | 0.25 mm prepreg (2 x 2116) | |
| In3.Cu | 17.5 um | supply polygons: +1V05 and +3V3 under the bridge, +3V3_FW under the FireWire chip, +5V, VBUS; ground elsewhere |
| | 0.50 mm core | |
| In4.Cu | 17.5 um | solid ground, the reference of everything on B.Cu |
| | 0.076 mm prepreg (1080) | |
| B.Cu | 35 um | the two B-row USB4 lanes, bypass capacitors, converters, 1394 termination; autorouted signals |

- **ASM2464PD fan-out.** The two 0.46 mm rings carry every signal and escape on F.Cu; the ring-2 balls
  leave between ASMedia's 7x13 mil oblong ring-1 pads on 0.09 mm necks. The inner 0.65 mm matrix is all
  supply and ground: balls are tied together on F.Cu and drop through vias at interstitial sites, so the
  planes keep copper between them. 0201 capacitors sit straight across a supply via and its neighbouring
  ground via on the back.
- **USB-C.** A-row lanes stay on top; B-row lanes drop between the two pad rows and run on the back over
  their own ground plane. Each wire has its own ESD diode, 220 k bleed and AC capacitor.
- **FW643E fan-out.** 127 balls on a 13 x 13 grid at 0.5 mm, through vias only. The package leaves 42
  grid positions empty, and a 0.4 mm via fits on one with 0.185 mm to the balls around it: those
  positions carry the supply, ground and inner-signal vias. Outer balls leave on F.Cu; where one has to
  pass between two others it does so on a 0.09 mm neck. The 1.0 V core is a ring on In2 between the two via rings;
  every 3.3 V via drops into the polygon on In3. On the back, a 0201 capacitor sits on 19 of the supply
  vias and the two reference resistors sit on theirs; the capacitors of each row share a ground bus to
  a ground via in that row. PCIe arrives from the west (row N), 1394 leaves to the east (rows A and B).
- **1394 port.** 8.6 mm (TPA) and 10.0 mm (TPB) from PHY ball to socket pad. The wires leave rows A and B
  and run straight onto the socket's pad rows, each on its own (the two pads of a pair are 1.3 mm apart).
  No common-mode choke (per the 1394TA guide for S800). Just west of the pads each wire has one via:
  on the back its termination resistor sits on that via, 6.5 to 8 mm of track from the ball, and a
  3.5 mm stub runs on to the late-VG clamp under the pads.
- **Power.** USB-C 5 V through a TVS and a 2.4 A eFuse, then four bucks: 3.3 V, 1.9 V and 1.05 V for the
  bridge, 1.0 V for the FireWire chip. The FireWire side is switched as a group: its 3.3 V first, the
  1.0 V core enabled from that rail, reset released 300 ms after both are good.
  Cable power is a 12 V boost behind a 0.46 A eFuse and a diode. The bucks that feed a polygon reach it
  through three vias of their own, and no polygon is narrower than 1.25 mm anywhere: an earlier version
  hung a whole rail on one via and a 0.5 mm strip, which a single routed via could cut. `check_pcb.py`
  now fails the build if a supply polygon fills in more than one piece.
- **Status LEDs.** Two side-view parts, each to the right of its port as seen from outside. D21 (green)
  sits on the USB-C tongue, which is 2.9 mm wider on that side to carry it, with its lens at the end of
  the tongue. D24 (red and green in one package) sits north of the 1394 socket with its lens over the
  edge of the board. Each has its 1 k resistor beside it. Their positions are in `case/mech.json`, and
  `check_pcb.py` fails the build if a LED is not where the enclosure has its opening.
- Silkscreen, front: `look at my cat at emma.pet`. Back: `thunderwire rev D` and the name of each test pad.

## The autorouter

About 90 nets are left after the scripted part: straps, I2C, SPI, enables, feedback dividers, and the
supply pads without a via. `router/` is a small autorouter for exactly that, written for this board in
safe Rust (`#![forbid(unsafe_code)]`, standard library only, about 2100 lines with its tests).

- **In and out.** `gen/rroute.py export` writes the board as plain text: pads, tracks, vias, zone
  outlines, keep-outs, net classes. `twroute` writes back segments and vias. `rroute.py import` merges
  them, removes fan-out vias and stubs that ended up unused, refills the zones, and KiCad's DRC is the
  judge. The script repeats that up to four times; one pass is enough today.
- **Method.** A 0.05 mm grid over three signal layers (1063 x 573 cells each). For each width class a
  bitmap says where a track centre, or a via, may be: all foreign copper grown by clearance plus half the
  width. Each connection is an A* search from every cell of one piece of a net to the nearest other piece,
  with vias as moves. When a net cannot get through, it rips up what is in its way and that copper pays a
  rising price for the spot, until the nets settle. A last pass straightens the paths into 45 degree runs.
- **All the cores.** One complete attempt per thread, each with its own seed for net order and costs.
  After a round every thread starts again from the best board so far. Seeds are fixed, so the result does
  not depend on which thread finishes first.
- **What it will not do.** Put tracks on the plane layers, put a via into a narrow part of a supply
  polygon (the export marks every neck under 1.5 mm), enter a KiCad rule area, or come near the
  hand-routed pairs. It knows nothing about impedance or length: anything that needs either is drawn in
  `mkpcb.py`.
- **It checks itself.** Before writing, an independent pass rebuilds each net's connectivity from the
  finished copper alone and fails (exit 4) if a net it calls complete is in pieces. Exit 3 means
  connections are left open. `./run route` runs its five unit tests first.

On this board: 286 open connections on 89 nets become 1552 segments and 123 vias with nothing left
open, in 20 to 30 seconds on 32 threads. Freerouting, which this replaced, was still above 200 unrouted
connections when it was stopped; that was an earlier four-layer revision of the board, so it is not a
like-for-like comparison.

The result is electrically checked, not pretty, and a person with an afternoon would do better on the
supply tracks. Where there was no room for the class width, a net is routed narrower: ground stubs,
USB 2.0 and +3V3_FW stubs at 0.10 mm, +5V stubs at 0.17 mm.

`TW_THREADS` and `TW_ROUNDS` set the thread and round count. `./run tune` moves parts: where a pad
could not be reached, it records a keep-out for the placer and builds again, until the board routes.
Revisions B, C and D route without any, so the checked-in list is empty.

## Checks

`./run drc` fails unless all of these hold:

- KiCad DRC: no error-severity violation, no unconnected pad, no difference between board and schematic.
- No track on a plane layer, none under 0.089 mm.
- Every differential pair matched end to end: within 0.127 mm for USB4 and PCIe, 0.25 mm for 1394.
- Every via in a pad belongs to a group that was meant to have one (they set the fab class).
- No part closer than 0.3 mm to an enclosure post.
- Both status LEDs at the positions the enclosure cuts its light openings from.
- Every supply polygon on In3 fills as one piece.

`./run sch` fails unless ERC is clean and the netlist KiCad reads back from the drawn schematic equals
the model in `gen/circuit.py`.

## Enclosure

Two FDM/SLA-printable halves split at the PCB top surface, half-lap joint, two M2 screws from below
through the PCB into the lid. 54.2 x 32.4 x 17.2 mm.

- One opening for the USB-C receptacle, one for the FireWire socket.
- **Light openings**, both at the parting line. The USB-C opening has a wing 1.2 mm high on its right-hand
  side, over the tongue, where D21 sits 0.4 mm behind the outer face. D24 looks out of a window of its
  own, 2.6 x 1.6 mm, 0.9 mm to the right of the FireWire opening; its lens is 1.3 mm behind the outer face.
  Neither opening has a light pipe or a cover.
- **Locking USB-C:** an M2 hole 6.80 mm above the port centre line, on the port's centre, in the lid's
  front face. That is the single-screw position from the USB-IF Type-C Locking Connector Specification 1.0
  (the common "screw on top" cables: Newnex and similar). Default bore is 3.2 mm for an M2 x 3 heat-set
  insert; `TW_LOCK=tap ./run case` makes a 1.6 mm pilot for an M2 tap instead.
- Vent slots over the bridge chip, with room under the lid for a 10 x 10 x 6 mm stick-on heatsink.
  The ASM2464PD can dissipate close to 3 W; do not run it sealed.
- Lid screws: 3.2 mm bores for M2 heat-set inserts in the two bosses.
- A paw print on the lid, because.

## Bring-up notes

- **Bridge firmware.** U2 (SOIC-8, clip-friendly) needs an ASM2464PD image. ASMedia's MP tool flashes it
  over USB once a valid image is present; a blank flash needs a clip. UART and reset are on test pads.
- **GUID.** The board follows the MacBook Pro hookup: no EEPROM, SCL pulled down. Expect the OHCI GUID
  registers to read zero, and find out what the host's FireWire stack makes of that before anything
  else. If it needs a GUID, fit the option parts (U21, the two 4.7 k pull-ups, the 100 nF; remove the
  SCL pull-down) with an EEPROM image from a card that uses this chip: the image format is not public.
  SCL and SDA are on test pads.
- **FW_EN** follows the bridge's HDDPC output through R32. If your firmware does not drive it, remove R32
  and fit R33 (0R to +3V3): the FireWire side is then always on.
- **CLKREQ#** is pulled low by Q1 for as long as the FireWire side has its 3.3 V, so the reference
  clock is requested well before PERST# is released. R29 (1 k) forces it low all the time; R30 hands it
  to the FW643E instead (remove Q1). Whether this bridge firmware gates REFCLK on CLKREQ# at all is
  not known.
- **Power-up order** to look for on a scope: +3V3_FW, then +1V0_FW 1 to 3 ms later, then FW_RST# high
  300 ms after that. The other order (1.0 V before 3.3 V) is the one the 1394 TA guide warns about.
- **First sign of life:** `lspci -nn -d 11c1:5901` behind the bridge, then `firewire_ohci` in the log.
- Fifteen test pads in a row along the top edge of the back, each named in silkscreen: UART_TX, UART_RX,
  RST# (the bridge), SCL, SDA (the FW643E's I2C bus), VP (cable power at the socket), 5V, 3V3, 1V9, 1V05,
  3V3_FW, 1V0_FW, 12V (the boost output), GND, FW_EN.
- **LED beside the USB-C port (D21, green):** the bridge's LED output for its PCIe port (GPIO15, active
  low). When it lights and whether it blinks is up to the firmware image; nobody here has seen it.
- **LED beside the FireWire port (D24):** green whenever the FireWire side has its 3.3 V, that is, once
  the bridge has raised FW_EN. It does not show bus activity: the FW643E has no output for that. Red is
  added while the cable-power eFuse holds its fault output low, so a fault looks orange; the eFuse
  retries by itself, so the red can come and go. The input
  eFuse's fault output is not brought out.

## Known compromises

Left as they are after the reviews of revision B, with the reason:

- **The 1394 clamp hangs on a stub.** Each wire's via feeds the TPD4S1394 through about 3.5 mm of track
  on the back instead of running through its pads. (Revision B's other 1394 item, pairs of 14.4 and
  15.0 mm against the 12 mm the 1394 TA guide suggests, is gone: they are 8.6 and 10.0 mm now.)
- **0.089 mm clearance everywhere for three net classes** (1394 pairs, supplies, plane nets). Only the
  necks under the FW643E need it; a rule limited to that area would need the router to know about areas.
  It is the fab's minimum either way.
- **PCIe coupling capacitors of 220 nF** on the FW643E's transmit pair, where its PCIe 1.1 text says 200 nF
  at most (BOM.md).
- **150 k lower feedback legs** on the 1.9 V and 1.0 V bucks, where TI suggests 120 k at most (BOM.md).
- **The 24.576 MHz crystal overlaps a corner of the 1.0 V buck's inductor**, which is on the other side
  of the board with both ground planes in between.
- **Five of the FW643E's nineteen bypass capacitors** return through the ground pour instead of a via
  of their own row.
- **The LEDs sit close to the ports.** D21 is 6.7 mm from the centre of the USB-C port and D24 8.5 mm from
  the centre of the FireWire port; a lid boss stands in the way of moving either further out. A plug with the widest
  overmold the Type-C specification allows (12.35 mm) reaches exactly to the edge of D21's lens; a
  FireWire plug 16 mm wide covers about a quarter of D24's, seen head on. Both stay visible from above
  and from the side.
- **A cable-power fault shows orange, not red.** The two-colour LED is a common-anode part, so the green
  cannot be switched off by the fault output without a transistor.
- **Not known:** whether the bridge gates REFCLK on CLKREQ#, how the FW643E behaves without an EEPROM,
  what REGCTL selects (left open, as on the MacBook Pro), what the firmware puts on the bridge's LED output.

### Smaller still

The review that led to revision C found more to take out than was taken. What is left, and what each
step costs:

- **The PERST# hold-off** (supervisor U22 with five passives, gate U5 with three): nine parts and
  about 30 mm2. The open ASM2464PD reference board runs PERST# straight to its M.2 slot and leaves the
  timing to the bridge firmware, which nobody here has measured. Kept, because it is the one thing
  between an undocumented chip and an undocumented firmware.
- **The north edge.** The test-pad row, the flash and the screw post above the boost converter hold the
  top 3 mm of the board. Taking them back means splitting the test pads into blocks, moving the flash
  east of the bridge and repacking the boost: the review put a 52 x 25 mm board at two chances in three
  of routing after that, and it needs the PERST# parts gone as well.
- **The south edge** is set by the cable-power eFuse (an 8-pin SOIC with a thermal pad, the only package
  the TPS2596 comes in) between the socket and the edge, and by the row of bucks on the back.
- Kept on purpose: every bypass capacitor (the reference board fits twice as many on the bridge), the
  USB4 lane ESD diodes, the four identical bucks, the nine option footprints.

## Host support

- macOS 26 (Tahoe) removed FireWire. macOS 15 and earlier work with OHCI controllers behind Thunderbolt.
- Linux: `firewire-ohci`, maintained with a stated horizon of 2029.
- Windows: the 1394 stack is deprecated (2026-12) but still shipped.

## Sources

- ASM2464PD ball map: [openchips/JITx-ASM2464PDX_design](https://github.com/openchips/JITx-ASM2464PDX_design) (BSD-3-Clause);
  stack-up, impedance and connector choice: [Leaves232/2230-USB4-SSD-Enclosure-Design](https://github.com/Leaves232/2230-USB4-SSD-Enclosure-Design) (MIT).
- LSI FW643E product brief (November 2008), the only public LSI document on the chip. Ball map and
  hookup: the FW643E-2 pages of Apple board schematics, which are not in this repository.
- 1394 Trade Association *FireWire Design Guide* FWDG 1.0 (termination, shields, power, and a section
  on the FW643: TPBIAS, VAUX_DETECT, supply sequencing).
- TI: SLEA072A (late-VG damage), TPD4S1394; for revision A, the XIO2213B data manual SCPS210F and
  implementation guide SCPA048.
- Linux: `drivers/firewire/ohci.c`; commits 29a43dc130ce and 302b84e84d10 (the FW643 bus-reset quirk and
  its revert).
- USB-IF: Type-C Locking Connector Specification 1.0; USB4 / Thunderbolt 3 Compatibility Requirements 1.0.
- YWF drawing P-I4F-005 (PI4FW-R22B-003) and Adam Tech MFW-D-S-RA-SMT-2 for the 1394b socket.
