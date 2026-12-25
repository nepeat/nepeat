# melondock: Thunderbolt DPU dock

## Status

- **This branch holds revision B, which is on hold.** It has the Thunderbolt controller on the board. The project went on with an OCuLink inlet, revision C, in nepeat/nepeat#41.
- **Design only.** Nothing has been built, simulated, measured or bought.
- Board: 168 x 80 mm, 6 layers, 303 parts, routed. ERC, DRC, unconnected and schematic parity are all 0, and review.py passes. Start with [README.md](README.md), which lists what is still open.
- Case for this revision: branch melondock-rev-b-case.

## 2026-12-25

- Moved an ASMedia ASM2464PDX, its supplies, flash and a USB-C port onto the board. Reused the ball map, fan-out and USB-C circuit of nepeat's thunderwire design, extended from one PCIe lane to four.
- KiCad's checks did not notice that two of the eight screw holes had no drill hole. review.py now checks every hole.
- Put on hold the same day, when the dock changed to an OCuLink inlet.
