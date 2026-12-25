# melondock: DPU dock with an OCuLink inlet

## Status

- A dock that gives a PCIe card such as a BlueField-2 its own 12 V, 3.3 V, reset and 100 MHz clock, so the card keeps running when the laptop is unplugged. 1U high, for a rack shelf.
- **Design only.** Nothing has been built, simulated, measured or bought.
- Board, revision C: 168 x 80 mm, 6 layers, one OCuLink port on the front edge, 198 parts of which 171 are bought and fitted, routed. ERC, DRC, unconnected and schematic parity are all 0, and review.py passes. Two reviews found it fit for a first prototype after fixes; the fixes are in. Start with [README.md](README.md).
- The dock has no Thunderbolt part. A separate Thunderbolt to OCuLink adapter plugs in. The best-shown one is a 40 Gb/s SSD enclosure with an ASM2464PD and an M.2 to OCuLink adapter inside; nobody has tried it with this dock.
- For cards without an 8-pin power socket. First tests stay at or below 7 A.
- **Before ordering:** measure a real card. The two tabs on its lower edge are known only from NVIDIA's pictures.
- Chassis and cooling: `chassis/`, nepeat/nepeat#38.
- Open, and only hardware can answer: whether the link trains with separate clocks, whether it returns after a replug, and temperatures with the fans stopped.
- For a later revision: an 8-pin output needs an interlock so that it can never outlive the slot's 12 V.

## 2026-12-25

- **Revision C reviewed and fixed.**
  - C14 stood where a tab on the card's lower edge goes. C14 and C15 are now 5.3 mm further from the card.
  - A 15 A fuse, F7, sits directly behind the 12 V plug. Before, nothing limited a short in the parts ahead of the switch.
  - A reset now discharges both 3.3 V rails too. Without a card they needed over a minute to fall, against 2.7 s of off time.
  - 1 k between the cable's reset wire and U9. The green and blue lights got 100 ohm, because on 3.3 V they would have been too dim.

- **Revision C: OCuLink inlet on the front.** The jack from revision A moved to the front edge, on the board layout of revision B. The lanes are 73 to 90 mm long, against 101 to 114 mm in revision A.
- The front port got protection against static on the eight pairs and the reset wire. The wires run straight through those parts, so the board also works without them.
- Eight screw holes instead of six, and all fan connectors at the tail.
- Removed: the 8-pin output J3 with its fuse, and the 12 V output J4.
- **Revision B**, with a Thunderbolt controller (ASM2464PDX) on the board, was routed and then put on hold. It is on branch `melondock-rev-b-asm2464`. No source was found for the chip or its firmware.
- KiCad's checks did not notice two screw holes without a drill hole in revision B. review.py now checks every hole.
- **Revision A finished as a flat board** and got three reviews. It replaces an upright 168 x 115 mm version, because the dock has to fit in 1U. It stays in this branch's history at fd1a825.
- Card lies in a right-angle Samtec socket. Holes and pin order checked against the maker's drawing.
- Six fans, each with its own speed signal. Two 74HC123 timers watch fans 3 to 6, which cost about $1.50 instead of about $9 for two more fan controllers.
- The fan controller needs one register bit before a stopped fan 3 to 6 forces the others to full speed. The set-up values are in the README.
- The thinnest supply of a part with no easy source is the TPS3808G01 supervisor: 433 at JLCPCB, none at DigiKey. Two other order codes fit.
- About $256 for one dock before the OCuLink cable, the adapter, the 12 V supply, the card and chassis materials.
