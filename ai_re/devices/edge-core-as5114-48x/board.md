# AS5114-48X board facts (host-only, from the SSD's DENT OS image)

Everything here came from the already-verified SSD dump, offline: `dumps/ssd-sda-32GB.img.zst` partitions
p1 (ONL-BOOT, ext2) and p3 (ONL-IMAGES, ext4). No device action. Extracted files kept here:
`accton-as4224.dtb` / `.dts` (decompiled with `dtc`). The DENT build (manifest.json inside the `.swi`)
lists this device alongside `delta-tn48m`, `delta-tn48m-poe`, `delta-tn4810m`, `delta-tx4810`,
`accton-as4224-52t`, `accton-as4224-52p`, and two NXP LS104x boards — all one DENT OS build,
DENTOS-master 2020-10-02.

## the board is literally an AS4224
- ONL's platform-config FIT (`arm64-accton-as5114-48x-r0/onl/arm64-accton-as5114-48x-r0.yml`) points the
  `dtb` slot at **`accton-as4224.dtb`** — there is no as5114-specific DTB. Its `compatible` is
  `"marvell,armada-7040-as4224"`, model `"Accton Marvell Armada 7040 board setup"`.
  - PCIe: 3 controllers defined (`pcie@600000/620000/640000`); only `@600000` is `status = "okay"`
    (`num-lanes = 1`, `phys = <0x22 0x00>` = comphy lane 0 = PEX0, matching U-Boot's `Comphy-0: PEX0 5 Gbps`
    and the one PCI device U-Boot/ONIE both see). The other two are disabled in this DTB.
  - GPIO: two `marvell,armada-8k-gpio` controllers on cp0 (gpio@100 32 lines, gpio@140 31 lines),
    each wired as an interrupt controller. Not yet mapped to board functions (reset lines, CPLD IRQ, etc).
  - `reserved-memory` matches what's live on the box today (`psci-area@4000000`, `tee@4400000`), so
    this dump is consistent with the running ONIE, not a stale alternate image.
- ONL's own driver confirms it: `onl/platform/arm64_accton_as5114_48x_r0/__init__.py` loads
  `arm64-accton-as4224-cpld.ko`, `-fan.ko`, `-psu.ko` — all AS4224 kernel modules, unmodified for this SKU.

## I2C map (confirmed: ONL's device table matches U-Boot's live probe exactly)
| alias | HW bus | ONL's devices | U-Boot `i2c probe` (2026-11-18) |
| --- | --- | --- | --- |
| i2c0 | AP `i2c@511000` | CPLD `as4224_cpld1` @ 0x40 | `0x40` only — matches |
| i2c1 | cp0 `i2c@701000` | 4x LM75 @ 0x48 0x49 0x4b 0x4c | `0x48 0x49 0x4b 0x4c 0x56 0x5e` — LM75s match; **0x56 = TLV EEPROM** (confirmed separately via `onie-syseeprom`); **0x5e unidentified**, likely PSU PMBus (the `psu` kmod has no address literal in the Python driver, so it's compiled into `arm64-accton-as4224-psu.ko`, not read from it) |
| i2c2 | cp0 `i2c@701100` | 6x PCA9548 mux @ 0x71-0x76 | `0x6a 0x71-0x76` — muxes match; **0x6a unidentified**, same reasoning as 0x5e |
So the only two addresses ONL doesn't name in Python are 0x56 (now identified) and 0x5e/0x6a (still not,
short of disassembling the `-psu.ko`/other kernel modules — not done).

SFP layout: one `optoe2` EEPROM per port behind the PCA9548 tree, ports 1-48 mapped 1:1 to mux channels
(`new_i2c_device('optoe2', 0x50, port+2)`), matching `OnlPlatformPortConfig_48x1_4x10` (48x10G + 4x1G, despite
the product name "48X" suggesting all-10G — worth confirming against the physical cage layout).

## SPI layout: confirmed free space for a second bootloader
`dumps/spi-mtd2-onie.bin` (the ONIE partition, 14,614,528 B / 0xdf0000, = `onie_sz.b` in the env) holds a FIT
whose own header gives **totalsize 0x981112 (9,965,842 B)**. That leaves **4,648,686 B (~4.43 MiB) of
non-zero slack** after the FIT's declared end, all the way to the partition boundary — room enough for a
small mainline U-Boot + DTB, same pattern as the TN48M's chainload but living in SPI instead of on the SSD.
The slack bytes aren't zeroed (leftover flash content from a larger previous image, harmless), and nothing
currently reads past the FIT's own totalsize, so appending there doesn't disturb the ONIE boot path.
mtd1 (env, 64 KiB) is fully used by U-Boot's env format; no spare room there.

## loader config (from the yml, matches U-Boot env already read)
`loadaddr: 0x20000000`, env at `/dev/mtd1` offset 0 size 0x10000, bootargs include
`arm-smmu.disable_bypass=n maxcpus=4 pci=pcie_bus_safe cpuidle.off=1` — an SMMU is present and used by
the installed OS (not yet seen in U-Boot or ONIE's own cmdline, which lacks the smmu flag).

## open
- 0x56/0x5e/0x6a full identification (low value; TLV EEPROM at 0x56 is enough to not block anything).
- GPIO line mapping (reset lines, CPLD IRQ) — needs the CPLD driver source or more DTB cross-referencing.
- Confirm actual port speeds (48x10G+4x1G per ONL vs the "48X" product name) against the physical unit.
- Aldrin2 exact part number still not read (DENT's `prestera_sw`/`prestera_pci` kernel modules are the
  vendor fork, not mainline's `prestera_pci.c`; haven't checked their modinfo/strings for the part string).
