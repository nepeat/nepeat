# EQAM-420B FPGA handoff — 2026-12-05

## Status

- Firmware 1.1.13 rebuilds byte for byte from the grouped physical nets, cell features and frame residuals. Both vendor EPCS files and all three RBFs passed direct comparison and SHA-256. [Rebuild commands](NETLIST.md) · [Comparison transcript](evidence/net-source-roundtrip.txt)
- All 17 FPGA records are accounted for. PROM1 holds FPGA1 and two Nios II boot payloads. PROM2 holds two eight-record chains. Only the first pair of frame bodies changes between banks.
- Controlled Quartus 13.1 headers identify the intended FPGA targets as EP4CE75 (FPGA1 and PROM2 positions 3–4), EP4CE115 (1–2), and EP3C25 (5–8). Package, speed grade and physical markings remain open. [Part references](FRAME-FORMAT.md#part-references)
- The CRAM address map matches every bit in 42 SOF/RBF reference pairs. Across the five distinct bodies, the physical source names 425,328 LUT masks, 703,781 nondefault LUT inputs and 695,262 programmable routes, including 178 corroborated all-low global clock routes. The frame residual preserves other configuration. [Features](CRAM-FEATURES.md) · [Routing](ROUTING.md)
- The physical nets connect the LAB DATA sinks to routed wires and LUT or register drivers, with 2,303 fixed row clock links. Independent carry probes recovered 114 dedicated links and proved the decoded adders with Yosys on all three dies. Full vendor RTL equivalence remains open. [Net source](NETLIST.md) · [Carry proof](CARRY.md)
- Derived tables resolve clock terminals for 173,463 routed registers and connect 1,171 I/O and M9K terminals to physical nets across the five bodies. [Register controls](REGISTERS.md) · [I/O and hard blocks](ENDPOINTS.md)
- The host's SPTS/MPTS reconfiguration path reaches the FPGA1 mailbox. The downstream PROM2 bank mapping is open. See [bank selection](#bank-selection).
- Work on this checkpoint was offline. The device survey used an EQAM-420B-4-64 running 1.1.13 in MPTS mode. Earlier readouts were FPGA1 1.5, FPGA2A/B 1.3M, FPGA3A/B 1.2 and four DDQ modules at 1.4.

Generated sources and build outputs for this checkpoint are in RAM. The scripts, field maps and audit transcripts here reproduce them from the vendor files.

## Bank selection

The Nios II mode CGI calls `0x10008518` with the newly saved mode when it changes. At `0x10008538` a single `stwio` writes to `0x12000808`. Mode 0 (SPTS) sends `0x10180000`, and mode 1 (MPTS) sends `0x00180000`. This establishes the host-side selector at bit 28. An FPGA1 trace or an offline reference for either input build could resolve which physical bank the selector chooses. [Disassembly excerpt](evidence/mode-cgi.txt)

The ordinary `epcs -c` path clears EEPROM byte `0x41` and writes reset magic to both programmer windows. It supplies no PROM2 offset. Header byte `0x29` is `0xf3` in bank 0 and `0xfb` in bank 1 for records 2–8. Its relation to the selector remains open.

The two input bodies differ in 3 of 5 setup frames (30 payload bits) and 5,545 of 5,568 aligned fabric frames (2,595,009 payload bits). The FPGA2A/B version suffix, the changed pair and the two GigE paths support the assignment to positions 1–2. Earlier live tests put MPTS slot 1 on FPGA2A and slot 9 on FPGA2B. Both positions share one body within a bank, so the slot-9 bitrate discrepancy has to be investigated with the same FPGA2 image on both input paths. Positions 3–4 are candidates for FPGA3A/B. The function of positions 5–8 remains open.

## Resume

1. Extend the physical nets with register data attachments and additional control modes, carry occupancy, and the remaining I/O, RAM and DSP ports and modes. Use independent fitted references to confirm each attachment. Physical markings can confirm package-dependent pad mapping.
2. Follow FPGA1's command at the mailbox through to its PROM2 read address, or match a known SPTS or MPTS build against the captured input bodies. A passive PROM2 capture during a boot already planned for a known mode could also show the read address. Use the slot 1 and 9 observations and version readouts to check block assignments.
3. Establish byte identity for the feature and netlist layers using the [FPGA playbook](../../ai_re/fpga-cpld-playbook.md). Use the decoded netlist as the reference for equivalence of readable RTL.

## Device and prior evidence

The EQAM-420B-4-64 has four quad-QAM modules and 16 RF carriers. In SPTS mode each carrier can mux four programs for 64 TV services. In MPTS mode, 16 upstream multiplexes with four distinct programs each can supply the same lineup. The manufacturer specifies up to six MPTS programs and 38.8 Mbit/s per carrier. The survey saw all 16 carriers locked. An RF receiver test across all 64 services remains open. A receiver test should verify each program's PAT/PMT, audio/video and rate on its assigned carrier. [Manufacturer datasheet](https://cdn-docs.av-iq.com/dataSheet/EQAM-420B-4-64_Datasheet.pdf)

The survey found a 125 MHz little-endian Nios II host running uClinux 2.6.26-rc6, 128 MiB RAM, a 16 MiB host serial flash with a 2 MiB writable JFFS2 partition and an 8 KiB settings EEPROM. The vendor PROM1 file covers the occupied prefix and a short erased tail. PROM2 is a full 16 MiB vendor image. Both came from the folder EQAM-420B_Stk# 6522B in the [vendor firmware library](https://www.blondertongue.com/support/firmware-updates/).

The earlier totalblonder checkout was /tmp/blonder-pr.PyfQ/repo, commit 4a5c9ca. Its references are docs/notes/device.md §§1 and 11, docs/notes/firmware.md §§1–2, tools/extract_firmware.py and the saved crates/tb-eqam/tests/fixtures/ pages. The frame codec runs independently of that checkout.

