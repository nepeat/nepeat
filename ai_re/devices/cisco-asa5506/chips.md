# Chips on the board

Read from the owner's photos on 2027-01-01. A `?` in a marking is a character that could not be read.

How sure each row is:
- **Confirmed:** the marking is clear and a maker's document matches it to the part.
- **Probable:** the part fits, but the marking is partial or the match comes from a weaker source.
- **Unknown:** not identified.

Functions on this board are inferred from the part and its position unless the text says otherwise. No trace has been followed.

## Storage

**Four chips are SPI flash: U7B, U8B, U96 and U3_EMMC. All four are on the rear.**

| Ref | Side | Marking as read | Part | Size | SPI flash? | Sure |
|---|---|---|---|---|---|---|
| U7B, U8B | rear | `MX25L6433FMI-08Q`, `X181329`, `5B961800`; faint `C-10 17-12659-09` and `CS-E9??C 1821 S` | [Macronix MX25L6433F][mx64] | 64 Mbit (8 MiB) each | **yes** | Confirmed; faint lines partly read |
| U96 | rear | `MXIC MX 25L1606E M2I-12G`, `5D636000`, `L190172` | [Macronix MX25L1606E][mx16] | 16 Mbit (2 MiB) | **yes** | Confirmed |
| U3_EMMC | rear | `MXIC 25V4006E M1I-13G` | [Macronix MX25V4006E][mx4] | 4 Mbit (512 KiB) | **yes** | Confirmed |
| U6 | top | `SKhynix H26M52208FPRN e-NAND 850A` | [SK hynix H26M52208FPRN][emmc], eMMC 5.1 | 16 GB | no, eMMC | Confirmed |
| U1 | top | ST logo, `K742`, `?556R?` (last character looks like A) | probably [ST M95256][m95] | 256 Kbit (32 KiB) | no, SPI EEPROM | Probable |
| U43 | top | ST logo, `24C04WP`, `K906T` | ST M24C04-W | 4 Kbit (512 bytes) | no, I2C EEPROM | Confirmed by marking |
| none read | top | `STM8L151 R6T6`, `991LQ VG`, `MYS 99 904` | [ST STM8L151R6][stm] | 32 KB inside the chip | no, microcontroller | Confirmed |
| J5 | rear | `MSATA` | empty SSD socket | none fitted | no | Confirmed |
| U98 | rear | empty | 16-pin footprint, same style as U8B | none fitted | perhaps a third flash | Unknown |
| U9 | top | empty | 8-pin footprint | none fitted | unknown | Unknown |

U1 is probable because sellers list M95256 TSSOP8 parts as marked `556R8` and `556RP`. ST's data sheet gives no top marking, and a paint dot covers the start of the line.

## Rear

![Rear of the board, labelled](photos/01-rear-map.jpg)
![Rear chips, close up](photos/03-rear-chips.jpg)

| Ref | Marking as read | Part | Function | Sure |
|---|---|---|---|---|
| U36 | `95831C IRTZ`, `W901ACG` | [Renesas (Intersil) ISL95831CIRTZ][isl] | Core voltage controller, IMVP-7/VR12 | Confirmed |
| U6B, U2_EMMC | `PI3CH 480QE`, `ZS0GG` | [Diodes (Pericom) PI3CH480][pi] | Four-channel 2:1 switch | Confirmed |
| U41 | `1449702`, `QQ5TP`, `B1844` | [Cisco ACT2Lite, 15-14497-02][act2] | Identity and anti-counterfeit chip | Confirmed by number and package |
| U49 | `2041B`, TI logo `8BM`, `AJ1X` | [TI TPS2041B][t2041] | USB power switch, beside the USB port | Confirmed |
| U20, U89 | `AUA` | [TI TPS27081A][t27] | Load switch. U20 sits beside a label ending `V_CAV` | Confirmed |
| Q16 | `K6N` with `G3`, printed twice | [Diodes MMDT3904][mmdt] | Dual NPN transistor | Probable; the `G` is hard to read |
| U33 | `AF` | perhaps a 74AHC1G14 inverter | Also U3, U12, U42 and U56 on the top | Probable |
| CR10 | P in a circle, `1850`, `PDF` | ProTek-style logo | Perhaps surge protection for MGMT | Unknown part |
| CR26 | unread | | Large diode in the power input area | Unknown |
| Q15 | unread | | SOT-23 part | Unknown |

**U41 is the Cisco chip, not a guess any more.** Cisco's FIPS 140-2 document for ACT2Lite gives the part number 15-14497-02, 20 pins, and a photo marked `14497 02`. It holds the unit's identity certificate and private key, and is designed not to release the key.

## Top

![Top of the board, labelled](photos/02-top-map.jpg)
![Top chips, close up](photos/04-top-chips.jpg)

| Ref | Marking as read | Part | Function | Sure |
|---|---|---|---|---|
| U1_EMMC | `SMSC USB2642ML-SEU`, `H1903-HB15` | [Microchip (SMSC) USB2642][usb] | USB 2.0 to SD/eMMC bridge | Confirmed |
| U5B | `PI3CH 480QE`, `ZS0GG` | [Diodes PI3CH480][pi] | Four-channel 2:1 switch | Confirmed |
| U45 | National logo, `8C5T`, `LM75 AIM` | LM75A | Temperature sensor | Confirmed by marking |
| U10 | `88E1514-NNP2`, `1846 A0P` | [Marvell 88E1514][m88] | Gigabit PHY, beside MGMT | Confirmed |
| U48 | `MP232EI`, TI logo `8BK G4` | [TI MAX3232E][max] | RS-232 transceiver, probably the console | Confirmed |
| U22 | `ICS VRS4420DL` | [Renesas (IDT) 9VRS4420D][vrs] | Main clock generator for Atom C2000 boards | Confirmed |
| U47 | `5901B`, `935`, `901MFN` | [Renesas (IDT) 5P49V5901B][v5] | Programmable clock generator, configuration 935 | Confirmed |
| U26 | `PS54225`, `8BT G4`, `C8TH` | [TI TPS54225][t542] | 2 A converter, board label 1.8V | Confirmed |
| U51 | `TPS 65251` | [TI TPS65251][t652] | Triple step-down converter | Confirmed |
| U16 | `?PS 62110` | TI TPS62110 | Step-down converter | Probable, blurred |
| U79 | `431AI`, TI logo `8BM` | TI TL431A | Voltage reference | Confirmed by marking |
| U24 | `17-8994-04 -80`, `CS = 00001200`, `1901` | Cisco-programmed part | Near the console and USB ports; device type unknown | Unknown |
| U60 to U68 | unread | nine DRAM chips | Main memory; nine chips suggest ECC | Probable |

### Chips that hide their markings

| Place | What it probably is | Why |
|---|---|---|
| Largest heatsink | Atom C2508 | Sprung mounting and back plate, U22 is its clock chip, [published CPU](field-notice.md) |
| Heatsink with wire clips (BGA 2) | Cavium Octeon III CN7020 | See below |
| Heatsink beside it | DRAM for the Cavium | Two memory-style ball grids show on the rear |
| BGA 1, no heatsink | Perhaps the secure boot FPGA | Parts around it carry the suffix `_F1`; Cisco says an FPGA is part of secure boot |
| Heatsink beside the ports | Ethernet switch or PHY | Position only |

**Evidence for a Cavium processor:**
- The 2x7 header P1 is marked `CAV EJTAG`. EJTAG is the MIPS debug port, and Octeon III is a MIPS64 processor.
- A supply label beside U20 ends in `V_CAV`.
- A community fact sheet names the Octeon III CN7020 for this model.

The board confirms the maker. The exact part is from the fact sheet and has not been read.

## What the flash chips and switches are for

These are theories.

### U7B and U8B: the two ROMMON images

- ROMMON reports which image it runs: [Boot ROM0](https://ccnpsecuritywannabe.blogspot.com/2021/02/cisco-asa-5506-x-rommon-upgrade.html) before an upgrade, [Boot ROM1][rommon] after it.
- `show version` on other units reports 16384 KB of BIOS flash. Two 8 MiB chips add up to exactly that.
- Both chips carry the same faint Cisco number, 17-12659-09, so both probably left the factory with the same contents. `CS` is probably a checksum, because U24 prints `CS = 00001200`.
- U5B and U6B sit on either side of the pair and share its `B` suffix. A four-channel switch fits the four SPI signals: select, clock, data in, data out.
- **Theory:** the switches choose which flash the CPU sees, or hand the flash to the secure boot FPGA first.
- **Test:** trace U5B and U6B to the flash pins with the power off. Dump both chips and compare them. On a running unit, watch both chip select pins during boot.

### U96: FPGA bitstream or Cavium boot code

- It sits closest to the Cavium, the EJTAG header and U41.
- Published research on other Cisco products describes an FPGA that loads its bitstream from [its own SPI flash][trust].
- **Test:** dump it. MIPS code or U-Boot text means Cavium. A Xilinx, Altera or Lattice header means FPGA. Then trace its clock pin to BGA 1 or BGA 2.

### U3_EMMC, U2_EMMC and U1_EMMC: the internal flash drive

- Cisco calls disk0 an embedded USB device. Here U1_EMMC turns USB into eMMC access to U6, so the pair would look like a USB drive.
- A white box marked `MODULE OUTLINE` surrounds this group. **Theory:** earlier units had a plug-in USB module there, and this group replaced it.
- The USB2642 can run its firmware from an external SPI flash of at least 1 Mbit. U3_EMMC fits that role.
- U2_EMMC may let something else reach U3_EMMC, for example to program it.
- U6 holds 16 GB, but other units report 8192 MB. Compare with `show version` here.
- **Test:** look for the text `2DFU` at address 0xFFFA of a U3_EMMC dump. Microchip documents it as the sign of valid external firmware.

### U1: network settings for the Atom

- Intel says the C2000's built-in Ethernet needs an [external SPI EEPROM][c2k] with its settings, including MAC addresses.
- U1 is an SPI EEPROM, if the marking is read correctly, and it sits against the CPU heatsink.
- **Test:** read it and look for the unit's MAC addresses. Remove them before publishing.

### The STM8L151

It sits among parts with the suffix `_PSEQ`. **Theory:** it controls the power-up sequence. **Test:** watch its pins while the supplies come up.

## Date codes

| Part | Code | Read as |
|---|---|---|
| C77, C630 (capacitors) | `915` | 2019 week 15, if year then week |
| L43 (inductor) | `1912` | 2019 week 12 |
| MGMT and console connector | `1911` | 2019 week 11 |
| CPU back plate | `19 10` | 2019 week 10 |
| Q16 | `G3` | March 2019, by the Diodes date table |
| U43 | `K906T` | 2019 week 6 |
| STM8L151 | `904` | 2019 week 4 |
| U1_EMMC | `H1903` | 2019 week 3 |
| U47 | `901` | 2019 week 1, by the Renesas marking table |
| U24, U36, U96 | `1901`, `W901`, `L1901` | 2019 week 1 |
| U6, CR10 | `850`, `1850` | 2018 week 50 |
| U10, U41 | `1846`, `B1844` | 2018 weeks 46 and 44 |
| U7B, U8B | `X1813`, then `1821` | made 2018 week 13, perhaps programmed in week 21 |
| U1 | `K742` | 2017 week 42 |

**The board was assembled in about April 2019 or later.** Only the Q16 and U47 readings rest on a maker's table; the rest assume the usual year and week order. This says nothing certain about the CPU stepping.

[mx64]: https://www.macronix.com/Lists/Datasheet/Attachments/9127/MX25L6433F%2C%203V%2C%2064Mb%2C%20v1.9.pdf
[mx16]: https://www.macronix.com/Lists/Datasheet/Attachments/8689/MX25L1606E,%203V,%2016Mb,%20v1.9.pdf
[mx4]: https://www.macronix.com/Lists/Datasheet/Attachments/8646/MX25V4006E,%202.5V,%204Mb,%20v1.9.pdf
[emmc]: https://media.digikey.com/pdf/Data%20Sheets/Netlist%20Inc%20PDF/H26M%20Series.pdf
[m95]: https://www.st.com/resource/en/datasheet/m95256-w.pdf
[stm]: https://www.st.com/resource/en/datasheet/stm8l151r6.pdf
[isl]: https://www.renesas.com/en/products/isl95831c/part-details/isl95831cirtz
[pi]: https://www.diodes.com/assets/Datasheets/PI3CH480.pdf
[act2]: https://csrc.nist.gov/CSRC/media/projects/cryptographic-module-validation-program/documents/security-policies/140sp3637.pdf
[t2041]: https://www.ti.com/lit/ds/symlink/tps2041b.pdf
[t27]: https://www.ti.com/lit/gpn/TPS27081A
[mmdt]: https://www.diodes.com/assets/Datasheets/ds30088.pdf
[usb]: https://ww1.microchip.com/downloads/en/DeviceDoc/USB2642-Data-Sheet-DS00001578F.pdf
[m88]: https://www.marvell.com/content/dam/marvell/en/public-collateral/phys-transceivers/marvell-phys-transceivers-alaska-88e151x-datasheet.pdf
[max]: https://www.ti.com/lit/ds/symlink/max3232e.pdf
[vrs]: https://clocks.sitime.com/products/clocks-and-buffers/buffers-and-application-specific/pcie-and-processor-clock-generators/9vrs4420d
[v5]: https://clocks.sitime.com/datasheet/5P49V5901
[t542]: https://www.ti.com/lit/ds/symlink/tps54225.pdf
[t652]: https://www.ti.com/lit/ds/symlink/tps65251.pdf
[rommon]: https://www.cisco.com/web/software/286287669/154313/Cisco-ASA-5500-release-notes-1-1-18.pdf
[trust]: https://usenix.org/system/files/woot19-paper_kataria_0.pdf
[c2k]: https://cdrdv2-public.intel.com/330061/atom-c2000-microserver-datasheet.pdf
