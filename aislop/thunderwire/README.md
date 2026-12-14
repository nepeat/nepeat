# thunderwire

A bus-powered **Thunderbolt 3/4 (USB-C) to FireWire 800** adapter: one board, two chips, a printed shell.
It replaces the Apple TB3-to-TB2 dongle plus Thunderbolt-to-FireWire dongle chain, both discontinued.

```
 USB-C (your own TB cable) ── ASM2464PD ── PCIe x1 ── XIO2213B ── 1394b 9-pin bilingual socket
      5 V, up to 12 W            │                        │
                                 └ 3V3 / 1V9 / 1V05       └ 1V5 / 3V3 / 12 V cable power (0.46 A, about 5 W)
```

Renders of the board, the assembled unit and the unit with cables are in **[RENDERS.md](RENDERS.md)**.
Part choices, the chipset survey and sourcing are in **[BOM.md](BOM.md)**. The schematic is
[docs/schematic.pdf](docs/schematic.pdf).

![assembled, cables plugged in](docs/renders/cables_usbc_side.png)

## Status: revision A, never built

Nothing here has been built or powered. Two model reviews were run over the design and acted on; no
electrical engineer has looked at it. Treat it as a complete first pass for review.

| Item | State |
|---|---|
| Schematic | generated; KiCad ERC 0 violations; the netlist KiCad extracts matches the design model net for net |
| BOM | 62 lines for the 263 fitted parts, from 18 resistor and 14 capacitor values ([BOM.md](BOM.md#keeping-the-list-short)) |
| Placement | 294 footprints placed: 263 fitted parts, 14 DNP options, 17 test pads |
| Routing | complete: 0 unconnected pads. High-speed pairs and BGA fan-out are scripted by hand, the rest is autorouted |
| DRC | 0 errors, schematic parity clean. 126 silkscreen warnings are left (text over pads and over other text) |
| Enclosure | two printable halves, valid solids, 59.2 x 33.9 x 17.2 mm. Never printed |
| Fab outputs | `./run fab` writes gerbers, drill, placement, STEP and the BOM to `fab/` |
| Firmware | not included: the bridge needs ASMedia's image in its SPI flash, the XIO2213B needs a GUID in its EEPROM |

## Before anyone orders boards

1. **This is not a cheap board.** Six layers, 0.089 mm tracks, 0.2 mm drills, and 111 vias in pads that
   must be filled and capped. The ASM2464PD's 0.46 mm ball rings leave no other way out.
2. **Buzz out the FireWire socket.** The pad-to-contact map of J2 is derived from the YWF drawing plus the
   1394 Trade Association plug figure. If it is mirrored, cable power lands on the ground contact.
3. **Try an ASM2464PD on your actual host** (any NVMe enclosure built on it will do). Thunderbolt-3-only
   Intel Macs and PCs are the uncertain case.
4. **Have the fab confirm the impedances** on its own stack-up: 85 ohm (USB4, PCIe) is 0.111/0.102 mm over
   0.076 mm of prepreg, taken from the open Leaves232 board; 110 ohm (1394) is scaled from that with
   microstrip formulas.
5. **Review the high-speed layout.** Each pair is length-matched end to end, but lanes are not matched to
   each other, the two B-row USB4 lanes change layer twice, and nothing has been simulated.
6. **Review the autorouted power.** 61 supply and ground pads had no room for a via of their own and are
   tied in by routed tracks. +1V9 and +1V5_FW have no polygon at all: they are tracks, 0.25 mm where
   there is room and down to 0.13 mm at the bridge's balls. Nobody has worked out the drop along them.
7. USB 2.0 D+/D- are routed as two single 0.1 mm tracks, not as a coupled 90 ohm pair.
8. The boost loop compensation and the crystal and oscillator part numbers are calculated or assembled
   from ordering codes, not verified (details in BOM.md).

## Build

Everything in `hw/`, `bom/`, `case/out/`, `docs/` and `fab/` is generated. The source of truth is
`gen/circuit.py`. The tools (KiCad 10, FreeCAD, Blender, Rust) come from one pinned nixpkgs revision, so
the only thing to install is nix.

```sh
./run all      # everything below, in order; about five minutes on 32 cores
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
| `gen/parts.py`, `mksym.py`, `mkfp.py` | project symbols and footprints (ASM2464PD, XIO2213B ZAY, 1394b socket, TPD4S1394) |
| `gen/sheets.py`, `mksch.py`, `check_sch.py` | schematic generator; the check diffs KiCad's netlist against the model |
| `gen/mkpcb.py`, `board.py`, `autoplace.py` | placement, BGA fan-out, the hand-specified differential pairs, planes |
| `gen/stitch.py` | a plane via for every supply and ground pad that has room for one |
| `gen/rroute.py`, `router/` | board dump, the Rust autorouter, import of its result |
| `gen/tune.py`, `placement_keepouts.json` | spots the router could not reach, kept free by the placer |
| `gen/check_pcb.py` | board checks KiCad's DRC does not make |
| `case/shell.py`, `case/mech.json` | enclosure, 3D models for the custom footprints, render props (FreeCAD) |
| `render/render.py` | assembly renders (Blender) |
| `hw/` | KiCad 10 project: 5 schematic sheets and the board |

## Board

58 x 30 mm, 1.6 mm, six layers, ENIG. The two connectors ride on short tongues that pass through the end
walls of the shell.

| Layer | | Use |
|---|---|---|
| F.Cu | 35 um | parts; the two A-row USB4 lanes, the PCIe lane and REFCLK, both 1394 pairs; autorouted signals |
| | 0.076 mm prepreg (1080) | |
| In1.Cu | 17.5 um | solid ground, the reference of everything on F.Cu |
| | 0.50 mm core | |
| In2.Cu | 17.5 um | autorouted low-speed signals |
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
- **1394 port.** 9 mm from PHY ball to socket pad, no common-mode choke (per the 1394TA guide for S800),
  one via per wire feeding the termination and the late-VG clamp on the back.
- **Power.** USB-C 5 V through a TVS and a 2.4 A eFuse, then four bucks: 3.3 V, 1.9 V and 1.05 V for the
  bridge, 1.5 V for the FireWire chip. The FireWire side is switched as a group and sequenced core-first.
  Cable power is a 12 V boost behind a 0.46 A eFuse and a diode. The bucks that feed a polygon reach it
  through three vias of their own, and no polygon is narrower than 1.25 mm anywhere: an earlier version
  hung a whole rail on one via and a 0.5 mm strip, which a single routed via could cut. `check_pcb.py`
  now fails the build if a supply polygon fills in more than one piece.
- Silkscreen, front: `look at my cat at emma.pet`.

## The autorouter

About 120 nets are left after the scripted part: straps, I2C, SPI, enables, feedback dividers, and the
supply pads without a via. `router/` is a small autorouter for exactly that, written for this board in
safe Rust (`#![forbid(unsafe_code)]`, standard library only, about 2100 lines with its tests).

- **In and out.** `gen/rroute.py export` writes the board as plain text: pads, tracks, vias, zone
  outlines, keep-outs, net classes. `twroute` writes back segments and vias. `rroute.py import` merges
  them, removes fan-out vias and stubs that ended up unused, refills the zones, and KiCad's DRC is the
  judge. The script repeats that up to four times; one pass is enough today.
- **Method.** A 0.05 mm grid over three signal layers (1163 x 603 cells each). For each width class a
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

On this board: 387 open connections on 118 nets become 2225 segments and 171 vias with nothing left
open, in 20 to 30 seconds on 32 threads. Freerouting, which this replaced, was still above 200 unrouted
connections when it was stopped; that was an earlier four-layer revision of the board, so it is not a
like-for-like comparison.

The result is electrically checked, not pretty, and a person with an afternoon would do better on the
supply tracks. Where there was no room for the class width, a net is routed narrower: ground stubs and
USB 2.0 at 0.10 mm, +3V3_FW and +5V stubs at 0.17 mm.

`TW_THREADS` and `TW_ROUNDS` set the thread and round count. `./run tune` moves parts: where a pad
could not be reached, it records a keep-out for the placer and builds again, until the board routes.
The 18 keep-outs that came out of that are checked in.

## Checks

`./run drc` fails unless all of these hold:

- KiCad DRC: no error-severity violation, no unconnected pad, no difference between board and schematic.
- No track on a plane layer, none under 0.089 mm.
- Every differential pair matched end to end: within 0.127 mm for USB4 and PCIe, 0.25 mm for 1394.
- Every via in a pad belongs to a group that was meant to have one (they set the fab class).
- No part closer than 0.3 mm to an enclosure post.
- Every supply polygon on In3 fills as one piece.

`./run sch` fails unless ERC is clean and the netlist KiCad reads back from the drawn schematic equals
the model in `gen/circuit.py`.

## Enclosure

Two FDM/SLA-printable halves split at the PCB top surface, half-lap joint, two M2 screws from below
through the PCB into the lid. 59.2 x 33.9 x 17.2 mm.

- One opening for the USB-C receptacle, one for the FireWire socket.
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
- **GUID.** U21 must hold a 1394 GUID or the OHCI controller reports zero. Program it before soldering,
  through the SCL/SDA pads, or from the host through the XIO2213B's serial-bus registers.
- **FW_EN** follows the bridge's HDDPC output through R33. If your firmware does not drive it, remove R33
  and fit R34 (0R to +3V3): the FireWire side is then always on.
- **CLKREQ#** is pulled low by Q1 while the FireWire side is powered and out of reset, as an M.2 device
  would. R30 forces it low all the time; R31 hands it to the XIO2213B instead (remove Q1).
- **Other XIO parts.** XIO2213AZAY and XIO2221ZAY fit the same footprint. Which option parts each one
  needs is in the variant table on the fw sheet and in BOM.md.
- Test pads on the back carry eight supply rails, ground, FW_EN, cable power, the I2C bus and CYCLEOUT.

## Host support

- macOS 26 (Tahoe) removed FireWire. macOS 15 and earlier work with OHCI controllers behind Thunderbolt.
- Linux: `firewire-ohci`, maintained with a stated horizon of 2029.
- Windows: the 1394 stack is deprecated (2026-12) but still shipped.

## Sources

- ASM2464PD ball map: [openchips/JITx-ASM2464PDX_design](https://github.com/openchips/JITx-ASM2464PDX_design) (BSD-3-Clause);
  stack-up, impedance and connector choice: [Leaves232/2230-USB4-SSD-Enclosure-Design](https://github.com/Leaves232/2230-USB4-SSD-Enclosure-Design) (MIT).
- TI: XIO2213B data manual SCPS210F and implementation guide SCPA048; XIO2221 SCPS216B; TSB81BA3E; SLEA072A; TPD4S1394.
- 1394 Trade Association *FireWire Design Guide* FWDG 1.0 (termination, peaking inductors, shields, power).
- USB-IF: Type-C Locking Connector Specification 1.0; USB4 / Thunderbolt 3 Compatibility Requirements 1.0.
- YWF drawing P-I4F-005 (PI4FW-R22B-003) and Adam Tech MFW-D-S-RA-SMT-2 for the 1394b socket.
