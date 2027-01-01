# Cisco ASA 5506-X

Desktop firewall: Intel Atom C2000 CPU, Cavium crypto processor, 8 network ports and a management port.

![Top of the board, labelled](photos/02-top-map.jpg)

## Status

- **Owned, board out of its case. Photographed only:** nothing powered, probed or dumped.
- **Both sides are mapped.** See [chips.md](chips.md) for every marking, the storage list and the boot flash theory.
- **SPI flash: four chips, all on the rear.** U7B and U8B (8 MiB each, probably the two ROMMON images), U96 (2 MiB) and U3_EMMC (512 KiB). The main flash is a 16 GB eMMC, U6.
- **Built in spring 2019 or later**, from the date codes.
- **Clock failure (FN64228): probably a fixed unit, not proven.** The version ID on the chassis label settles it: V04 or later is fixed. See [field-notice.md](field-notice.md).
- **Unknown:** version ID, CPU stepping, whether it boots, ROMMON version, what BGA 1 and the chip under the port-side heatsink are.

| File | Contents |
|---|---|
| [chips.md](chips.md) | Chip tables, storage, flash and mux theories, date codes |
| [field-notice.md](field-notice.md) | Published specifications, the clock failure, how to check this unit |
| [photos/](photos/) | Labelled maps of both sides and chip close-ups |

## Identity

- Make and model: Cisco ASA 5506-X, as stated by the owner. The chassis label has not been photographed.
- Board: "Copyright 2017" on the top. The assembly number starts `73-16139`; the heatsink hides the rest.
- Rear copper number, top right edge: about `?? 11696 0?`. Possibly 28-11696-01, a guess from Cisco's usual numbering.
- CPU back plate: `LemTech 19 10`, `700-46022-02 REV A0`.

## Power

- Input: 4-pin white connector on the top. Voltage not measured.
- Logic level: not measured. Measure each flash's supply before clipping on. The Macronix parts are 3 V class.

## Interfaces

Nothing here has been connected.

- Serial: console port in the same block as MGMT, through the RS-232 transceiver U48. Settings not confirmed.
- JTAG: P1, an unpopulated 2x7 header marked `CAV EJTAG`.
- SPI: four flash chips and one probable EEPROM, in [chips.md](chips.md#storage).
- POST codes: LEDs and test points marked `PORT80` 0 to 7.
- Sockets: J5 mSATA (rear, empty) and U53 `WLAN` (top, empty).

## Next

Photograph:
1. The chassis label, for the PID and version ID. Keep the serial number out of the repository.
2. BGA 1 on the top, with light from the side. Its marking is lost in glare.
3. The DRAM chips U60 to U68, in the same way.
4. The rear number at the top right edge, straight on.
5. U24, U16 and U22 straight on. CR26 and Q15 on the rear, lit from the side.

Measure or read:
1. Whether it boots. If it does, save the console log, `show inventory`, `show version` and ROMMON's `showmon -v`.
2. With the power off, trace continuity from U7B, U8B and U96 to the muxes U5B and U6B.
3. Dump U7B and U8B twice each and compare them.

Removing the CPU heatsink would show the CPU's S-spec code. Leave that until last: PCI register access gives the same answer.

**Before publishing any dump:** remove MAC addresses, serial numbers and keys. U1 probably holds MAC addresses.

## Log

- 2027-01-01: folder started from the owner's photos of both sides. Chips read, storage listed, field notice checked. No hardware work.
