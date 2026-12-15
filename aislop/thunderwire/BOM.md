# thunderwire BOM: what got picked, and why

Full line-item list: [bom/bom-table.md](bom/bom-table.md) (generated) and
[bom/thunderwire-bom.csv](bom/thunderwire-bom.csv). 58 lines buy the 223 fitted parts; 5 more lines
describe 9 option footprints that stay empty.
Everything below was checked on 2026-12-14; stock numbers are a snapshot, not a promise.

## The chain

```
USB-C (TB3 / TB4 / USB4)  ->  ASM2464PD  ->  PCIe x1, 2.5 GT/s  ->  L-FW643E-2  ->  1394b 9-pin bilingual
```

Two chips instead of Apple's two dongles (TB3-to-TB2, then TB-to-FireWire, each with its own
Thunderbolt controller).

## Keeping the list short

- **Passives come from one table.** [gen/catalog.py](gen/catalog.py) lists 18 resistors, 13 capacitors
  and one ferrite bead, and the netlist cannot place anything else: an unlisted value stops the build.
  A value has a line only where a datasheet names it or where no listed value does the job.
- **A line's rating is the worst case over every place it is used**, so one line covers all of a
  value: every 100 nF is 50 V X7R (three of them sit on cable power), every 22 uF 0805 is 25 V,
  every 10 uF 0603 is 10 V.
- **Dividers are built from what is already on the list**: 100 k legs on the bucks, 11.3 k
  under both the 4.0 V input sense and the 11.9 V boost feedback, 12.1 k (the bridge's REXT value)
  under the 2.92 V reset sense. Where one part would have needed its own value, two listed ones are
  used instead: 2 x 1 k for the 2 k of the cable-power limit, 2 x 10 k for the 5 k of the 1394 TPB
  termination, 2 x 100 k for the 200 k of the cable-power sense.
- **One part number per job**: four TPS62823 bucks, two TPS3808G01 supervisors (each with CT pulled
  to its supply for a fixed 300 ms, so neither needs a timing capacitor), one bead for the three
  FW643E supply filters and for cable power, one 2.2 uF 0201 for every bypass capacitor under both
  BGAs.
- **Nothing that a closed shell hides or that goes nowhere.** Revision C took out three status LEDs that
  sat under the lid, the pull-ups on two open-drain outputs nothing reads (the input eFuse's FAULT#, the
  FW643E's WAKE#) and the 10 nF that sat across the 0 ohm shell-to-ground link: nine parts and two lines.
  Revision D has two LEDs again, where they can be seen: side-view parts at the two ends, looking out
  beside the ports (five parts and two lines; see [Status LEDs](#status-leds)).

| Resistor | Fitted | Used for |
|---|---:|---|
| 0 ohm | 2 | VCCA33 feed, shell-to-ground link (and two unfitted option links) |
| 56.2 ohm | 4 | 1394 line termination |
| 470 ohm | 2 | HDDPC to FW_EN, series resistor on the FW643E crystal |
| 1 k | 6 | the three LED currents, PRSNT#, the two halves of the cable-power limit (and one unfitted option) |
| 4.7 k | 8 | bridge pull-ups and straps, VBUS sense, power-good to RST#, FW_EN pull-down (and four unfitted options) |
| 10 k | 14 | FW643E straps and pull-ups, bridge pull-ups, enables, the two halves of the TPB 5 k |
| 11.3 k | 2 | lower leg of the 4.0 V input sense and of the boost feedback |
| 12.1 k | 2 | ASM2464PD REXT, lower leg of the reset sense |
| 40.2 k | 3 | 2.4 A input limit, boost compensation, cable-power UVLO/OVLO string |
| 75 k | 2 | 1.05 V feedback, upper leg of the reset sense |
| 100 k | 18 | feedback legs, dividers, pull-ups and pull-downs, supervisor delay select, the two halves of the cable-power sense |
| 150 k 0.1 % | 3 | 1.9 V feedback, 1.0 V feedback, boost frequency |
| 324 k 0.1 % | 1 | 1.9 V feedback |
| 453 k | 2 | 3.3 V feedback, FW643E reset capacitor discharge |
| 1 M | 2 | TPA shield bleed, top of the UVLO/OVLO string |
| 220 k (0201) | 9 | USB4 lane bleeds (8), boost current limit |
| 191 ohm (0201) | 1 | FW643E PCIe SerDes reference (REXT) |
| 2.94 k (0201) | 1 | FW643E 1394 PHY bias (R0) |

Where a shared value is not the one a datasheet or a reference design prints, this is what it costs:

| Place | Reference | Fitted | Effect |
|---|---|---|---|
| FW643E cable-power sense (TPCPS) | 200 k (Apple) | 2 x 100 k in series | none |
| FW643E reset capacitor discharge | 470 k (Apple) | 453 k | none that matters: Apple notes that LSI allows leaving the network out |
| FW643E crystal network | 22 pF + 22 pF and 412 ohm (Apple, crystal unknown) | 10 pF + 10 pF and 470 ohm, for a crystal specified at 8 pF | **calculated, not measured**: 5 pF from the capacitors plus about 3 pF of pins and copper |
| FW643E transmit pair, AC coupling | 100 nF (Apple); the PCIe 1.1 text allows 75 to 200 nF | 220 nF 0201, the value on every other lane | 10 % over the 1.1 maximum, inside the 75 to 265 nF that the base specification gives for 2.5 GT/s from revision 3.0 on (that range is quoted from secondary sources). A larger capacitor only lowers the corner frequency. Two 0402 parts do not fit side by side on the 0.5 mm ball pitch |
| TPBIAS filter | 0.33 uF (1394 TA design guide, Apple) | 330 nF in 0201 | the nominal value; a 6.3 V 0201 part keeps roughly 0.25 uF at the 1.9 V bias (**estimate** from typical X5R curves) |
| 1394 TPB common-mode resistor | 5 k | 2 x 10 k in parallel | none |
| 1394 TPB common-mode capacitor | 220 pF (Apple), 270 pF (the design guide's reference circuits) | 270 pF | none |
| Cable-power limit (TPS259631 ILM) | one resistor | 2 x 1 k in series | 0.46 A typical |
| 1.9 V and 1.0 V lower feedback leg | at most 120 k, for 5 uA through the divider (TPS6282x) | 150 k: 4 uA | the feedback pin's leakage (50 nA at most) moves either output by up to 0.5 % instead of 0.4 %. Both feedback nets are short and on the back, away from the switch node |
| 1.9 V and 1.0 V feed-forward capacitors | 80 pF for a 150 k lower leg (TPS6282x: 12 us / R2) | 120 pF, as on the other two rails | zero and pole sit 1.5 times lower. **Judgement, not measured** |
| Boost frequency | free choice | 150 k: 0.9 MHz | inductor ripple 1.5 A peak to peak |
| Boost current limit | free choice | 220 k in 0201: 4.7 A | under the inductor's 5.6 A saturation current; an 0201 part in a power stage, because the value is already on the board in that size |
| 1.9 V divider | 1 % parts are not enough: VCCL is 1.85-1.95 V | 324 k / 150 k at 0.1 % | the two 0.1 % lines stay; the 150 k line is 0.1 % everywhere it is used |

What is left as single-use lines, and why: 191 ohm, 2.94 k (the FW643E's two reference resistors, at
the values every Apple board uses) and 324 k above; 270 pF (the TPB common-mode capacitor) and 4.7 uF 25 V (the most the
Type-C specification lets a sink put on VBUS ahead of its switch).

## Thunderbolt side: ASMedia ASM2464PD

| Candidate | Status | Pinout public? | Buyable as singles | Verdict |
|---|---|---|---|---|
| **ASMedia ASM2464PD** (PDX is pin-compatible plus lane splitting) | active | yes, through open hardware (below) | Alibaba / AliExpress / Taobao / LCSC C7509569, about $20-60 | **picked** |
| Intel JHL6340 (Alpine Ridge) | EOL, last ship 2022-07 (Intel PCN 118405) | only via Antmicro's Apache-2.0 KiCad design | brokers | no |
| Intel JHL7440 (Titan Ridge) | EOL, last ship 2026-06 (Intel PCN 857042) | no | brokers | no |
| Intel JHL8440 (Goshen Ridge) | Mouser lists it obsolete | no | no | no |
| Intel JHL9440 / JHL9480 (TB4 / TB5 accessory) | active | no (NDA) | Mouser/Avnet backorder, about $25 | no public data to design from |

Why the ASM2464PD:
- Integrated Type-C CC logic and a 5 V PD sink PHY, so there is no external PD controller and no
  TI/Intel PD firmware blob to license.
- Firmware is a plain image in an external SPI flash (U2). ASMedia's own image is what enclosure
  vendors ship; there is no signed-NVM step like on Intel parts.
- Generic PCIe endpoints work behind it (eGPU docks such as the ADT-Link UT3G use this chip).
- The package is built for cheap boards: every signal sits on two 0.46 mm perimeter rings, the inner
  0.65 mm matrix is all power and ground. The open Leaves232 board runs it at 40 Gbit/s on 4 layers.

Where the pin data comes from: ASMedia does not publish a datasheet. The ball map in
`gen/data/asm2464pd_balls.json` is taken from the BSD-3-Clause
[openchips/JITx-ASM2464PDX_design](https://github.com/openchips/JITx-ASM2464PDX_design) and cross-checked
against the footprint in [a-little-wifi/ASM2464PD-test](https://github.com/a-little-wifi/ASM2464PD-test),
the MIT-licensed [Leaves232 enclosure](https://github.com/Leaves232/2230-USB4-SSD-Enclosure-Design)
(BOM, stackup, impedance table) and the copies of the ASMedia datasheet that circulate publicly.
No ASMedia document is redistributed here.

Risks to know about:
- **Thunderbolt-3-only hosts (2016-2020 Intel Macs, Alpine/Titan Ridge PCs) are unproven.** ASMedia
  claims TB3 interoperability; field reports conflict. Test on your host before building several.
- **Heat.** Up to about 2.8 W in a 10x10 mm package. The case has a slot for a stick-on heatsink.
- If the host only offers plain USB 3 (no PCIe tunnel) the bridge falls back to its NVMe-to-USB
  mode, which cannot reach a FireWire chip. The adapter needs TB3, TB4 or USB4 with PCIe tunnelling.

## FireWire side: LSI L-FW643E-2

The FireWire controller is the LSI (formerly Agere) L-FW643E-2: a PCI Express 1.1 x1 OHCI 1394b link
and a three-port S800 PHY in one 7x7 mm package. It is the chip in Apple's Thunderbolt to FireWire
adapter (next to an Intel DSL2210), in the Thunderbolt Display and in the 13-inch MacBook Pro, so it
is the 1394b controller with the longest record behind a Thunderbolt bridge.

Revision A of this board (commit `b1a54d8`) used TI's XIO2213B. Revision B changes to the LSI part
for what that removes: the 98.304 MHz oscillator and its regulator, the PCI bridge inside the TI
part, the option group for the XIO2213A, and two thirds of the package area. The board went from 263
fitted parts on 62 lines to 227 on 58, and revision C, which keeps the chip and trims around it, to
218 on 56 (223 on 58 in revision D, with its two status LEDs). What it costs is said here once, plainly: **this part has no
public datasheet and no authorised source.** For one board built for personal use that is acceptable.
For a product it would not be.

| | LSI L-FW643E-2 (fitted) | TI XIO2213B (revision A) |
|---|---|---|
| Structure | native PCIe OHCI link and PHY (one PCI device) | PCIe-to-PCI bridge, PCI OHCI link and PHY in one package (two PCI devices) |
| 1394 ports | 3, S800 bilingual (one used) | 3, S800 |
| Supplies | 3.3 V and a 1.0 V core (the brief's "single 3.3 V" relies on an on-chip regulator controller with an external pass transistor) | 3.3 V and 1.5 V |
| Clock | 24.576 MHz crystal | 98.304 MHz low-jitter oscillator |
| Package | 127 balls, 7x7 mm, 0.5 mm pitch (an 11x11 mm version exists) | 167 balls, 12x12 mm, 0.8 mm pitch |
| Typical power | 480 mW | no total in the data manual |
| Documents | 2-page product brief; the datasheet sat behind LSI's customer login | data manual and implementation guide, public |
| Linux `firewire-ohci` | `11c1:5901`; its one quirk (MSI off) is for revision 06, the -2 reports 08 | reset-packet quirk (all TI) |
| Supply (2026-12-14) | broker listings only, asking $2.50 to $21; no authorised stock found | obsolete; TI-authorised Rochester stock of the A and the ZAJ |

### Where the pin data comes from

LSI never published a datasheet for this part. The only public document is the two-page product
brief of November 2008. The ball map in `gen/data/fw643e_balls.json` and the hookup around the chip
were transcribed from the FW643E-2 pages of four Apple board schematics that circulate among repair
shops (three 13-inch MacBook Pro boards and the Thunderbolt Display). Those schematics are Apple's
and are **not in this repository**; the ball-to-signal table derived from them is.

| What | From | How far to trust it |
|---|---|---|
| Ball assignment: 127 balls on a 13 x 13 grid | the Apple schematics | transcribed twice independently and compared ball by ball (127 of 127 agree), then re-derived by two design reviews |
| Body 7x7 mm | product brief, board photographs | an 11x11 mm package exists too: see "Buying one" |
| Ball pitch 0.5 mm | **inferred**: 13 positions across a 7 mm body | not from a package drawing |
| Land 0.23 mm, height 1.2 mm | **inferred** from common 0.5 mm BGA practice | not from a package drawing; the land suits a 0.25 to 0.3 mm ball |
| Supplies, straps, reference resistors (191 ohm, 2.94 k), reset network | the Apple schematics | values copied; the deviations are in the table further up |
| TPBIAS capacitor, VAUX_DETECT, supply sequencing | 1394 Trade Association FireWire Design Guide 1.0 (2010), which has a section on the FW643 | followed, see below |
| Current on the 1.0 V rail (0.14 A) | a note on the Apple schematics | not measured |
| EEPROM contents | not public | no EEPROM fitted |

What the design guide asks of this chip, and what the board does:

- **Item 3.2:** 0.33 uF on TPBIAS for any PHY that is not TI's (1 uF is TI's value). Fitted: 330 nF.
- **Item 4.24:** VAUX_DETECT pulled high (it is pulled down inside), so that the sticky reset stays
  separate from the ordinary one. Fitted: 10 k to 3.3 V.
- **Item 4.25:** with separately controlled supplies, the 3.3 V has to be within 10 % before the
  1.0 V reaches 40 %, or the chip's reset has to be held low until the 3.3 V is there. The board does
  both (see Power).
- The guide's layout advice: the terminations are 6.5 to 8 mm of track from the balls (under 10 mm
  asked), and the pairs are 8.6 and 10.0 mm long from PHY to socket (12 mm at most suggested for a
  bilingual port). Revision B missed the second figure with 14.4 and 15.0 mm; revision C moved the
  socket 5 mm towards the chip.

Around the chip: a 2.2 uF 0201 capacitor on 19 of the 26 supply vias (Apple: 1 uF 0402, which does not
fit between vias 0.5 mm apart) plus one 10 uF, a ferrite bead for each of the three analog supplies
(PHY, 1.0 V SerDes, 3.3 V SerDes) as on the Apple boards. Fourteen of the capacitors return to a
ground via on an empty grid position in their own row, two directly and twelve over 1 to 3 mm of
0.15 mm bus; the five on vias beside the package return through the ground pour on the back.

### Buying one

- **Brokers.** FindChips on 2026-12-14 listed only independent sellers: 25 and 10 pieces at a US
  broker with no price, thousands at Chinese brokers. Ordering codes with several suffixes are in
  circulation (L-FW643E-2, L-FW643E2-F139G-DB, M-L-FW643E-2-BP). Which suffix is which package is not
  documented publicly, so **ask for the body size before paying**: the footprint takes the 7x7 mm,
  127-ball part and nothing else.
- **A donor board**: a PCIe FireWire 800 card built on this chip, Apple's own adapter, or a dead
  13-inch MacBook Pro logic board. The chip has to come off and be reballed.
- Parts from either source are untraceable. Expect to buy more than one.

### Software

- Linux binds `firewire-ohci` to `11c1:5901`. The driver's only FW643 quirk turns MSI off on
  revision 06; the -2 reports revision 08. A PCI quirk from February 2024 that stopped the kernel from
  resetting the bus behind this chip (29a43dc130ce) was reverted a month later (302b84e84d10): the
  chip does recover from a secondary bus reset.
- **GUID.** No EEPROM is fitted, as on the MacBook Pro, where the GUID has to come from the host
  since the board has no EEPROM either. Nothing supplies one here, so expect the controller to come
  up with an empty GUID (see the bring-up list in the README). The footprint for a 24LC02 is on the board; the image
  format is not public, and the practical source of a valid image is the EEPROM of a donor card.

### Ports that burn

"FireWire ports of brand X burn" is not what the documents say. TI's SLEA072A: *"All 1394 PHY
devices are susceptible"* to the same failure, a "late VG" hot-plug where cable power reaches the
TPA/TPB pins before ground mates. It is worst above 15 V cable power and with worn 6-pin connectors.
The fix is in the port design, not the brand, so this board has:
- TPD4S1394 (TI, active): clamps both pairs and drops FWPWR_EN about 2 us after a late-VG event;
- TPS259631 eFuse gated by FWPWR_EN, 0.46 A limit, auto-retry;
- 12 V cable power instead of the 25-30 V old Macs put out (TI: damage is rare below 15 V);
- a 60 V Schottky so another power provider on the bus (up to 33 V) cannot back-feed, with the
  chip's cable-power sense taken on this board's side of it;
- the 9-pin socket, whose ground contacts mate first far more reliably than the 6-pin.

Other 1394 silicon: VIA VT6315N, JMicron JMB38x and Ricoh are 400 Mbit/s (1394a) only, and TI has
obsoleted every PCIe-to-1394b part it made (XIO2213B, XIO2221; the XIO2213A is not recommended for
new designs).

## Connectors

- **J1 USB-C: Molex 105450-0101.** Stocked everywhere, stock KiCad footprint and 3D model, and it is
  the receptacle on the open Leaves232 ASM2464PD board that runs at 40 Gbit/s. Upgrade path if you
  want a part with Thunderbolt 4 on its datasheet: JAE DX07S024JAAR1100 (different footprint).
- **J2 FireWire: YWF PI4FW-R22B-003** (LCSC C55061496, vendor drawing P-I4F-005). Adam Tech
  MFW-D-S-RA-SMT-2 has the same land pattern; Newnex RFB-9001 is the other in-stock 9-pin socket
  (footprint unconfirmed). Molex 46270-0001 and TE 1734047-1, the classic parts, are obsolete.
- Pad order across the socket, left to right looking into it: TPB-, TPB(R), TPB+, VP, SC, VG, TPA-,
  TPA(R), TPA+. That comes from the contact numbers on the YWF drawing combined with the plug-face
  figure in the 1394 Trade Association FireWire Design Guide. **Buzz it out against a real cable
  before ordering boards**: a mirrored assumption would swap VP with VG.

## Status LEDs

Both are side-view (right-angle) chip LEDs, so that they shine out of the end walls of the enclosure.

| | Part | Shows | Wiring |
|---|---|---|---|
| D21, beside the USB-C port | Kingbright APA1606CGCK: green 570 nm, 1.6 x 1.2 x 0.6 mm | the bridge's LED output for its PCIe port (GPIO15; behaviour set by the firmware) | +3V3, LED, 1 k, GPIO15 (active low) |
| D24, beside the FireWire port | Lite-On LTST-S326KGJRKT: red 631 nm and green 571 nm in one package, common anode, 3.0 x 2.0 x 1.0 mm | green: the FireWire side has its 3.3 V. Red as well: the cable-power eFuse reports a fault | +3V3_FW to the anode; green through 1 k to ground, red through 1 k to the TPS259631's FLT output |

- All three run at about 1.3 mA (AlInGaP parts with 2.0 to 2.1 V forward voltage on a 3.3 V rail): a few
  millicandela, meant to be looked at, not to light anything up. **Estimate**, scaled from the 20 mA figures.
- The FW643E has no activity or link output, so "FireWire side powered" is all the green can say.
- A fault shows as red and green together, which is orange: with a common anode the fault output cannot
  switch the green off. A part with four terminals would allow red alone.
- The 1 k of D21 sits between the LED and the bridge's ball, so a discharge into the opening in the
  enclosure meets a supply rail or a resistor.
- Pin order of both parts was read off the datasheet drawings and agrees with the stock KiCad
  footprints (LTST-S326: C1 = red, C2 = green on the centre terminal, anode at the other end; APA1606:
  pad 1 = cathode). The footprints in `hw/lib` copy the datasheet lands with a tighter courtyard.
- Supply on 2026-12-14: both are catalogue parts at DigiKey and LCSC (LTST-S326KGJRKT: LCSC C125116;
  APA1606CGCK: LCSC C3034701). The stock figures a web search returned differed from one regional page
  to the next, so check when you order.

## Power

USB-IF caps a non-captive Thunderbolt bus-powered device at 12 W (4.0-5.5 V), and the adapter cannot
ask the host for more. The input is therefore a current-limited eFuse, and the FireWire cable power is
budgeted inside what is left: about **5 W (12 V, 0.4 A guaranteed, 0.46 A limit)**. That runs bus-powered
audio interfaces and hubs; a spinning 2.5" drive that wants 7 W at start-up needs its own supply.

| Rail | Part | Notes |
|---|---|---|
| VBUS | TVS0500 clamp, then **TPS25200** eFuse | 20 V tolerant input, 5.4 V output clamp, 2.27 to 2.57 A limit (40.2 k), soft start, reverse blocking when off |
| +5V | eFuse output | feeds the four bucks and the boost |
| +3V3 | TPS62823 buck, 453 k / 100 k (3.318 V) | ASM I/O, flash, feeds the FireWire-side switch |
| +1V9 | TPS62823 buck, 324 k / 150 k 0.1 % (1.896 V) | ASM VCCL (1.85-1.95 V), 0.46 A max |
| +1V05 | TPS62823 buck, 75 k / 100 k | ASM core, 1.8 A max |
| +3V3_FW | TPS22919 load switch, on with FW_EN | FW643E I/O, PHY and SerDes supplies: first rail up; discharged through the switch's own 24 ohm when off |
| +1V0_FW | TPS62823 buck, 100 k / 150 k (1.000 V), enabled from +3V3_FW through 100 k / 100 nF | FW643E core and SerDes, 0.14 A; starts 0.7 to 3 ms after the 3.3 V is up |
| +12V_BST | TPS61089 boost at 11.9 V (100 k / 11.3 k), 0.9 MHz, 4.7 A switch limit | held off by a TPS3808G01 whenever +5V is under 4.0 V, 0.3 s retry |
| FW_VP | TPS259631 eFuse: 0.46 A limit, on above 9.8 V, off above 13.7 V, 0.44 V/ms turn-on | 1394 cable power; then the PMEG6020 diode, SMF33A, ferrite |

The bucks are the 3 A member of the TPS6282x family on every rail. The 1 A and 2 A members share the
package, the pinout and the 0.6 V feedback, and the inductor (5 A) is rated for the 3 A part's current
limit, so one part number serves all four.

Sequencing and reset, FireWire side: FW_EN (the bridge's HDDPC output through 470 ohm, pulled down so
the side stays dark while the bridge is in reset) closes the 3.3 V load switch. The 1.0 V buck is
enabled from that rail through an RC, so the core comes up after the 3.3 V, the order the 1394 TA
design guide gives for this chip. The buck's power-good releases the manual-reset input of a
TPS3808G01 that watches the 3.3 V at 2.92 V (75 k / 12.1 k), and FW_RST# follows 300 ms after both are
good. That is 180 ms at the part's worst, against the 100 ms PCIe wants between good power and the end
of PERST#; a timing capacitor on the same part is +/-40 % and would need 167 ms nominal to promise
that. Until then an SN74LVC1G97 holds the FW643E's PERST# low: a configurable gate wired as an AND,
chosen for its Schmitt-trigger inputs, because an open-drain reset on a 10 k pull-up and a filtered
PERST# are both slower than a plain LVC input allows. A BSS138W pulls CLKREQ# low for as long as the
FireWire side has its 3.3 V, so the reference clock is requested 300 ms and more ahead of the end of
reset. The chip's own power-on reset pin carries Apple's network on top (330 nF, 453 k). When FW_EN
drops, the 3.3 V is switched off and discharged within 2 ms and the 1.0 V follows 11 to 21 ms later.
Bridge side: both core bucks' power-goods gate ASM_RST# through 4.7 k (a power-good pin may sink 1 mA).

All TI power and protection parts above are Active in TI's current datasheets. Live stock was only
confirmed for some of them before the price-comparison site started rate-limiting:
TPS61089RNRR, TPS22919DCKR, TPD1E01B04 (the 0201-size DPY package is what the board uses), TPD4S1394DQLR
(21k at Rochester), DFE201612E-R47M. A web search on 2026-12-14 found BLM15PX121SN1D (120 ohm, 2 A at
85 C, 55 mohm) listed active at DigiKey. **Not stock-checked**: TPS25200DRVR, TPS62823DLCR,
SN74LVC1G97DCKR (active in TI's datasheet of November 2026), BSS138W, TPS3808G01DBVR. They are
mainstream catalogue parts; check when you order.

## Not yet confirmed

- **The FW643E footprint has never met a part.** Pitch, land and height are inferred (table above).
  Measure a chip before ordering boards.
- Y1 (25 MHz) and Y2 (24.576 MHz) part numbers are examples built from the vendors' ordering codes.
  The requirements are in the description column; confirm the exact code. Y2's load capacitors are
  calculated for an 8 pF crystal and are not Apple's values (table above): check the frequency on the
  bench, 1394 wants it within 100 ppm.
- How the FW643E behaves without a GUID EEPROM, and what REGCTL (left open, pulled down inside)
  selects. Both follow the MacBook Pro hookup.
- TPS61089 loop compensation (40.2 k / 10 nF, no second capacitor: it works out under the 10 pF below
  which the datasheet says to leave it out) is calculated from the datasheet equations for 15-30 uF of
  output capacitance left under bias. The feed-forward capacitors on the bucks are the datasheet's
  120 pF, which is a compromise on the 1.9 V and 1.0 V rails (table above). Check the boost's step
  response and the load step of those two rails on the bench.
- The ASM2464PD's HDDPC polarity and its CLKREQ# handling depend on the firmware image; the board has
  straps for both (see the bring-up list in the README).
- 110 ohm and 90 ohm trace geometries are scaled from the fab's 85 ohm numbers (see README).
