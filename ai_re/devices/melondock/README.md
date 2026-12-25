# melondock: Thunderbolt dock board that keeps a DPU running

A 168 x 80 mm board that gives a PCIe card such as a BlueField-2 its own 12 V, 3.3 V, reset and 100 MHz clock. Unplug the laptop and only the PCIe link goes away; the card should not notice. The Thunderbolt side is a bought NVMe enclosure, joined by an OCuLink cable. The card lies flat in a right-angle x16 socket, so the whole dock fits a 1U shelf.

**Design only.** Nothing has been built, simulated or measured. The board is routed and its checks pass, which does not show that it works. The biggest open question is whether the PCIe link trains with separate clocks at each end, and comes back after a replug.

![The board from the front, bracket end at the left](renders/board-iso.jpg)

## How it works

```mermaid
flowchart LR
  L[Laptop] -->|USB-C| T[Thunderbolt 5 NVMe enclosure]
  T -->|M.2 to OCuLink adapter, OCuLink cable| J1
  J1 -->|x4 data pairs only| S[x16 socket, x4 wired]
  E[J2: 12 V, EPS plug] --> H[Reverse block, hot-swap switch]
  H --> S
  H --> A[J3: PCIe 8-pin for the card]
  H --> R[3.3 V rails, 100 MHz clock, PERST#]
  R --> S
  H --> F[Six fans, fault light]
  B[J7: reset button] --> H
```

- **12 V present means card on.** No laptop, microcontroller or firmware is involved.
- **Only data crosses from the laptop side.** Its reset signal drives a "host present" light and nothing else. Its clock ends at two unfitted links.
- **Reset** cuts 12 V to the slot, J3, the fans and both 3.3 V rails for about 2.7 s, discharges them, then starts again. It cannot restart the enclosure, which runs on the laptop's USB-C power.
- **Fans** run at full speed until someone programs the controller. The red light comes on if any one of six stops, with no laptop attached.
- **Slot and 8-pin share one switch**, because a BlueField-3 must never have its 8-pin powered while the slot is off.

| Connector | Use |
|---|---|
| J1 | OCuLink from the enclosure's adapter |
| J2 | 12 V in. **EPS / CPU plug only**, not a PCIe 8-pin plug: the two have opposite polarity |
| J3 | 12 V out to cards with a PCIe 8-pin socket. A BlueField-2 25G does not need it |
| J7 | Reset button: power cycles everything |
| J8 | Panel lights: 1 power, 2 host present, 3 fault, 4 ground. Resistors are on the board |
| J9 | Temperature sensor lead: 2N3904, base and collector to pin 1, emitter to pin 2 |
| J10 | Card reset: pulses PERST# and leaves the power on. The card's BMC refuses its normal power cycle while PERST# is high |
| J11 | One-time fan setup: 3.3 V, SDA, SCL, ground |
| J12 | PCIe x16 socket, lanes 0 to 3 wired. It must not carry the card: support the bracket and the tail |
| J21 to J26 | Fans 1 to 6, 12 V, 4-pin |
| J4, F6, D4 | Not fitted: 12 V for a different Thunderbolt board |

[Schematic](schematic.pdf) · [parts](parts.csv) · [KiCad project](melondock.kicad_pro) · chassis and cooling: `chassis/`, in nepeat/nepeat#38

## Set points

Computed from the schematic values and datasheet limits by [calculations.py](calculations.py), which prints all of them with sources.

| Item | Value |
|---|---|
| Power budget | 20 A: 75 W slot, 150 W 8-pin, the rest for board and fans |
| Input range | off below 10.0 V, cut off above 14.4 V |
| Current limit | 24.2 to 30.8 A. The slot has its own 10 A fuse, J3 a 20 A fuse |
| 12 V ramp | about 50 ms; 1.2 A into an assumed 5 mF card |
| Start into a short | 5.8 A for 10 ms typical, 8.8 A for 20 ms worst, inside the transistor's 125 C curve |
| Off time after reset | 2.7 s, 1.8 to 4.2 s over tolerance |
| PERST# release | about 0.27 s after all rails are good. PCIe asks for 0.1 s |
| Fan fault | about 0.1 s after the last pulse on fans 3 to 6 |
| Local air limit | 85 C, set by J1, J9, the three lights and the resettable fuses F3 to F5 |

## Choices at assembly

| Choice | Fit | Effect |
|---|---|---|
| **Card clock: local (default)** | R22 and R23 | The card never loses its clock. The link needs both ends to accept separate clocks |
| Card clock: host | R24 and R25 instead. **Never all four** | Ordinary shared clock, so the link is more likely to train. The card loses its clock when the laptop goes; whether it survives that is untested |
| Card reset follows the host | jumper on JP1 | For ordinary cards. Leave open for a DPU |
| One row of fans | fans 1 to 3, and solder JP2, JP3 and JP4 | Without the bridges the empty connectors light the fault light |
| No 8-pin card | leave off J3 and F2 | Saves about $7 |

## Making it

| Item | Value |
|---|---|
| Board | 6 layers, 1.6 mm, ENIG, green or any colour, parts on top only |
| Stackup | JLC06161H-3313: 0.0994 mm prepreg (er 4.1) under the outer layers |
| Pairs | 0.15 mm wide, 0.16 mm apart on the outer layers, about 89 ohm by calculation. Ask for impedance control at 85 to 90 ohm |
| Smallest features | 0.15 mm track and space, 0.3 mm drill, 0.5 mm via |
| **Ask the maker about** | 0.13 mm between J1's 1 mm locating holes and the pads beside them |

- [Gerbers and drills](fabrication/melondock-rev-a-gerbers.zip), [parts](fabrication/parts-jlcpcb.csv) and [positions](fabrication/positions-jlcpcb.csv) in JLCPCB's column format. [export.py](export.py) rebuilds them.
- **Check every part's rotation in the order preview.** KiCad and JLCPCB define zero degrees differently for some packages, and I did not correct for that.
- Q1, Q2 and J9 are not at JLCPCB. Send them in or solder them by hand.

## Cost

US single-unit prices, 2026-12-25, without shipping and tax. Nothing has been bought.

| Item | USD | Source |
|---|---:|---|
| Board parts, 162 fitted | 61.57 | [parts.csv](parts.csv), mostly JLCPCB prices |
| Bare boards, five | 35 to 75 | not quoted. JLCPCB advertises five 6-layer boards from $35; buyers report 60 to 65 EUR with ENIG [1] |
| Thunderbolt enclosure, OWC Express 1M2 80G, empty | 199.99 | [2] |
| M.2 M-key to SFF-8612 OCuLink adapter | 21.99 | [3] |
| OCuLink cable, Cablexa CAB-8611i4-8611i4, 0.5 m | 20.00 | [4] |
| Six Noctua NF-A4x20 PWM | 95.70 | 15.95 each [5] |
| EPS extension, 8 in, StarTech EPS8EXT | 8.99 | [6] |
| **One dock, soldered by hand** | **about 445 to 485** | without the 12 V supply, the card and about 465 g of filament |
| Assembly by JLCPCB, first two boards | about 150 to 200 more | my estimate from their fee list [7], not a quote |

**Where the money goes.** The enclosure is over 40% and the fans a fifth. The board's parts are about an eighth. Savings that keep the function:

- One row of three fans saves about $48. The chassis model then gives 54 C idle and 75 C loaded instead of 48 and 65.
- A JHL7440 (Thunderbolt 3) enclosure costs about $100 less, and a ConnectX card has been shown working on macOS through one [8].
- Leaving off J3 and F2 saves about $7 if no card needs the 8-pin.
- Assembly is mostly a fixed fee, so it is poor value for one or two boards.

### Parts that are dear or hard to replace

| Part | JLCPCB stock | Why this one | If it runs out |
|---|---:|---|---|
| J12 Samtec PCIE-164-02-F-D-RA, $11.35 | 8 | Gen3, rated to 125 C, full drawing published | DigiKey 785 at $13.12. No checked second maker: TE 1761465-4 is rated to 85 C only and I could not open its drawing |
| U11 DSC1124CL1-100.0000T, $4.48 | 24 | HCSL output, 50 ppm, to 105 C | DSC1124CL1-100.0000 (same chip, tube) in stock at Newark at $1.65; the 10 ppm CL5 also fits |
| J1 Amphenol G14A421211112HR, $4.70 | 21 | same jack and pin map as the r640 riser | DigiKey has stock |
| U10 MAX31760AEE+, $6.44 | 52 | runs a fan curve with no firmware | DigiKey 3,522 at $4.89, so buy it there |
| J3 Molex 45586-0005, $6.48 | 295 | PCIe keying, so an EPS lead does not fit | DigiKey at $4.94 |
| U4, U8 TPS3808G01DBVR, $1.84 | 490 | adjustable threshold and delay | **none at DigiKey, nor of the three substitutes it suggests.** The thinnest supply on the board |
| Q1, Q2 PSMN1R0-30YLEX, $3.14 | not carried | made for hot-swap duty: Q2 must survive starting into a short | DigiKey 3,923. A substitute needs its safe-area curve checked against calculations.py |
| U2 LM5069MM-2, $3.83 | 10,188 | limits current and power together | the -1 fits the same pads but stays off after a fault |

## First power-up

1. **No power.** Check every rail to ground for shorts, J2's polarity, and the solder on J1 and J12. Ring out the OCuLink cable: its maker publishes no pin table. Each A contact should reach the B contact of the same number, except 1 and 21, which are not wired.
2. **Bench supply at 12 V, 0.5 A limit; no card, fans or laptop.** After about 3 s expect 12 V at TP1 and TP2, 3.3 V at TP3 and TP4, then TP7 (PERST#) high. Look for 100 MHz at R22 and R23.
3. **Reset.** Short J7 briefly. TP1 must fall below 0.1 V and return after 2 to 4 s. Hold it: everything must stay off.
4. **Fans.** Connect six, then unplug them one at a time. The red light must come on each time.
5. **Dummy load.** 6 A on the slot side, then 12 A on J3 if you need it. Watch J2, Q1, Q2 and RS1 with a thermal camera.
6. **Card alone.** Boot the DPU with no laptop. Record the uptime of the Arm side and the BMC.
7. **Enclosure connected.** Before linking, measure its clock on the host side of R24 and R25: frequency, and whether it is spread.
8. **Link.** On Linux, `lspci -vv` should show 8 GT/s and x4 for the card. Then ten replugs: both uptimes must keep counting, and the card must come back each time.

If step 8 fails with a spread clock, try R24 and R25 instead of R22 and R23. If that works, repeat the replugs and watch the uptimes before trusting it.

## Limiting the link to Gen3

The target is Gen3 x4. The enclosure and a BlueField-2 can both do Gen4, so they may try it across a cable and two extra connectors this board was not designed for.

- **Linux host:** `pcie_set_speed.sh <card address> 3` sets the target speed on the port above the card and retrains the link [9]. I expect it to be lost at each replug.
- **From the card:** NVIDIA's `mlxconfig` has PCIe speed settings. The names differ by card: `PCI_BUS00_SPEED` in NVIDIA's BlueField-3 example [10], `PCI_BUS0_RESTRICT` on a ConnectX-4 [11]. I found no list for a BlueField-2. Look with `mlxconfig -d <device> show_confs`, and leave the width settings alone.
- **macOS:** I found no way to do it.

## What is not proven

- **The link with separate clocks.** PCIe allows it without spread spectrum. If the enclosure spreads its clock, both ends need a feature called SRIS, and I found no public statement that they have it.
- **The link after a replug**, with PERST# never toggled, on macOS or Linux.
- **Any PCIe card in a JHL9480 NVMe enclosure.** I found no report of one working. Acasis says its TB501Pro does not work with M.2 to PCIe adapters [12]. The evidence with this chip comes from docks with their own slot, and it is mixed:
  - A ConnectX-3 and three graphics cards worked in a PELADN Link S-3 on Debian 13 [13].
  - Framework users report crashes and lost links with several Thunderbolt 5 docks on Linux [14].
  - One user traced a repeatable fault with such a dock to power saving on an AMD laptop's own port [15].
- **Gen3 signal quality.** The pairs are 101 to 114 mm long here, plus a cable, an adapter and three connectors. No channel simulation was done.
- **Heat.** Local air at J1 with the fans stopped is an estimate. J1 is rated to 85 C.
- **Card inrush and off time.** NVIDIA publishes neither.

## Checks

```sh
nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/review.py
nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/calculations.py
```

[review.py](review.py) runs ERC, DRC and schematic parity. It then compares the netlist and copper with tables of its own: both ends of all 16 data wires, slot and OCuLink pins, plug polarity, what the laptop side can reach, pair lengths, ground under the pairs, and the chassis space. All pass, and it caught seven faults planted to test it.

The OCuLink pins follow the endpoint column of SFF-9402 table 7-1 [16]. I compared the socket, J3, clock, inductor, transistor and shunt footprints with their makers' drawings. J2 uses KiCad's library footprint as it is. Connector bodies in the renders are simplified.

Most footprints and 3D models are copied from KiCad's libraries (https://www.kicad.org/libraries/license/, CC BY-SA 4.0 with their design exception).

## Sources

All checked 2026-12-25.

1. https://jlcpcb.com/6-layer-pcb , https://www.instagram.com/reel/DPOGc29j5xJ/ , https://www.reddit.com/r/PCB/comments/1ptrk6b/6_layer_pcb_manufacturers/
2. https://eshop.macsales.com/shop/owc-express-1m2-80g
3. https://innaya.tech/products/m2-nvme-to-oculink-adapter-sff-8612
4. https://www.minisascables.com/cab-8611i4-8611i4_oculink-sff-8611-4i-to-oculink-sff-8611-4i-cable-straight-to-straight (30 mm bend radius)
5. https://pcpartpicker.com/product/t9s8TW/noctua-nf-a4x20-pwm-55-cfm-40mm-fan-nf-a4x20-pwm
6. https://www.startech.com/en-us/products/eps8ext
7. https://jlcpcb.com/help/article/pcb-assembly-price
8. https://kittenlabs.de/blog/2024/05/17/25gbit/s-on-macos-ios/
9. https://www.alexforencich.com/wiki/en/pcie/set-speed
10. https://networking-docs.nvidia.com/mftswum/4.37.0/mlxconfig-changing-device-configuration-tool
11. https://gist.github.com/kernkraft235/1d82c148368fbbd17bdd620f9c3b821c
12. https://www.amazon.co.uk/ACASIS-Enclosure-Cooling-Thunderbolt-Compatible/dp/B0F4K7MFM7
13. https://interfacinglinux.com/2026/06/01/peladn-link-s-3-egpu-docking-adventures-on-linux/
14. https://community.frame.work/t/egpu-bootloop-issues-on-fedora-44/82128?page=4
15. https://github.com/CachyOS/linux-cachyos/issues/1057
16. https://williamyang98.github.io/oculink_m2_adapter/pdfs/sff_9402_specification.pdf

Part prices, stock and pages are in [parts.csv](parts.csv). Datasheets behind the set points are named in calculations.py.
