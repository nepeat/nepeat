# thunderwire card

[thunderwire](../thunderwire/) as a **Framework Expansion Card**: a Thunderbolt 3/4 (USB4) to FireWire 800
adapter that slides into a laptop's expansion bay. The USB-C plug is fixed to the board, the card body
follows Framework's open card geometry, and the FireWire socket sits in a taller lump that stays outside
the laptop, the way Framework's Ethernet card carries its jack.

```
 laptop bay ── USB-C plug ─┬─ ASM2464PD ── PCIe x1 ── L-FW643E-2 ── 1394b 9-pin bilingual socket
   5 V, up to 12 W         │      │                        │
          cable marker ────┘      └ 3V3 / 1V9 / 1V05       └ 3V3 / 1V0 / 12 V cable power (0.46 A, about 5 W)
```

Pictures are in **[RENDERS.md](RENDERS.md)**, the parts that differ from the parent in **[BOM.md](BOM.md)**,
the schematic in [docs/schematic.pdf](docs/schematic.pdf).

![the card in a laptop, cable plugged in](docs/renders/in_laptop_cable.png)

## Status: revision A, never built

Nothing here has been built, printed or powered. The circuit is thunderwire revision D with the status
LEDs taken out and a plug in place of the receptacle, so everything the parent's README says under
[Status](../thunderwire/README.md#status-revision-d-never-built) and
[Before anyone orders boards](../thunderwire/README.md#before-anyone-orders-boards) applies here as well:
the FireWire chip has no public datasheet, no electrical engineer has looked at any of it, and the bridge
needs a firmware image that is not included. Five automated reviews did look at this fork, and found
one fault that would have kept it from working at all; three more read the board again after its layout
was changed for a cheaper fab option. [Reviews](#reviews) has what they found and what was done about it.

| Item | State |
|---|---|
| Schematic | generated; KiCad ERC 0 violations; the netlist KiCad extracts matches the design model net for net |
| BOM | 59 lines for the 219 fitted parts (5 more lines for 9 option footprints that stay empty) |
| Placement | 246 footprints: 219 fitted parts, 9 options, 17 test pads, the screw hole |
| Routing | complete: 0 unconnected pads; 258 connections left to the autorouter became 1352 segments and 121 vias, plus 10 ground vias along the edges |
| DRC | 0 errors, 0 warnings, schematic parity clean |
| Enclosure | two printable parts, valid solids, no interference with the board or its parts. Never printed |
| Fab outputs | `./run fab` writes gerbers, drill, placement, STEP and the BOM to `fab/` |

## What is different from thunderwire revision D

| | thunderwire D | thunderwire card A |
|---|---|---|
| Host connector | USB-C receptacle, your own cable | USB-C plug on the board edge (Molex 105444), no cable |
| Cable marker | in the cable | on the board: U6, a marker chip on the CC wire ([why](#the-cable-marker)) |
| FireWire socket shell | to ground through one 0 ohm link | straight onto the ground planes at its six legs |
| Board | 53 x 28.5 mm, 1.6 mm | 48.8 x 27.2 mm outline with a notch for the plug, 1258 mm2, **0.8 mm** |
| Via pads | 0.40 mm for most | none under 0.45 mm, which saves 16.71 USD on five boards at JLCPCB ([item 7](#before-anyone-orders-boards)) |
| Enclosure | 54.2 x 32.4 x 17.2 mm box, two screws | 32 x 30 x 6.8 mm card body plus a 19.7 x 30 x 13.4 mm lump, one screw |
| Status LEDs | two | none: only the socket end shows once the card is in the laptop |
| Bridge cooling | stick-on heatsink under a vented lid | a ceramic plate in the card's floor behind gap filler ([Heat](#heat)) |
| Flash | SOIC-8, 208 mil | SOIC-8, 150 mil (1.75 mm high, under a lid 2.15 mm above the board) |
| Locking screw for the USB-C cable | yes | no cable |

The two chips, the power tree, the FireWire port and its protection, the PERST# hold-off, the option
footprints and the reference designators are the parent's (R52, the link the socket's shell no longer
needs, and R35, a strap resistor, leave gaps in the numbering; U6, C99, TP16 and TP17 are new). The bridge, the FireWire controller and the
socket stand where they stand on the parent's board, with the same PCIe and 1394 pairs; what was redrawn
is the plug end, the input power, everything that had to move inside a narrower outline, and the vias
under the FireWire controller. Those stand 0.5 mm apart on the parent, too close for 0.45 mm pads of
different nets, so here they are shifted by up to 0.16 mm along the rows of empty ball positions. The
straps of the two unused 1394 ports (DS0, DS2) share one 4.7 k pull-up, so that one wire less has to
leave the package: 3.0 V against the chip's two internal 100 k pull-downs.

## Before anyone orders boards

In addition to the parent's list:

1. **Heat is the open question.** The bridge can dissipate close to 3 W and this card is a closed plastic
   box 6.8 mm thick, inside a laptop. Nothing in the shell can give off that much; what the bridge
   really dissipates with one slow PCIe lane behind it has to be measured first. See [Heat](#heat).
2. **The bay has to be a Thunderbolt or USB4 port.** In a USB 3 bay the bridge has no PCIe tunnel and
   the FireWire controller never appears. From Framework's port maps as read in December 2026 (check
   yours): Laptop 13 with an Intel processor, all four bays; Laptop 13 with an AMD processor, two of
   the four; Laptop 16, two of the six; Laptop 12, depends on the processor generation and some have
   none; Desktop, neither bay (its USB4 ports are at the back).
3. **The cable marker is the part nobody has seen work.** The card answers the host's question about
   its cable with a marker chip of its own (U6), as the Type-C specification asks of a device without
   a cable. The chip ships programmed as a 10 Gbit/s per lane passive cable; its datasheet does not
   list every field of the answer, nobody has read one back, and whether each laptop's port controller
   is content with it is untested. [The cable marker](#the-cable-marker) says how to read it.
4. **The plug is sold for 10 Gbit/s per lane.** Molex sells the 105444 as a USB 3.1 plug and its
   documents state no data rate beyond that. The marker announces the same 10 Gbit/s per lane, so a
   host should bring the link up at 20 Gbit/s in total, which one PCIe lane at 2.5 GT/s does not come
   near filling.
5. **Power: 12 W is not promised.** The input fuse lets the card take 2.4 A at 5 V. A USB4 port owes
   a device 1.5 A (7.5 W); Framework's laptops give 3 A to the first port that asks for it and 1.5 A
   to the rest. The bridge and the FireWire controller fit in 7.5 W, a bus-powered FireWire device
   drawing its full 5 W on top of them does not, and nothing on the card holds the cable power back
   when the port has granted only 1.5 A: the port may then switch the card off. With a
   bus-powered device, use the card in the bay that gets 3 A, or power the device itself.
6. **The lane crossing is derived, not copied from a working board.** A plug's contacts carry the
   host's names (the pair the host transmits on arrives on the plug's TX contacts), and a cable swaps
   SBU1 and SBU2 between its ends. [The plug end](#the-plug-end) has the table. Three of the reviews
   checked it contact by contact against the Type-C specification and found it right; no board has.
7. **Tell the fab about the plug's tongue.** The plug straddles the board: ask for 0.80 mm finished
   thickness over the contact pads, with the tightest tolerance on offer (the usual 10 % is more than
   the plug's drawing allows; the stack-up below is nominal and the fab's own prepreg decides). The
   outermost contacts are 0.11 mm from the routed edge of the tongue, the notch has 0.3 mm inside
   corners (a 0.6 mm cutter), and no breakaway tab may sit on the tongue or in the notch. The outer
   0.076 mm prepreg and the track geometry on it (85 and 110 ohm pairs) are the parent's and need the
   fab's confirmation on this stack-up; 63 vias in pads need filling and capping, the rest tenting.
   Ask for green solder mask (the web between the bridge's 0.18 mm lands is thin, and other colours need
   more), and answer "do not change" if the fab offers to trim the copper beside the tongue's edge.
   What to tick at JLCPCB (instant quote of 2026-12-14, five boards, before shipping and duty): 6 layers,
   0.8 mm, ENIG, stack-up JLC06081H-1080A (its outer prepreg is the 0.076 mm used here, and it costs
   nothing extra), impedance tolerance "no requirement", and the via option without a surcharge:
   48.70 USD. The fab's form says that on a multilayer board a 0.2 mm hole costs nothing extra if its pad
   is 0.45 mm or more; every via here is (0.2 mm holes in 0.45 mm pads, a few larger), and `check_pcb.py`
   fails the build otherwise. The fab measures the vias when the files are uploaded, which nobody has
   done: if the price comes back 16.71 USD higher, it disagrees about them. The paid +/-10 % impedance
   tolerance adds 33.08 USD; without it the stack-up is the same, but the fab neither tunes the track
   widths nor guarantees the result.
8. **Hold the parts against the height list.** There is 2.15 mm over the board and 1.55 mm under it
   inside the card body. The heights in `case/mech.json` are datasheet maxima written down from memory;
   the FW643E's (1.4 mm) is a guess, because its package drawing is not public.
9. **Print the shell first and try it in the bay** before soldering anything. The rails and the latch
   pockets are Framework's dimensions and match Framework's own model to 0.03 mm; nobody has tried
   a print in a laptop. The stops that hold the board lengthwise have 0.15 mm of play as drawn and
   may want a file.

## Build

The fork has its own generators and uses the parent's autorouter, so it has to sit next to
`../thunderwire`. Everything in `hw/`, `bom/`, `case/out/`, `docs/` and `fab/` is generated; the source
of truth is `gen/circuit.py`, and the mechanical numbers shared by the board, the checks and the shell
are in `case/mech.json`. The tools come from one pinned nixpkgs revision.

```sh
./run all      # everything below, in order; about four minutes on 32 cores
./run sch      # schematic, ERC, netlist check, BOM
./run pcb      # placement, fan-out, hand-specified pairs, planes
./run route    # router tests, autoroute the rest, ground vias along the edges (only straight after ./run pcb)
./run drc      # DRC, schematic parity, board checks
./run case     # enclosure, 3D models, render props, the fit report
./run fab      # gerbers, drill, placement, STEP
./run render   # the pictures in RENDERS.md
```

Every stage stops on its first failure. The parent's README describes the generators and the
[autorouter](../thunderwire/README.md#the-autorouter); the files that differ here are
`gen/outline.py` (the board outline, from `mech.json`), the plug's and the marker's footprints in
`gen/mkfp.py`, the plug end and input power in `gen/mkpcb.py`, `gen/fence.py` (ground vias along the
edges), the checks in `gen/check_pcb.py`, and all of `case/` and `render/`.

## Board

Six layers, 0.8 mm, ENIG. The board keeps the parent's coordinates (x from the plug to the socket), so a
position in one can be looked up in the other.

| Layer | | Use |
|---|---|---|
| F.Cu | 35 um | parts; two USB4 lanes, the PCIe lane and REFCLK, both 1394 pairs; autorouted signals |
| | 0.076 mm prepreg (1080) | |
| In1.Cu | 17.5 um | ground, the reference of everything on F.Cu; open under the plug's lane contacts |
| | 0.15 mm core | |
| In2.Cu | 17.5 um | autorouted low-speed signals; the FW643E's 1.0 V ring and its feed; ground fill |
| | 0.168 mm prepreg | |
| In3.Cu | 17.5 um | supply polygons: VBUS, +5V, +3V3 and +1V05 under the bridge, +3V3_FW; ground elsewhere |
| | 0.15 mm core | |
| In4.Cu | 17.5 um | ground, the reference of everything on B.Cu; open under the plug's lane contacts |
| | 0.076 mm prepreg (1080) | |
| B.Cu | 35 um | two USB4 lanes, bypass capacitors, converters, 1394 termination, test pads; autorouted signals |

The copper and dielectric add up to 0.76 mm, 0.80 mm with solder mask: nominal figures, to be replaced by
the fab's own stack-up.

**Outline.** Inside the card body the board is 26 mm wide and stops 0.5 mm short of the walls. At the plug
end it narrows to 24 mm for 3.5 mm ("ears" that rest on two ledges of the shell) and has a notch 9.4 mm
wide, with a tongue in it that the plug straddles. In the lump it widens to 27.2 mm; the socket rides on
a tongue through the end wall as on the parent. One M2 hole, in the lump.

### The plug end

The plug's two contact rows sit on the two faces of the board. The footprint is mounted so that row B is
on the front, which puts each pair where the parent's board already has that net:

| Plug contacts | Name on a plug | Side | Net here | Bridge pin group |
|---|---|---|---|---|
| A2, A3 | TX1 (the host transmits on it) | back | URX0_C_P/N | receiver, lane 0 |
| B11, B10 | RX1 | front | UTX0_C_P/N | transmitter, lane 0 |
| B2, B3 | TX2 | front | URX1_C_P/N | receiver, lane 1 |
| A11, A10 | RX2 | back | UTX1_C_P/N | transmitter, lane 1 |
| A5 | CC | back | CC1 | CC1 (its CC2 is left open); also the cable marker U6 |
| B5 | VCONN | front | VCONN | none: it feeds the cable marker U6 |
| A6, A7 | D+, D- | back | USB_DP, USB_DM | USB 2.0 |
| A8 | SBU1 | back | SBU2 | SBU2 |
| B8 | SBU2 | front | SBU1 | SBU1 |
| A4, A9, B4, B9 | VBUS | both | VBUS | |

Lane 0 is TX1/RX1, the two pairs on the CC contact's half of the plug, as on a receptacle whose cable is
plugged in the "CC1" way round; SBU is swapped because a cable swaps it. Each lane wire keeps the parent's parts: an ESD diode, a
220 k bleed and its AC capacitor, on the side its plug contact is on. Each pair is matched end to end;
each lane is about 8 mm of track from plug contact to bridge ball.

Three columns of vias just behind the plug take VBUS, CC, VCONN, D+, D- and SBU off the contact rows. Ground
for the lane parts comes from tracks to the plug's ground contacts and to two vias on the board's centre
line, so that no ground via has to stand in the supply copper underneath.

**Under the lane contacts** the nearest ground plane is cut away (In1 under the front row, In4 under the
back row), so that each 0.38 mm wide contact pad looks at ground 0.24 mm away instead of 0.076 mm.
One review computed about 50 ohm across a pair over the uncut plane and about 84 ohm with the openings,
against the 85 ohm of the tracks; another put the uncut plug end at about 70 ohm. The router is kept off In2 under the contacts, and
`check_pcb.py` fails the build unless all eight have an open plane and ground behind it.

**Shell lands.** Four 1.5 mm square pads on the ears, beside the plug's shell on both faces, are
Framework's: its template has them "for manual soldering for additional strength". They are not pasted;
bridge each to the shell with an iron after reflow. Every insertion of the card goes through this plug.

**VBUS.** Four vias, two behind each pair of facing VBUS contacts, drop VBUS onto In3, where a 4 mm wide field under the lane parts narrows
to a channel 1.65 mm wide and runs along the south ear to the eFuse (U4) in the south-west corner, south
of the shell land there; its input TVS (D20) is on the back under it. Reviews computed 4 to 7 mohm
from the plug to the eFuse. Rule areas keep vias out of that copper, the router and the
plane-stitching script both honour them, and `check_pcb.py` fails the build unless a 1 mm wide path
exists from both rows of the plug to the eFuse.

### The cable marker

Before a USB4 or Thunderbolt host brings up a link it asks the cable what it can carry: a USB Power
Delivery message addressed to the cable's plug (SOP'), answered by a marker chip in that plug. A card
with a fixed plug has no cable. The Type-C specification covers the case: a USB4 device that is
"directly connected or has a captive cable" answers that question itself, "as a captive passive cable",
and a host that gets no answer leaves USB4 discovery (release 2.4, sections 3.4.3 and 5.4.3.2). The
bridge firmware in circulation comes from enclosures with a receptacle, where answering for the cable
would be wrong, and it cannot be counted on to do so here.

So the card carries what a cable carries: **U6, a Hynetek HUSB332A_U31DA**, on the CC wire, fed from the
plug's VCONN contact, with C99 at its supply pin. The resistor a host looks for on VCONN (Ra) is inside
the chip. It needs no programming: this ordering code ships as a 1 m passive USB 3.2 Gen 2 cable, which
a host takes as good for 10 Gbit/s per lane. HUSB332B_U31DA has the same pins and ships as a USB4 Gen 3
cable (20 Gbit/s per lane); it would promise more than the plug is sold for.

What is not known: the vendor and current fields of the chip's stock answer (the datasheet does not
list them), how to rewrite it (not documented), and how each port controller takes it. TP16 (`CC`) and
TP17 (`VCN`) on the front of the north ear are there for a USB-PD analyser. On Linux the answer shows up
without one, under `/sys/class/typec/port*-cable/identity/`, and the link speed that came of it under
`/sys/bus/thunderbolt/devices/*/rx_speed`. If a bridge firmware turns out to answer for the cable
itself, two answers would collide: leave U6 off.

### Elsewhere

- **Flash** (U2) is north of the bridge, a 150 mil SOIC-8 that still takes a clip.
- **Test pads**: fifteen in three rows of five on the back under the flash, each with its name, and the
  marker's two on the front. Five
  names are shortened to fit: `TX` and `RX` (the bridge's UART), `FWEN` (FW_EN), `1V0F` and `3V3F`
  (the FireWire side's rails). The others are the parent's: `SDA`, `SCL`, `RST#`, `1V05`, `1V9`,
  `3V3`, `5V`, `VP`, `GND`, `12V`.
- **Cable power** (boost, eFuse, diode) and the 1394 protection are in the lump, where there is height
  for the 2.1 mm inductor.
- Silkscreen, front: `look at my cat at emma.pet`. Back: `thunderwire card rev A`. The connectors, the
  crystals and the ICs carry their designators (`gen/silk.py` finds each a spot off every land and
  part); the passives, diodes and Q1 do not, because nothing a fab can print fits between them. Use the
  KiCad board to place those.

## Enclosure

Two printed parts and one screw. [case/out/report.txt](case/out/report.txt) has every measured dimension
and the interference checks; the script fails if one of them does.

- **Tray** (`shell_bottom`): Framework's open-ended card body (30 x 32 x 6.8 mm, 1.5 mm walls and floor,
  the two rails with their latch pockets, the USB-C opening), carried on past the open end into the
  lower half of the lump. Inside: two ledges under the board's ears, a support post and a screw post in
  the lump, a window in the floor under the bridge, a pocket in the lump's floor under the boost
  inductor, and stops for the board: two blocks in front of the ears and two ribs behind the board's
  far edge, so that pushing a FireWire plug in or pulling it out loads the tray and not the USB-C plug
  or the one screw hole.
- **Lid** (`shell_top`): a 0.8 mm sheet over the card body with two hooks that go under the plug-end
  wall, and the upper half of the lump with the opening for the socket.
- **Lump**: starts at the edge of the bay, 19.7 mm long, 30 mm wide, 13.4 mm high, its underside flush
  with the card's. The whole card is 51.7 mm long without the plug, which stands 7 mm proud of the body.
- **Screw**: one M2 x 6 screw from below, through the tray's post and the board into an M2 x 3 heat-set
  insert in the lid's boss. `TW_SCREW=tap ./run case` draws a pilot for a thread-forming screw instead;
  the boss is printed lying down, where a formed thread pulls its layers apart.
- **Plug opening**: 0.2 mm clear of the plug's shell all round and centred on the board's mid-plane.
  Framework's is 0.085 mm tighter and centred 0.065 mm higher; this board carries the plug the other
  way up, so the opening is drawn to fit whichever way that offset turns out to point.
- **Assembly**: board in plug first with the socket end raised, slid home and lowered between its
  stops; lid hooked under the plug-end wall and swung down over the socket; screw; then, from outside,
  gap filler through the window and the plate glued over it. The report checks the board's and the
  lid's poses for collisions.
- **Printing**: FDM with a 0.4 mm nozzle. The tray prints on its outer face and needs support under
  the ledge cut at the plug end, in the latch pockets and under the plate's rebate; the lid stands on
  the lump's end wall. Not PLA: the card runs warm in a closed bay. PETG at least, ASA, ABS or PA12
  for choice.

What holds the card in the laptop is Framework's latch in the tray's pockets; on models whose latch
can be locked, lock it, because a FireWire plug takes several times the force of a USB one. A pull on
the cable goes from the socket's legs into a 0.8 mm board, from its far edge into the two ribs and
the end wall, and from the tray into the latch. Do not carry the laptop by the cable.

The lump is 13.4 mm high, about 2 mm more than what community measurements give for Framework's
Ethernet card, and like it stands 6.6 mm above the card body with its underside flush.

The card body's outside is a port of *Parametric Expansion Card* (c) 2021 Nirav Patel at Framework
Computer LLC, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from Framework's
[ExpansionCards](https://github.com/FrameworkComputer/ExpansionCards) repository, changed as listed at
the top of [case/shell.py](case/shell.py): no rounded front edge, an open end that continues into the
lump, a lid, and the inside. This is not a Framework product and Framework has not looked at it.

## Heat

The parent leaves room for a 10 x 10 x 6 mm heatsink under a vented lid. The card has 2.15 mm over the
board and sits in a bay with no airflow. What the shell offers is a way to the card's underside, the one
face that is outside the laptop:

- a 12 x 12 mm window in the floor under the bridge;
- a dispensed, non-setting thermal gap filler pressed through it onto the back of the board (2.05 mm
  deep, around the parts that stand there);
- a 25 x 20 x 1.0 mm plate glued into a rebate over it from outside, flush with the underside: an
  alumina insulator plate of the size sold for TO-3P transistors. Aluminium works as well if it is
  anodised or tied to ground; a bare metal plate floating 2 mm from the bridge would be an antenna.

This is a way for the heat to spread, not a heatsink. In still air a plate of that size gives off a
few tenths of a watt at a temperature a hand tolerates; more goes into whatever the laptop stands on,
and the rest leaves through the plug into the laptop and through the plastic. The heat also has to get
out of the die downwards, through the bridge's balls, the board's vias and the bypass capacitors under
it, before it reaches the filler. If the bridge really dissipates watts, this shell cannot carry them
and the card needs a metal lid on the package's top instead.

Nobody has measured what the bridge dissipates with one PCIe lane at 2.5 GT/s behind it, which is far
less traffic than the NVMe enclosures the 3 W figure comes from. Run the first board open on the bench
with a thermocouple on the bridge before closing the shell.

An earlier draft had a 14 x 14 mm metal plate behind a compressed 2.5 mm gap pad. The mechanical
review computed that the pad would push on the unsupported board with 2 to 9 N for good and bow it by
up to half a millimetre, and that the board's parts would plough through it on the way in; the EMI
review pointed at the floating metal. Hence filler, put in last, and ceramic.

## Checks

`./run drc` fails unless the parent's checks hold (DRC without errors, no unconnected pad, schematic
parity, no track on a plane layer, every pair matched end to end, every via in a pad intended, every
supply polygon in one piece) and these as well:

- the plug's footprint is at the position and on the side the shell is drawn for;
- every part is lower than the room the shell leaves at its position (card body, lump, inductor pocket),
  with 0.25 mm to spare;
- nothing stands on the two ledges or within 0.3 mm of a post;
- VBUS on In3 is at least 1 mm wide from both rows of the plug to the eFuse;
- under each of the plug's eight lane contacts the nearest plane is open and the layer behind it is
  ground;
- the cable marker's supply and CC pins are on the nets of the plug's VCONN and CC contacts;
- no plated hole under 0.3 mm has a pad under 0.45 mm;
- no silkscreen touches a land, the board's edge or other silkscreen.

One rule is relaxed: the plug's outermost contacts are 0.11 mm from the sides of their tongue, so
`hw/thunderwire.kicad_dru` allows the plug's pads 0.1 mm to the board edge. The edge is part of the
footprint, as on Framework's own cards.

`./run case` fails unless both parts are single valid solids, the card body measures 32 x 30 x 6.8 mm,
the walls and free heights measure what `mech.json` asks for, and neither part intersects the board, the
plug, the socket, the other part or any of the 226 component bodies, at rest and along the assembly path,
and the plug's shell clears the tray by more than 0.1 mm.

## Assembly

Both faces carry parts: 72 fitted on the front with both BGAs, 147 on the back. By hand or with a hot
plate and a stencil, in this order:

1. Dry-fit the plug (J1) on a bare board before anything else. It has to slide over the tongue without
   force; if it does not, the fab's thickness is wrong and no soldering will fix it.
2. Back first, with paste and reflow. Then the front, the back's parts hanging from their own solder;
   support the board at its edges in a nest (a spare board with the back's parts cut out will do).
3. Use a 0.08 mm stencil. The lands of the two BGAs are too small to release paste from a 0.10 mm one;
   if the parts arrive with their balls on, tacky flux alone on those lands is enough.
4. Before the FireWire controller goes down, compare its ball pattern with the artwork under
   magnification. The ball map has no public source and the pattern has only one right way round.
5. The plug, the four shell lands and the socket's legs last, with an iron. The plug's contacts and the
   empty option footprints are left out of the stencil files on purpose.
6. Parts stand 0.2 to 0.45 mm from the edges of both BGAs. Cover them with polyimide tape before any hot-air
   rework.

The placement file in `fab/` lists the fitted parts only.

## Bring-up

Before power, with a meter: no short from any rail's test pad to `GND`, and the socket's fourth and
sixth tails (counted from the marked end) on cable contacts 8 (VP) and 6 (VG).

The parent's [bring-up notes](../thunderwire/README.md#bring-up-notes) apply, without the two LEDs. For
bench work the bare board plugs into any ordinary Thunderbolt or USB4 port on the side of a computer,
where both faces can be reached with a flash clip and probes; support the board, it hangs on the plug.
An extension cable between plug and port is outside the Type-C specification and adds one more unknown.

First things to look at on this fork, in order:

1. The marker: once the port has attached (it needs the pull-down inside the bridge's CC pin for that),
   5 V on `VCN` (TP17) shows that the host found the marker's Ra and switched VCONN on; then read
   the cable identity on the host (see [The cable marker](#the-cable-marker)).
2. What the port grants: the voltage on `CC` (TP16) or the host's USB-PD log tells 1.5 A from 3 A.
3. The link: a USB4 or Thunderbolt device appears, at 20 Gbit/s. A USB 3 mass-storage device
   instead means USB4 discovery was abandoned: look at the marker first.
4. Temperature of the bridge, board open, before the shell is closed ([Heat](#heat)).
5. Cable power last, with a bus-powered FireWire device, watching the 5 V rail and the port.

A clip on the flash has 1.2 mm beside the tips of U2's leads before the next part (R24, R18) and
0.6 mm beyond the ends of its package (R45, R39, R44, R23, all 0.4 mm high). Program the flash before
soldering it if in doubt.

Worth a measurement while the board is open, because a review could only calculate them: 1.9 V on the
`1V9` test pad, whose track starts at the far side of the bridge (it wants 1.85 V at least, worst case about 1.86 V), the drive of the 24.576 MHz
crystal (calculated 130 to 230 uW against its 200 uW; raise R43 to 680 ohm or 1 k if it is high), and how
fast `5V` rises behind the eFuse (up to 7.3 ms by its datasheet; the bridge asks for its supplies
within 6 ms).

## Known compromises

The parent's [list](../thunderwire/README.md#known-compromises) minus the LED items, and:

- **No status light at all.** The eFuse fault outputs and the bridge's LED output are not connected.
- **One CC wire.** The bridge's CC2 is open, and VCONN feeds the marker and nothing else.
- **The marker is fixed at 10 Gbit/s per lane**, to match what the plug is sold for. A 40 Gbit/s link
  needs the B version of the chip and a plug nobody has rated for it.
- **Nothing limits the card to what the port grants** (see item 5 under
  [Before anyone orders boards](#before-anyone-orders-boards)).
- **The ground fence along the edges is thin.** `gen/fence.py` found room for 10 vias. The supply
  polygons on In3 still run to the board's edge in places, and a few ground islands on In2 and In3
  hang on one or two vias. The EMI review rated the risk to the laptop's radios low to moderate; its
  cheapest remedies, should Wi-Fi suffer, are a clip-on ferrite on the FireWire cable and copper tape
  inside the lid.
- **Around the plug's lane contacts** the reference changes planes (In2 and In3 under the contacts,
  In1 and In4 under the tracks), joined by the ground vias beside each pair. The 0201 parts in the
  lanes still sit over solid plane, as on the parent.
- **The USB 2.0 pair** runs as two single tracks, as on the parent, and one of them passes 0.16 mm from
  a USB4 lane's length-matching bump for 3 mm behind the plug.
- **The lump's side walls are 1.1 mm** in the lower half, 1.2 mm above, to leave 0.3 mm beside a board
  that is 27.2 mm wide in a 30 mm shell.
- **The lid over the card body is 0.8 mm** of printed plastic 26 mm across, held at the plug end by two
  hooks and at the lump by the screw. It will flex under a thumb.
- **The screw hole** has half a millimetre of board between it and the edge, and the tray's post
  around it is thin. The stops take the cable's load off it; the screw only holds the lid down.
- **Inner cores of 0.15 mm** put In2's signals closer to both planes than on the parent; nothing on In2
  is impedance-controlled.

## Reviews

Before this revision was committed it was read by five automated reviewers: large language models,
each given the generated files and a different brief, none of them a human engineer and none of them
a test. Three read it as an electrical design, a signal-integrity and EMI problem and a mechanical
one; a fourth, from a different vendor, read all of it; a fifth searched specifications and
Framework's documentation for the facts the others would need.

What they found and what was changed:

| Finding | Found by | Outcome |
|---|---|---|
| Nothing answers the host's question to the cable (SOP'), so USB4 would not come up | three of them, independently | fixed: marker chip U6 on CC and VCONN |
| Firmware could not fix that: the bridge is not up in time to answer | one | hence a separate chip |
| The plug's lane contacts sit 0.076 mm over solid plane: 50 to 70 ohm instead of 85 | two | fixed: planes opened under the contacts, checked by the build |
| The FireWire socket's shell reached ground through 22 mm of 0.1 mm track and a link | two | fixed: shell legs straight on the planes |
| Framework's four solder lands for the plug's shell were missing | two | fixed |
| A compressed gap pad bows the board and loads the plug; the board cannot be put in past it | two | fixed: gap filler, applied last from outside |
| A floating metal plate under the bridge resonates at 5 to 6 GHz | one | fixed: ceramic plate (or grounded metal) |
| A 14 mm plate gives off almost nothing in still air | two | plate enlarged to 25 x 20 mm; README no longer calls it cooling |
| The screw sits in thin material on both parts; a thread formed in the lid's boss splits it | one | hole moved inboard, heat-set insert the default, board stops added |
| The plug opening is centred for Framework's plug orientation, 0.03 mm from this one's shell | two | fixed: recentred and widened, floor relieved under the shell's rim |
| The stack-up added up to 0.74 mm against a plug made for 0.80 | two | nominal stack-up now 0.80; fab note added |
| Part heights: 22 uF 0603 is 1.0 mm, the crystal 0.9 mm | one | corrected in `mech.json`; both still fit |
| The count of vias in pads counted paste apertures as pads (119 for 62) | one | fixed |
| No ground vias along the edges; supplies run to the edge on In3 | one | partly: 11 vias; the supplies were not pulled back |
| The card can draw more than a 1.5 A port grants | one | documented, not changed |
| Parts stood 0.7 mm from the tips of the flash's leads, in a clip's way | one | fixed: 1.2 mm now |
| No 100 nF at the converters' input pins, no ferrite after the input eFuse | one | not changed: the parent's design |

Checked and found right, most of it by more than one of them: the plug's pin-out and the side each
row is on (nothing mirrored), the lane and SBU crossings, the AC coupling, the pair lengths, unbroken
ground under every fast pair away from the plug, the input copper, and the card body against
Framework's own model.

A second round, three reviewers of the same kind, read the board after every via had been given a 0.45 mm
pad. None found a new fault that would keep it from working; one advised against ordering boards before the
bridge's firmware image is in hand. They were also asked about assembly, placement and the printed text.
Two of them found the first item independently:

| Finding | Outcome |
|---|---|
| 1.9 V rail: 19 mV lost on the way to the bridge leaves 1 to 6 mV of margin in the worst case | fixed: wide feed on In2, 13 mV now, about 10 mV of margin (calculated) |
| Both crystals: load capacitors at the end of long wires with vias | fixed: no vias in either crystal's wires; 14 mm down to 6 mm for the worst one |
| Boost converter: feedback divider 12 mm away beside the switch node, boot capacitor behind a via | fixed: 2.8 mm and 1.7 mm, no vias |
| Cable-power clamp D23 three vias from the socket's VP contact | fixed: on the back beside the bead that feeds the contact |
| Supply capacitors of U5 and U6 too far away, none at U24 | fixed; C100 is new |
| DS0/DS2 strap wire 16 mm long round a crystal, its level only 2.75 V | fixed: 3 mm, 3.0 V |
| +5 V track behind the eFuse loses about 50 mV at full load | fixed: 0.56 mm wide instead of 0.35 |
| Lane capacitors 0.10 mm apart, land to land | fixed: 0.15 mm |
| Solder mask opening of one ball reaches towards its neighbour's via | fixed: openings the size of the land |
| Paste on the empty option footprints, on the plug and all over U6's centre pad; unfitted parts in the placement file | fixed |
| Printed names over lands and over each other, too small for the fab | fixed, and checked by the build |
| The card can draw more than a 1.5 A port grants | documented, not changed |
| No fiducials or panel rails | not added: only an assembly house needs them |

Two of the first round's findings are the parent's as much as the card's and are not fixed there: the socket
shell's long path to ground, and the count of vias in pads in its README.

## Sources

Those of the [parent](../thunderwire/README.md#sources), and:

- Framework Computer, [ExpansionCards](https://github.com/FrameworkComputer/ExpansionCards) (CC BY 4.0):
  the card's mechanical drawing and OpenSCAD model, and the KiCad template whose plug footprint this
  one's pad positions were compared with.
- Framework's knowledge base: which bays of which model are USB4 or Thunderbolt, and what current they give.
- Molex 105444 sales drawing and product specification (USB Type-C plug, straddle mount, 0.8 mm board).
- USB Type-C Cable and Connector Specification, release 2.4: plug and receptacle contact names, cable
  wiring (SuperSpeed pairs, SBU crossing), CC and VCONN, and sections 3.4.3, 5.4.3.2 and F.1.6 on
  devices without a cable.
- Hynetek HUSB332A and HUSB332B datasheets: pins, package outline and the factory default of each
  ordering code.
