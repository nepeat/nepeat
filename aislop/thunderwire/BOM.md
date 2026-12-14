# thunderwire BOM: what got picked, and why

Full line-item list: [bom/bom-table.md](bom/bom-table.md) (generated) and
[bom/thunderwire-bom.csv](bom/thunderwire-bom.csv). 62 lines buy the 263 fitted parts; 8 more lines
describe 14 option footprints that stay empty.
Everything below was checked on 2026-12-14; stock numbers are a snapshot, not a promise.

## The chain

```
USB-C (TB3 / TB4 / USB4)  ->  ASM2464PD  ->  PCIe x1, 2.5 GT/s  ->  XIO2213B  ->  1394b 9-pin bilingual
```

Two chips instead of Apple's two dongles (TB3-to-TB2, then TB-to-FireWire, each with its own
Thunderbolt controller).

## Keeping the list short

- **Passives come from one table.** [gen/catalog.py](gen/catalog.py) lists 18 resistors, 14 capacitors
  and one ferrite bead, and the netlist cannot place anything else: an unlisted value stops the build.
  A value has a line only where a datasheet names it or where no listed value does the job.
- **A line's rating is the worst case over every place it is used**, so one line covers all of a
  value: every 100 nF is 50 V X7R (three of them sit on cable power), every 22 uF 0805 is 25 V,
  every 10 uF 0603 is 10 V.
- **Dividers are built from what is already on the list**: 100 k lower legs on the bucks, 11.3 k
  under both the 4.0 V input sense and the 11.9 V boost feedback, 12.1 k (the bridge's REXT value)
  under the 2.92 V reset sense. Where one part would have needed its own value, two listed ones are
  used instead: 2 x 1 k for the 2 k of the cable-power limit, 2 x 10 k for the 5 k of the 1394 TPB
  termination.
- **One part number per job**: four TPS62823 bucks, two TPS3808G01 supervisors (each with CT pulled
  to its supply for a fixed 300 ms, so neither needs a timing capacitor), one bead for the supply
  filters and for cable power, a fixed 1.8 V LDO with no divider, two LED colours.

| Resistor | Fitted | Used for |
|---|---:|---|
| 0 ohm | 2 | VCCA33 feed, shell-to-ground link (and three unfitted option links) |
| 56.2 ohm | 5 | 1394 line termination (4), oscillator series resistor |
| 470 ohm | 2 | LKON pull-up (TI: 470 ohm or less), HDDPC to FW_EN |
| 1 k | 13 | XIO2213B straps (TI: 1 k), LEDs, PRSNT#, the two halves of the cable-power limit |
| 4.7 k | 10 | pull-ups and straps, VBUS sense, power-good to RST# |
| 6.34 k | 1 | 1394 PHY bias: TI's value, 1 % |
| 10 k | 11 | pull-ups and pull-downs, the two halves of the TPB 5 k |
| 11.3 k | 2 | lower leg of the 4.0 V input sense and of the boost feedback |
| 12.1 k | 2 | ASM2464PD REXT, lower leg of the reset sense |
| 14.5 k 0.1 % | 1 | XIO2213B PCIe TX reference |
| 40.2 k | 3 | 2.4 A input limit, boost compensation, cable-power UVLO/OVLO string |
| 75 k | 2 | 1.05 V feedback, upper leg of the reset sense |
| 100 k | 16 | feedback lower legs, dividers, pull-ups and pull-downs, supervisor delay select |
| 150 k 0.1 % | 3 | 1.9 V feedback, 1.5 V feedback, boost frequency |
| 324 k 0.1 % | 1 | 1.9 V feedback |
| 453 k | 2 | 3.3 V feedback, cable-power sense |
| 1 M | 2 | TPA shield bleed, top of the UVLO/OVLO string |
| 220 k (0201) | 9 | USB4 lane bleeds (8), boost current limit |

Where a shared value is not the one a datasheet prints, this is what it costs:

| Place | Textbook | Fitted | Effect |
|---|---|---|---|
| XIO2213B PCIe TX reference | 14,532 ohm; TI suggests 14.3 k + 232 ohm, 1 % each | one 14.5 k 0.1 % | 0.2 % low, inside the band of TI's own pair. The value is from the XIO2001 data manual; the XIO2213B manual names the pins without a value |
| 1394 cable-power sense (CPS) | about 400 k | 453 k | the detect threshold moves up 13 %, to 5.3-8.5 V, against a 12 V supply |
| 1394 TPB common-mode resistor | 5 k | 2 x 10 k in parallel | none |
| Cable-power limit (TPS259631 ILM) | one resistor | 2 x 1 k in series | 0.46 A typical |
| 1.9 V feed-forward capacitor | 80 pF for a 150 k lower leg (TPS6282x: 12 us / R2) | 120 pF, as on the other three rails | zero and pole sit 1.5 times lower (4.1 and 12.9 kHz). **Judgement, not measured** |
| Boost frequency | free choice | 150 k: 0.9 MHz | inductor ripple 1.5 A peak to peak |
| Boost current limit | free choice | 220 k in 0201: 4.7 A | under the inductor's 5.6 A saturation current; an 0201 part in a power stage, because the value is already on the board in that size |
| 1.9 V divider | 1 % parts are not enough: VCCL is 1.85-1.95 V | 324 k / 150 k at 0.1 % | the two 0.1 % lines stay; the 150 k line is 0.1 % everywhere it is used |

What is left as single-use lines, and why: 6.34 k, 14.5 k and 324 k above; 10 pF (crystal load),
270 pF (TI's TPB value) and 4.7 uF 25 V (the most the Type-C specification lets a sink put on VBUS
ahead of its switch).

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

## FireWire side: TI XIO2213B (and its two drop-ins)

The awkward truth: **TI has obsoleted every PCIe-to-1394b part it made.** TI's own packaging addenda
(datasheets regenerated 2025-11 to 2026-09) say:

| Part | TI status | What it is |
|---|---|---|
| XIO2213BZAY / ZAJ | Obsolete | PCIe to 1394b OHCI + 3-port PHY (the chip on nearly every FireWire 800 PCIe card) |
| XIO2221ZAY | Obsolete | same, 1 port |
| XIO2213AZAY | NRND | older revision, needs an external 1.95 V PHY supply |
| TSB81BA3E, TSB41BA3D (1394b PHYs) | Obsolete | |
| TSB82AA2B (1394b link, PCI), XIO2001 (PCIe-to-PCI) | Active | a 3-chip "all active" chain would still need an obsolete PHY |

So "a TI FireWire chipset" means channel stock. What can actually be bought (FindChips, 2026-12-14):

| Part | Where | Stock | Price |
|---|---|---|---|
| XIO2213AZAY | Rochester Electronics (TI-authorised) | 6,479 | $18.30 @ 25 |
| XIO2221ZAY | Rochester Electronics (TI-authorised) | 160 | $9.69 @ 25 |
| XIO2213BZAY | Win Source (broker) | 419 | $29 @ 2, $23 @ 8 |
| XIO2213BZAY | LCSC | 2 | $19.62 |
| XIO2213BZAJ (7x7 mm, 0.5 mm pitch: different footprint, not used) | Rochester | 5,762 | $8.84 @ 25 |
| any of them | a donor FireWire 800 PCIe card (about $15-25) | | also yields the socket |

**The board takes all three ZAY parts on one footprint.** XIO2213BZAY, XIO2213AZAY and XIO2221ZAY
share the 167-ball 12x12 mm, 0.8 mm pitch ballout (compared ball by ball from the three TI data
manuals). The differences are two straps and one supply, all brought out as option footprints:

| | XIO2213BZAY (default) | XIO2221ZAY | XIO2213AZAY |
|---|---|---|---|
| A06 | VREG_PD: 1k to GND | same | TESTW: 1k to +3V3_FW |
| B12 | VDD_33_AUX: 10k to GND (no aux supply) | VDD_33: fit the 0R to +3V3_FW instead | VDD_33: fit the 0R to +3V3_FW instead |
| PHY core 1.95 V | internal regulator | internal regulator | fit the DNP group: U17 (TLV75801P at 1.95 V), its divider and capacitors, and the two beads |
| ports 1 and 2 | unused, strapped DS-only | reserved balls, left open | unused, strapped DS-only |

Is anything cheaper or more reliable than TI? Not in a form this board can use.
- The only other 800 Mbit/s PCIe controller is LSI/Agere FW643E; the L-FW643E-2 is the chip in
  Apple's Thunderbolt to FireWire adapter (next to an Intel DSL2210). It is grey market only, and
  its datasheet was never public:

  | | TI XIO2213B (fitted) | LSI L-FW643E-2 |
  |---|---|---|
  | Structure | PCIe-to-PCI bridge, PCI OHCI link and PHY in one package (two PCI devices) | native PCIe OHCI link and PHY (one PCI device) |
  | 1394 ports | 3, S800 | 3, S800 bilingual |
  | Supplies | 3.3 V and 1.5 V | 3.3 V and a 1.0 V core (the brief's "single 3.3 V" relies on an on-chip regulator) |
  | Clock | 98.304 MHz low-jitter oscillator | 24.576 MHz crystal |
  | Package | 167-ball, 12x12 mm, 0.8 mm pitch | BGA, 7x7 mm (an 11x11 mm version existed); pitch and ball map not published |
  | Typical power | no total in the data manual | 480 mW |
  | Documents | data manual and implementation guide, public | 2-page product brief; the datasheet sat behind LSI's customer login |
  | Linux `firewire-ohci` quirks | reset-packet quirk (all TI) | MSI off on revision 06 only |
  | Supply (2026-12-14) | obsolete; TI-authorised Rochester stock of the A and the ZAJ | broker listings only, asking $2.50 to $21; no authorised stock found |

  The LSI column is from the November 2008 product brief and the kernel source. On paper it would
  turn the 1.5 V rail into a 1.0 V one and remove the oscillator, its LDO and the XIO2213A option
  group. Without a ball map the
  footprint and netlist cannot be generated, and a broker-only part has no traceable source, so the
  board stays on TI until a datasheet turns up.
- VIA VT6315N, JMicron JMB38x and Ricoh are 400 Mbit/s (1394a) only.
- "Other chipsets burn" is not what the documents say. TI's SLEA072A: *"All 1394 PHY devices are
  susceptible"* to the same failure, a "late VG" hot-plug where cable power reaches the TPA/TPB pins
  before ground mates. It is worst above 15 V cable power and with worn 6-pin connectors. The fix is
  in the port design, not the brand, so this board has:
  - TPD4S1394 (TI, active): clamps both pairs and drops FWPWR_EN about 2 us after a late-VG event;
  - TPS259631 eFuse gated by FWPWR_EN, 0.46 A limit, auto-retry;
  - 12 V cable power instead of the 25-30 V old Macs put out (TI: damage is rare below 15 V);
  - a 60 V Schottky so another power provider on the bus (up to 33 V) cannot back-feed;
  - the 9-pin socket, whose ground contacts mate first far more reliably than the 6-pin.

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

## Power

USB-IF caps a non-captive Thunderbolt bus-powered device at 12 W (4.0-5.5 V), and the adapter cannot
ask the host for more. The input is therefore a current-limited eFuse, and the FireWire cable power is
budgeted inside what is left: about **5 W (12 V, 0.4 A guaranteed, 0.46 A limit)**. That runs bus-powered
audio interfaces and hubs; a spinning 2.5" drive that wants 7 W at start-up needs its own supply.

| Rail | Part | Notes |
|---|---|---|
| VBUS | TVS0500 clamp, then **TPS25200** eFuse | 20 V tolerant input, 5.4 V output clamp, 2.4 A limit (40.2 k), soft start, reverse blocking when off |
| +5V | eFuse output | feeds the four bucks and the boost |
| +3V3 | TPS62823 buck, 453 k / 100 k (3.318 V) | ASM I/O, flash, feeds the FireWire-side switches |
| +1V9 | TPS62823 buck, 324 k / 150 k 0.1 % (1.896 V) | ASM VCCL (1.85-1.95 V), 0.46 A max |
| +1V05 | TPS62823 buck, 75 k / 100 k | ASM core, 1.8 A max |
| +1V5_FW | TPS62823 buck, 150 k / 100 k, enabled by FW_EN through an RC | XIO2213B core: first rail up, last down |
| +3V3_FW | TPS22919 load switch, on with the 1.5 V power-good | XIO2213B I/O and analog; discharged through the switch's own 24 ohm when off |
| +1V8_OSC | TLV75518P fixed 1.8 V LDO from +3V3_FW | 98.304 MHz oscillator (a 1.8 V +/-5 % part) |
| +1V95_PHY | TLV75801P LDO at 1.95 V and two beads, **all DNP** | PHY core supply of an XIO2213A only; the B and the 2221 make it themselves |
| +12V_BST | TPS61089 boost at 11.9 V (100 k / 11.3 k), 0.9 MHz, 4.7 A switch limit | held off by a TPS3808G01 whenever +5V is under 4.0 V, 0.3 s retry |
| FW_VP | TPS259631 eFuse: 0.46 A limit, on above 9.8 V, off above 13.7 V, 0.44 V/ms turn-on | 1394 cable power; then the PMEG6020 diode, SMF33A, ferrite |

The bucks are the 3 A member of the TPS6282x family on every rail. The 1 A and 2 A members share the
package, the pinout and the 0.6 V feedback, and the inductor (5 A) is rated for the 3 A part's current
limit, so one part number serves all four.

Sequencing and reset, FireWire side: FW_EN (the bridge's HDDPC output through 470 ohm, pulled down so the
side stays dark while the bridge is in reset) starts the 1.5 V buck; its power-good switches 3.3 V on; a
TPS3808G01 set to 2.92 V (75 k / 12.1 k) releases FW_RST# 300 ms later. That is 180 ms at the part's worst,
against the 100 ms PCIe wants between good power and the end of PERST#; a timing capacitor on the same
part is +/-40 % and would need 167 ms nominal to promise that. Until then an SN74LVC1G08 holds the XIO's
PERST# low and a BSS138W holds CLKREQ# low. Bridge side: both core bucks' power-goods gate ASM_RST#
through 4.7 k (a power-good pin may sink 1 mA).

All TI power and protection parts above are Active in TI's current datasheets. Live stock was only
confirmed for some of them before the price-comparison site started rate-limiting:
TPS61089RNRR, TPS22919DCKR, TPD1E01B04 (the 0201-size DPY package is what the board uses), TPD4S1394DQLR
(21k at Rochester), DFE201612E-R47M. A web search on 2026-12-14 found TLV75518PDBVR and BLM15PX121SN1D
(120 ohm, 2 A at 85 C, 55 mohm) listed active at DigiKey, and the 14.5 k 0.1 % resistor (Yageo
RT0402BRE0714K5L) in stock at LCSC (C853036). **Not stock-checked**: TPS25200DRVR, TPS62823DLCR,
SN74LVC1G08DCKR, BSS138W, TPS3808G01DBVR. They are mainstream catalogue parts; check when you order.

## Not yet confirmed

- Y1 (25 MHz crystal) and X1 (98.304 MHz oscillator) part numbers are examples built from the
  vendors' ordering codes. The requirements are in the description column; confirm the exact code.
- TPS61089 loop compensation (40.2 k / 10 nF, no second capacitor: it works out under the 10 pF below
  which the datasheet says to leave it out) is calculated from the datasheet equations for 15-30 uF of
  output capacitance left under bias. The feed-forward capacitors on the bucks are the datasheet's
  120 pF, which is a compromise on the 1.9 V rail (table above). Check the boost's step response and
  the 1.9 V rail's load step on the bench.
- The LEDs have no part number. With 1 k from 3.3 V a part with a forward voltage near 2 V (red,
  yellow-green) gets about 1.3 mA; an InGaN green near 3 V gets a few tenths of a milliamp.
- The ASM2464PD's HDDPC polarity and its CLKREQ# handling depend on the firmware image; the board has
  straps for both (see the bring-up list in the README).
- 110 ohm and 90 ohm trace geometries are scaled from the fab's 85 ohm numbers (see README).
