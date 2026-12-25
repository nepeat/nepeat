# melondock: OCuLink dock board that keeps a DPU running

A 168 x 80 mm board that gives a PCIe card such as a BlueField-2 its own 12 V, 3.3 V, reset and 100 MHz clock. The computer comes in through one OCuLink port on the front. Unplug the laptop and only the PCIe link goes away; the card should not notice. The card lies flat in a right-angle x16 socket, so the whole dock fits a 1U shelf. For cards up to 75 W **without** an 8-pin power socket.

The dock contains no Thunderbolt part. A laptop needs a separate Thunderbolt to OCuLink adapter, which can be swapped for a better one later: see [What can feed the port](#what-can-feed-the-port).

**Design only.** Nothing has been built, simulated, measured or bought. The board is routed and its checks pass, which does not show that it works. The biggest open question is whether the PCIe link trains with separate clocks at each end, and comes back after a replug.

![The board from the front, with the OCuLink port facing you](renders/board-iso.jpg)

## How it works

```mermaid
flowchart LR
  L[Laptop] -->|USB-C| T[Thunderbolt to OCuLink adapter]
  T -->|OCuLink cable, stays plugged in| J1
  J1 -->|x4 data pairs only| S[x16 socket, x4 wired]
  E[J2: 12 V, EPS plug] --> Z[F7: 15 A fuse]
  Z --> H[Reverse block, hot-swap switch]
  H --> S
  H --> R[3.3 V rails, 100 MHz clock, PERST#]
  R --> S
  H --> F[Six fans, fault light]
  B[J7: reset button] --> H
```

- **12 V present means card on.** No laptop, microcontroller or firmware is involved.
- **Only data crosses from the cable.** The computer's reset signal drives a "host present" light and nothing else. Its clock ends at two unfitted links.
- **Reset** cuts 12 V to the slot, the fans and both 3.3 V rails for about 2.7 s, discharges all of them, then starts again. It cannot restart an adapter that runs from the laptop. Replugging the adapter does that.
- **A 15 A fuse, F7, comes first.** Everything on the board except the plug is behind it, so a shorted part cannot draw all that the supply can give.
- **Fans** run at full speed until someone programs the controller. The red light comes on if any one of six stops, with no laptop attached.
- **There is no power output for 8-pin cards.** Revision A had a place for one. It needs an interlock that switches the 8-pin and the slot off together, which NVIDIA requires [17].
- **The plug's shape is the real protection against a wrong supply.** U1 and Q1 block reversed 12 V on the positive lead only. If a PCIe plug were forced into J2, the board's ground would sit at the supply's +12 V, and current could return through the shields of the OCuLink or network cable.

| Connector | Use |
|---|---|
| J1 | OCuLink in, on the front edge. SFF-8612, four lanes, PCIe Gen3 as the target |
| J2 | 12 V in. **EPS / CPU plug only**, not a PCIe 8-pin plug: the two have opposite polarity |
| J7 | Reset button: power cycles everything |
| J8 | Panel lights: 1 power, 2 host present, 3 fault, 4 ground. Resistors are on the board |
| J9 | Temperature sensor lead: 2N3904, base and collector to pin 1, emitter to pin 2 |
| J10 | Card reset: pulses PERST# and leaves the power on. The card's BMC refuses its normal power cycle while PERST# is high |
| J11 | One-time fan setup: 3.3 V, SDA, SCL, ground |
| J12 | PCIe x16 socket, lanes 0 to 3 wired. It must not carry the card: support the bracket and the tail |
| J21 to J26 | Fans 1 to 6, 12 V, 4-pin |

[Schematic](schematic.pdf) · [parts](parts.csv) · [KiCad project](melondock.kicad_pro) · more renders: [top](renders/board-top.jpg), [power end](renders/board-tail.jpg) · chassis and cooling: `chassis/`, in nepeat/nepeat#38

## Connecting and disconnecting

**Switch the 12 V off at the supply before you seat or pull the card.** The slot is live whenever 12 V is present, laptop or not, and C14 and C15 hold charge on it. Wait until the green light is out, then a few seconds more. Holding the reset button is not a substitute: 12 V stays on up to the switch.

**Leave the OCuLink cable in. Connect and disconnect at the laptop end**, on the adapter's USB-C or Thunderbolt plug.

- Makers of OCuLink docks and computers say that OCuLink must not be plugged or unplugged with the power on [8].
- J1 is rated for only 50 matings at least [25].
- With a computer that has its own OCuLink port, shut the computer down before touching the cable. The card stays on.

**J1 has protection against static**, because the port is now on the front where hands reach. D20 to D23 (TI TPD4E02B04) guard the eight pairs and D24 (TPD1E10B06) the reset wire. TI lists PCI Express 3.0 among the uses of the first part, at 0.25 pF per wire [26]. The wires run straight through the pads, so the board also works without these five parts. R65, 1 k, keeps a discharge that gets past D24 from hurting U9.

**The cable's clock pair has no such protection.** That matters only with R24 and R25 fitted, because then it reaches the card.

## What can feed the port

Nobody has tried any of this with melondock. "Shown" means that someone published it working with another dock.

| Source | Evidence | Limits |
|---|---|---|
| **40 Gb/s USB4 SSD enclosure with an ASM2464PD chip, and an M.2 to OCuLink adapter inside** | **Shown by two people**, with graphics cards in OCuLink docks, on Windows [12] [13]. A ConnectX-3 network card also ran from such an enclosure, through an M.2 to PCIe adapter [14] | 40 Gb/s. No report with a BlueField or on a Mac |
| Thunderbolt 5 SSD enclosure (JHL9480), such as the OWC Express 1M2 80G, with the same adapter | The chip runs cards in docks with their own slot [15], with crashes reported on Linux [16]. I found no confirmed report of a card in an SSD enclosure with it | Dearest option |
| SSI SI-4212TB5, a Thunderbolt 5 to OCuLink dongle | Maker's page only [27] | No price or shop found. macOS and Windows listed, not Linux |
| A computer with its own OCuLink port, such as the Minisforum UM890 Pro | Maker states PCIe 4.0 x4 [28] | Not hot-pluggable [28]: shut it down before unplugging |

- **Do not buy GZOSMETA's cheap Thunderbolt to OCuLink adapters** (EG01T3 and similar, about $45 [29]). The seller says they work only with GZOSMETA docks [29].
- Macs run ConnectX-4 to ConnectX-6 cards through a Thunderbolt 3 SSD enclosure with an M.2 to PCIe adapter [30]. That is the closest report to a BlueField on a Mac, without OCuLink.
- In every one of these reports the card may have used the enclosure's clock. Here it uses its own.

## Set points

Computed from the schematic values and datasheet limits by [calculations.py](calculations.py), which prints all of them with sources.

| Item | Value |
|---|---|
| 12 V load as fitted | 6.8 A: a 75 W card, both 3.3 V converters and six fans. **Keep first tests at or below 7 A** |
| Switch designed for | 20 A, which a later revision with an 8-pin output would need |
| Input range | off below 10.0 V, cut off above 14.4 V |
| Current limit | 24.2 to 30.8 A, against shorts. The slot has its own 10 A fuse, F1 |
| Input fuse | F7, 15 A. It can carry 10.8 A all day at 80 C. A part shorted behind it opens it in about 10 ms at 100 A |
| 12 V ramp | about 50 ms; 1.2 A into an assumed 5 mF card |
| Start into a short | 5.8 A for 10 ms typical, 8.8 A for 20 ms worst, inside the transistor's 125 C curve |
| Off time after reset | 2.7 s, 1.8 to 4.2 s over tolerance. The two 3.3 V rails are down within about 6 ms without a card |
| Power-up with a hungry card | while 12 V rises, the switch allows at least 2.8 A at the start and 9 A from 6 V. A 75 W card may draw its full current from about 5.5 V |
| PERST# release | about 0.27 s after all rails are good. PCIe asks for 0.1 s |
| Fan fault | about 0.1 s after the last pulse on fans 3 to 6 |
| Local air limit | 85 C, set by J1, J9, the three lights and the resettable fuses F3 to F5 |

### What the 12 V path is good for

- **7 A in total is the limit for first tests.** Molex rates one J2 contact at 7 A with 18 AWG wire and brass terminals, 6 A with bronze [18], and says these parts are not designed for current sharing [19]. At 6.8 A even one contact carrying everything is close to its rating. With a BlueField-2 at 42 W the total is 4.0 A.
- **The 24 to 31 A limit does not catch an overload.** F1 opens within 5 s at 20 A but may hold for hours a little above 10 A [20]. F7 may take 20 s at 30 A. Both are there for shorts.
- **Before going above 7 A**, measure as in step 5 below. The extension's wire gauge is not published: read it off the wire, and use 18 AWG or thicker.

## Choices at assembly

| Choice | Fit | Effect |
|---|---|---|
| **Card clock: local (default)** | R22 and R23 | The card never loses its clock. The link needs both ends to accept separate clocks |
| Card clock: from the cable | R24 and R25 instead. **Never all four** | Ordinary shared clock, so the link is more likely to train. The card loses its clock when the laptop goes; whether it survives that is untested. The clock runs under two lanes on an inner layer for 6 mm |
| Card reset follows the host | jumper on JP1 | For ordinary cards. Leave open for a DPU |
| One row of fans | fans 1 to 3, and solder JP2, JP3 and JP4 | Without the bridges the empty connectors light the fault light |

## Fan controller set-up through J11

Without this the fans should run at full speed, but the factory settings drive them with a 33 Hz signal and change speed by only 3% a second. The datasheet does not say clearly whether the first start is at full speed or climbs there over about 32 s [21]. The red light may stay on until all six turn.

Address 0x50, 3.3 V levels. Write these once with any I2C adapter:

| Register | Value | Effect |
|---|---|---|
| 00h | 19h | 25 kHz, which 4-wire fans need. Speed follows the sensor on J9 |
| 01h | 18h | **Any stopped fan forces the others to full speed.** From the factory only fans 1 and 2 do this |
| 02h | 33h | speed changes at once, so no slow climb after a start |
| 03h | FFh | full speed when fan 1 or 2 stops. Factory value |
| 20h to 4Fh | FFh | the fan curve, one byte per 2 C from 18 C up. FFh is full speed. Write lower values only after measuring a loaded card |
| 5Bh | 1Fh | last: saves everything. Keep the power on, then read 5Ah: bit 7 must be 0 |

## Making it

| Item | Value |
|---|---|
| Board | 6 layers, 1.6 mm, ENIG, green or any colour. Parts on top, and four small ones underneath behind J1 |
| Stackup | JLC06161H-3313: 0.0994 mm prepreg (er 4.1) under the outer layers |
| Pairs | 0.15 mm wide, 0.13 mm apart on the outer layers, about 85 ohm by calculation. Ask for impedance control at 85 ohm |
| Lanes, J1 to slot | card to computer 76.0, 80.5, 86.0 and 89.8 mm with no holes; computer to card 72.8, 76.5, 81.8 and 85.5 mm with one hole per wire. The two wires of a pair are equally long |
| Smallest features | 0.15 mm track, 0.13 mm space inside the pairs and 0.15 mm elsewhere, 0.3 mm drill, 0.5 mm via. No filled holes |
| **Ask the maker about** | 0.13 mm between J1's 1 mm locating holes and the pads beside them |

- [Gerbers and drills](fabrication/melondock-rev-c-gerbers.zip), [parts](fabrication/parts-jlcpcb.csv) and [positions](fabrication/positions-jlcpcb.csv) in JLCPCB's column format. [export.py](export.py) rebuilds them.
- **Check every part's rotation in the order preview.** KiCad and JLCPCB define zero degrees differently for some packages, and I did not correct for that.
- Positions are part centres, as JLCPCB asks. For connectors they are the middle of the solder pads, which is not the middle of the body on J1, J2 and J12, so check those three on the preview.
- Q1 and Q2 are not at JLCPCB. Send them in or solder them by hand: without them the board does nothing.
- **Wash the board after hand soldering**, above all around U4 and U8. They time the reset with about 0.2 uA, so flux left there can stretch or stall it.
- By hand, solder D20 to D24 and U11 first: their pads are under the body, so they need hot air or a hot plate. D22, D23, D24 and R33 are on the underside. D20 to D24 may be left out.

## Cost

US prices for one dock on 2026-12-25, with the smallest quantities the shops sell. Nothing has been bought.

| Item | USD | Source |
|---|---:|---|
| Board parts, 171 fitted | 79 | revision A's shopping cart at LCSC and DigiKey, $76, plus what is new since then in the smallest packs: five D20 to D23, ten D24, five F7 and a hundred 100 ohm resistors, $3.48. At JLCPCB's price per piece the parts are $56.48: [parts.csv](parts.csv) |
| Eight spare TPS3808G01 | 12 | see the table below |
| Bare boards, five, 168 x 80 mm, six layers, ENIG | 59.80 | JLCPCB's calculator [1], before shipping. It did not change the price for impedance control, so check the final quote |
| Six Noctua NF-A4x20 PWM | 95.70 | 15.95 each [5] |
| EPS extension, 8 in, StarTech EPS8EXT | 9.21 | [6] |
| **One dock without cable and adapter, soldered by hand** | **about 256** | |
| OCuLink cable, Cablexa CAB-8611i4-8611i4, 0.5 m | 20.00 | [4] |
| **With the cable** | **about 276** | |
| Assembly by JLCPCB, first two boards | about 150 to 185 more | estimate for revision A from their fee list [7], not a quote. Parts on both sides cost more |

The adapter is separate:

| Adapter | USD | Source |
|---|---:|---|
| M.2 M-key to SFF-8612 OCuLink adapter | 21.99 | [3] |
| in a USB4 enclosure with an ASM2464PD, Satechi USB4 NVMe SSD Pro | 119.99 | maker's regular price [31] |
| or in the OWC Express 1M2 80G, empty | 199.99 | [2] |

**Not included:** the 12 V supply, the card, a spool of PC FR filament, threaded inserts, screws, foam, tape, feet, the reset button, the panel lights, shipping and tax.

**Where the money goes.** The fans are over a third of the dock.

- One row of three fans saves about $48. The chassis model then gives 53 C idle and 74 C loaded instead of 48 and 65, so the 40 to 50 C target is missed at idle too. Six fans stay.
- Assembly is mostly a fixed fee, so it is poor value for one or two boards.

### Parts that are dear or hard to replace

| Part | JLCPCB stock | Why this one | If it runs out |
|---|---:|---|---|
| J12 Samtec PCIE-164-02-F-D-RA, $11.35 | 8 | Gen3, rated to 125 C, full drawing published | DigiKey 785 at $13.12. A run of ten boards has to buy there. No checked second maker: TE 1761465-4 is rated to 85 C only and I could not open its drawing |
| U11 DSC1124CL1-100.0000T, $4.48 | 24 | HCSL output, 50 ppm, to 105 C | DSC1124CL1-100.0000 (same chip, tube): Newark 25 at $1.88; the 10 ppm CL5 also fits |
| J1 Amphenol G14A421211112HR, $4.70 | 21 | same jack and pin map as the r640 riser | DigiKey 1,197 at $3.87 |
| U10 MAX31760AEE+, $6.44 | 52 | runs a fan curve with no firmware | DigiKey 783 at $4.89, so buy it there. No second maker |
| U4, U8 TPS3808G01DBVR, $1.84 | 433 | adjustable threshold and delay | **Buy ten with the first order.** Stock moved between 417 and 490 within a day, and DigiKey has none. Same pins, threshold and delay: TPS3808G01DBVT (C702161, 503 at $2.42) and the automotive TPS3808G01QDBVRQ1 (C130062, 3,000 at $4.14) [22] |
| Q1, Q2 PSMN1R0-30YLEX, $3.14 | not carried | made for hot-swap duty: Q2 must survive starting into a short | DigiKey 3,823. A substitute needs its safe-area curve checked against calculations.py |
| U2 LM5069MM-2, $3.83 | 12,020 | limits current and power together | the -1 fits the same pads but stays off after a fault |

## First power-up

1. **No power.** Check every rail to ground for shorts, J2's polarity, and the solder on J1 and J12. Ring out the OCuLink cable: its maker publishes no pin table. Each A contact should reach the B contact of the same number, except 1 and 21, which are not wired. Check each lane contact of J1 for shorts to its neighbours and to ground: D20 to D23 sit on them.
2. **Bench supply at 12 V, 0.5 A limit; no card, fans or laptop.** After about 3 s expect 12 V at TP1 and TP2, 3.3 V at TP3 and TP4, then TP7 (PERST#) high. Look for 100 MHz at R22 and R23. Time TP6 with an oscilloscope: it must stay low for 1.8 to 4.2 s after 12 V arrives.
3. **Reset.** Short J7 briefly and watch TP1 to TP4 together. All four must fall below 0.1 V well before they return after 2 to 4 s, and TP3 and TP4 must never stand more than 0.3 V above TP1. Hold it: everything must stay off. Repeat with a load on 3.3 V.
4. **Fans.** Connect six and wait 40 s for full speed. Then unplug them one at a time. The red light must come on each time. After the J11 set-up, the other five must also speed up.
5. **Dummy load, before any card.** Set the supply's limit to 8 A. Solder the load's wires across C15, behind F1, and set it so that J2 carries 3.5 A, then 7 A, for 30 minutes each. With a clamp meter, read the current in each of the four +12 V wires at J2. Take the temperature of J2, the panel socket, F1, Q1, Q2 and RS1, and the voltage from the supply to TP1. Stop if one wire carries more than half of the total, or if either connector gets more than 15 C above the air around it.
6. **Card alone.** Switch the 12 V off, seat the card, then switch it on. Watch TP1 as it rises: it must reach 12 V in one go. Boot the DPU with no laptop. Record the uptime of the Arm side and the BMC.
7. **Adapter connected.** Plug in the OCuLink cable with everything off. Then measure the adapter's clock on the cable side of R24 and R25: frequency, and whether it is spread.
8. **Link, on Linux first.** Boot with `pcie_aspm.policy=performance`, which turns the link's power saving (ASPM) off [23]. `pcie_aspm=off` is not the same: it leaves the firmware's setting alone [24]. Then run `sudo lspci -vv` and read the card and the port above it:
   - `LnkSta` should show 8 GT/s and x4, and `LnkCtl` should show `ASPM Disabled` at both ends.
   - Both ends may show `SlotClk+`, because each assumes the shared clock of a normal slot. Linux then sets `CommClk+` [23], which is wrong with R22 and R23 fitted. It can make each end allow too little time to lock on again after a power-saving pause, so leave ASPM off.
   - If the link drops or its error counters rise, clear that bit at both ends and retrain: `sudo setpci -s <card> CAP_EXP+10.w=0:40`, the same for `<port>`, then `sudo setpci -s <port> CAP_EXP+10.w=20:20`. A replug may undo it.
9. **Ten replugs, at the laptop end.** Both uptimes must keep counting, and the card must come back each time.

If step 8 or 9 fails with a spread clock, try R24 and R25 instead of R22 and R23. If that works, repeat the replugs and watch the uptimes before trusting it.

## Limiting the link to Gen3

The target is Gen3 x4. Most adapters and a BlueField-2 can both do Gen4, so they may try it across a cable and connectors this board was not designed for.

- **Linux host:** `pcie_set_speed.sh <card address> 3` sets the target speed on the port above the card and retrains the link [9]. I expect it to be lost at each replug.
- **From the card:** NVIDIA's `mlxconfig` has PCIe speed settings. The names differ by card: `PCI_BUS00_SPEED` in NVIDIA's BlueField-3 example [10], `PCI_BUS0_RESTRICT` on a ConnectX-4 [11]. I found no list for a BlueField-2. Look with `mlxconfig -d <device> show_confs`, and leave the width settings alone.
- **macOS:** I found no way to do it.

## What is not proven

- **The link with separate clocks.** PCIe allows it without spread spectrum. If the adapter spreads its clock, both ends need a feature called SRIS, and I found no public statement that they have it.
- **The link after a replug**, with PERST# never toggled, on macOS or Linux.
- **Every adapter in the table above, with this dock.** None has been tried.
- **Gen3 signal quality.** The pairs are 73 to 90 mm long here, against 101 to 114 mm in revision A, plus a cable, an adapter and three connectors. No channel simulation was done.
- **Current sharing in J2.** Every contact figure here is calculated.
- **Protection against static.** The parts are chosen from their data sheets; no discharge test was simulated or done.
- **Heat.** Local air at J1 with the fans stopped is an estimate. J1 is rated to 85 C.
- **Card inrush and off time.** NVIDIA publishes neither.
- **The fit of a real card.** NVIDIA's drawing shows two tabs on the card's lower edge that reach 3 mm over this board [33]. By that drawing they clear C14 by 3.0 mm and the screw heads below them by 2.6 mm. Nobody has measured a card.

## Checks

```sh
nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/review.py
nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/calculations.py
```

[review.py](review.py) runs ERC, DRC and schematic parity. It then compares the netlist and copper with tables of its own: both ends of all 16 lane wires and their protection, slot and OCuLink pins, plug polarity, what the cable can reach, pair lengths, ground under the pairs, all eight screw holes, the space the chassis leaves, and the room for the card's tabs. All pass, and it caught 18 faults planted to test it.

The OCuLink pins follow the endpoint column of SFF-9402 table 7-1 [32]. I compared the socket, clock, inductor, transistor and shunt footprints with their makers' drawings. J2 uses KiCad's library footprint as it is. Connector bodies and the static protection parts in the renders are simplified.

Most footprints and 3D models are copied from KiCad's libraries (https://www.kicad.org/libraries/license/, CC BY-SA 4.0 with their design exception).

## Sources

All checked 2026-12-25.

1. https://cart.jlcpcb.com/quote
2. https://eshop.macsales.com/shop/owc-express-1m2-80g
3. https://innaya.tech/products/m2-nvme-to-oculink-adapter-sff-8612
4. https://www.minisascables.com/cab-8611i4-8611i4_oculink-sff-8611-4i-to-oculink-sff-8611-4i-cable-straight-to-straight (30 mm bend radius)
5. https://pcpartpicker.com/product/t9s8TW/noctua-nf-a4x20-pwm-55-cfm-40mm-fan-nf-a4x20-pwm
6. https://www.startech.com/en-us/products/eps8ext
7. https://jlcpcb.com/help/article/pcb-assembly-price
8. https://manuals.plus/asin/B0DHGSG9PZ.pdf (Minisforum DEG1), https://ae-pic-a1.aliexpress-media.com/kf/Se4d241ae0b07403cbaba91c2caec7956J.pdf (AOOSTAR AG03)
9. https://www.alexforencich.com/wiki/en/pcie/set-speed
10. https://networking-docs.nvidia.com/mftswum/4.37.0/mlxconfig-changing-device-configuration-tool
11. https://gist.github.com/kernkraft235/1d82c148368fbbd17bdd620f9c3b821c
12. https://talkabout.jp/tech/oculink-to-usb4.html (Satechi enclosure, GeForce RTX 3050)
13. https://www.orelikebook.com/enclosure-oculink-egpu/ (Meetiger enclosure, GeForce RTX 2060 and 3060 Ti)
14. https://jasonrobinson.me/content/17560653
15. https://interfacinglinux.com/2026/06/01/peladn-link-s-3-egpu-docking-adventures-on-linux/
16. https://community.frame.work/t/egpu-bootloop-issues-on-fedora-44/82128?page=4
17. https://networking-docs.nvidia.com/bf3controllerhw/hardware-installation-and-pcie-bifurcation (power-down sequence)
18. https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/productspecificationpdf/555/5556/PS-5556-001-001.pdf (table 3)
19. https://media.distrelec.com/Web/Downloads/_d/wg/3930-1040_eng_dwg.pdf (note 10)
20. https://www.littelfuse.com/assetdocs/fuse-451-and-453-datasheet?assetguid=533cd5cc-956c-4243-867f-6ab5a62f6ba1
21. https://www.analog.com/media/en/technical-documentation/data-sheets/MAX31760.pdf
22. https://www.ti.com/lit/ds/symlink/tps3808.pdf , https://www.ti.com/lit/ds/symlink/tps3808-q1.pdf
23. https://github.com/torvalds/linux/blob/master/drivers/pci/pcie/aspm.c
24. https://forum.endeavouros.com/t/how-to-disable-aspm-for-a-certain-pcie-device/75068 (quotes the kernel's parameter list)
25. https://cdn.amphenol-cs.com/media/wysiwyg/files/documentation/datasheet/inputoutput/io_oculink.pdf
26. https://www.ti.com/lit/ds/symlink/tpd4e02b04.pdf , https://www.ti.com/lit/ds/symlink/tpd1e10b06.pdf
27. https://www.ssi.com.tw/product/thunderbolt%E2%84%A2-5/thunderbolt%E2%84%A2-5-to-oculink-dongle
28. https://manuals.plus/asin/B0D9P494JY.pdf
29. https://www.thanksbuyer.com/products/gzosmeta-eg01t3-oculink-hba-t3-thunderbolt-usb4-to-oculink-adapter-jhl6340-main-control-for-laptop-gpu-expansion-docks
30. https://kittenlabs.de/blog/2024/05/17/25gbit/s-on-macos-ios/
31. https://satechi.com/products/usb4-nvme-ssd-pro-enclosure
32. https://williamyang98.github.io/oculink_m2_adapter/pdfs/sff_9402_specification.pdf
33. https://docs.nvidia.com/nvidia-bluefield-2-ethernet-dpu-user-guide.pdf (pages 29 and 58, scaled from the pictures)

Part prices, stock and pages are in [parts.csv](parts.csv). Datasheets behind the set points are named in calculations.py.
