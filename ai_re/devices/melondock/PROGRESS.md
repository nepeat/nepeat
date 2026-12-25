# melondock: Thunderbolt DPU dock

## Status

- A dock that gives a PCIe card such as a BlueField-2 its own 12 V, 3.3 V, reset and 100 MHz clock, so the card keeps running when the Thunderbolt host is unplugged. 1U high, for a rack shelf.
- **Design only.** Nothing has been built, simulated, measured or bought.
- **Next revision: the Thunderbolt controller moves onto the board.** The bought enclosure, its adapter, the OCuLink cable and J1 go away. The controller is not chosen yet. Do not order revision A.
- Board, revision A: 168 x 80 mm, 6 layers, 190 parts of which 160 are bought and fitted, routed. ERC, DRC, unconnected and schematic parity are all 0. Start with [README.md](README.md).
- For cards without an 8-pin power socket. J3 and F2 are not fitted, and first tests stay at or below 7 A.
- Chassis and cooling: `chassis/`, nepeat/nepeat#38.
- Host side: a bought Thunderbolt 5 NVMe enclosure, the OWC Express 1M2 80G, with an M.2 to OCuLink adapter and an OCuLink cable. No PCIe card has been shown working in such an enclosure.
- Open, and only hardware can answer: whether the link trains with separate clocks, whether it returns after a replug, and temperatures with the fans stopped.
- Also for the next revision: an interlock so that the 8-pin output can never outlive the slot's 12 V.

## 2026-12-25

- **Revision A finished as a flat board.** It replaces an upright 168 x 115 mm version that was routed but never published, because the dock has to fit in 1U.
- Card lies in a right-angle Samtec socket. Holes and pin order checked against the maker's drawing.
- Six fans, each with its own speed signal. Two 74HC123 timers watch fans 3 to 6, which cost about $1.50 instead of about $9 for two more fan controllers.
- Changed from the first architecture: LMR33630 for slot 3.3 V instead of TPS56637; the hot-swap controller retries after a fault instead of latching off; the spare 12 V branch has a resettable fuse and a Schottky diode instead of TPS25940.
- Parts replaced because they were out of stock or did not exist: current shunt, reset buffer, clock chip and discharge resistor.
- The thinnest supply is the TPS3808G01 supervisor: 423 at JLCPCB and falling, none at DigiKey. Two other order codes fit.
- **Three reviews of the finished board.** No track or part moved. What changed:
  - J3 and F2 are not fitted: if the slot's fuse opened, the 8-pin output would stay live.
  - The placement file gave pin 1 or the board edge for 16 connectors instead of their centre. J1's shell front is at x 157.51, not at the board edge, 156.
  - The fan controller needs one register bit before a stopped fan 3 to 6 forces the others to full speed. The set-up values are in the README.
  - First-test limit for the 12 V path, link settings for separate clocks, and a cost table with real order quantities: about $495 to $510 for one dock before the 12 V supply, card and chassis materials.
