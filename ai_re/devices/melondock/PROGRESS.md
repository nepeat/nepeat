# melondock: Thunderbolt DPU dock

## Status

- A dock that gives a PCIe card such as a BlueField-2 its own 12 V, 3.3 V, reset and 100 MHz clock, so the card keeps running when the Thunderbolt host is unplugged. 1U high, for a rack shelf.
- **Design only.** Nothing has been built, simulated, measured or bought.
- Board, revision A: 168 x 80 mm, 6 layers, 190 parts, routed. ERC, DRC, unconnected and schematic parity are all 0. Start with [README.md](README.md).
- Chassis and cooling: `chassis/`, nepeat/nepeat#38.
- Host side: a bought Thunderbolt 5 NVMe enclosure with an M.2 to OCuLink adapter and an OCuLink cable. No PCIe card has been shown working in such an enclosure.
- Open, and only hardware can answer: whether the link trains with separate clocks, whether it returns after a replug, and temperatures with the fans stopped.
- Next: a decision to buy parts, then the first power-up list in the README.

## 2026-12-25

- **Revision A finished as a flat board.** It replaces an upright 168 x 115 mm version that was routed but never published, because the dock has to fit in 1U.
- Card lies in a right-angle Samtec socket. Holes and pin order checked against the maker's drawing.
- Six fans, each with its own speed signal. Two 74HC123 timers watch fans 3 to 6, which cost about $1.50 instead of about $9 for two more fan controllers.
- Changed from the first architecture: LMR33630 for slot 3.3 V instead of TPS56637; the hot-swap controller retries after a fault instead of latching off; the spare 12 V branch has a resettable fuse and a Schottky diode instead of TPS25940.
- Parts replaced because they were out of stock or did not exist: current shunt, reset buffer, clock chip and discharge resistor.
- Parts cost $61.57. The thinnest supply is the TPS3808G01 supervisor: 490 at JLCPCB, none at DigiKey.
