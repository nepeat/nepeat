# melondock revision B: Thunderbolt controller on the board

A 168 x 80 mm board that gives a PCIe card such as a BlueField-2 its own 12 V, 3.3 V, reset and 100 MHz clock, with an ASMedia ASM2464PDX (USB4 and Thunderbolt 4, 40 Gb/s) and its USB-C port on the same board. Unplug the laptop and only the PCIe link goes away; the card should not notice.

**On hold, kept as the possible all-in-one version.** On 2026-12-25 the project moved to an OCuLink inlet instead (revision C, nepeat/nepeat#41). This branch keeps the finished layout.

**Design only.** Nothing has been built, simulated, measured or bought. The board is routed. ERC, DRC, unconnected and schematic parity are 0, and [review.py](review.py) passes. That does not show that it works.

## What is different from revision A

- J1 is now a USB-C receptacle (Molex 105450-0101) on the front edge. The bought enclosure, its adapter and the OCuLink cable are gone. So are J3, F2, J4, F6 and D4.
- The controller runs from the dock's 12 V, so the reset button restarts it too. The laptop's 5 V is only sensed and does not charge or power anything.
- Card power, reset and clock are unchanged: they never depend on the controller.
- Eight screw holes instead of six, and all fan connectors at the tail.

| Part | Job |
|---|---|
| U20 | ASM2464PDX. The pads also take the ASM2464PD: the two differ in nine balls that this board leaves open |
| U21, U22, U23 | 3.3 V, then 1.9 V and 1.05 V together. Separate from the card's converters, so a fault here does not take the card's 3.3 V |
| U24 | 4 MB flash with the controller's firmware |
| J14 | Debug: 1 ground, 2 serial out, 3 serial in, 4 reset. 3.3 V levels |
| R22 and R23, or R24 and R25 | Card clock from this board (default), or from the controller. **Never all four** |
| R84, or R85 | PCIe hot-plug on (default), or off |
| R91, not fitted | Marks the card as present on the serial input, in case the PDX firmware looks there. It blocks that input |

Set points come from [calculations.py](calculations.py). At J2 a BlueField-2 at 42 W needs about 4.3 A and a 75 W card 7.1 A. First tests should stay at or below 7 A.

## High-speed wiring

| Item | Value |
|---|---|
| Stack-up | six layers, JLC06161H-3313, 0.0994 mm prepreg (er 4.1) under the outer layers |
| USB4 and PCIe pairs | 0.15 mm wide, 0.13 mm apart, about 85 ohm by calculation. Ground on the next layer all the way, except at each wire's own holes |
| USB4 | 14.3 to 15.9 mm, both wires of a pair within 0.01 mm. Two pairs have no holes, two have two holes per wire |
| PCIe, controller to card | 48.5, 55.5, 67.0 and 75.1 mm, one hole per wire, 220 nF capacitors |
| PCIe, card to controller | 55.0, 64.5, 70.9 and 86.8 mm, no holes |

The fan-out under the controller, the ball map and the capacitor values come from nepeat's thunderwire design (`aislop/thunderwire`), checked ball by ball against the public PDX pin list [1]. No channel simulation was done.

## Firmware

- The flash must hold an ASMedia image for the PDX, which is meant for general PCIe devices. **I found no public source for one.**
- The public image for the PD, in a project that built a PD board for an SSD [2], is made for storage. Whether it works with an ordinary PCIe card is not known.
- The open firmware for the PD has no USB4 mode in its released form [3]. An unmerged change adds it [4].
- No firmware image is in this repository.
- To program U24: remove power, short J14 pin 4 to pin 1 so that the controller stays in reset, apply 12 V, and use a clip on U24 with the programmer's own supply wire left off.

## Open before anyone builds it

1. **Firmware for the PDX**, as above.
2. **A trusted source for the chip.** JLCPCB, LCSC, DigiKey and Mouser had none on 2026-12-25. Offers on AliExpress and Alibaba run from about $12 to $73, and sellers mix up the PDX and the PD.
3. **1.9 V or 1.8 V.** This board makes 1.89 V, as thunderwire does. An older sheet for the PD, the PDX project [1] and the built PD board [2] use 1.8 V. R98 sets it: 215 k gives 1.89 V, 200 k gives 1.80 V.
4. **The controller's smallest pads are 0.18 mm.** JLCPCB lists 0.2 mm as its smallest [5]. Ask before ordering.
5. **Holes under 0.45 mm across cost extra.** Five bare boards were $99.08 in JLCPCB's calculator on 2026-12-25, against $59.80 with ordinary holes. Rings of 0.45 mm would avoid most of that, but the ten holes behind the USB-C receptacle sit 0.5 mm apart and would have to be staggered.
6. **Assembly.** A 273-ball chip with 0.46 mm spacing needs a reflow oven and X-ray inspection, so not by hand.
7. **Heat.** The controller needs a heatsink, planned as CTS BDN12-5CB/A01, and moving air. Its heat of 2.8 W is calculated from supply limits for the PD.
8. **The link with separate clocks**, and its return after a replug, are unproven, as in revision A.
9. **Leak from the laptop.** With 12 V off, a plugged-in laptop could push up to about 1 mA through R78 into the unpowered controller. This is an estimate.
10. D20 to D27: JLCPCB has 3 of the 8 needed. DigiKey lists them in stock.

Not made for this revision: fabrication files, renders and a cost table. [export.py](export.py) writes the fabrication files. The parts that have a listed price come to $63.54 per board at JLCPCB's prices, without the controller: [parts.csv](parts.csv).

## Checks

```sh
nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/review.py
nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/calculations.py
```

[Schematic](schematic.pdf) · [parts](parts.csv) · [KiCad project](melondock.kicad_pro)

The revision A notes on connectors, fan set-up and first power-up still apply to everything behind the slot: https://github.com/nepeat/nepeat/blob/fd1a825c563142be780aa329a51c19671c77477e/ai_re/devices/melondock/README.md

Most footprints and 3D models are copied from KiCad's libraries (https://www.kicad.org/libraries/license/, CC BY-SA 4.0 with their design exception). The models of the USB-C receptacle, the controller and the small protection diodes are plain boxes.

## Sources

Checked 2026-12-25.

1. https://github.com/openchips/JITx-ASM2464PDX_design
2. https://github.com/Leaves232/2230-USB4-SSD-Enclosure-Design
3. https://github.com/tinygrad/asm2464pd-firmware
4. https://github.com/adamreis/asm2464pd-firmware/pull/2
5. https://jlcpcb.com/capabilities/pcb-capabilities
