# AS5114-48X: mainline U-Boot chainload build

Built 2026-11-18, **proven on hardware 2026-11-19** (RAM only, console + TFTP; nothing written to SPI/env/SSD). Nix:
[nix/packages/uboot/armada8k](../../nix/packages/uboot/armada8k/default.nix) (generic Armada 7040/8040
builder `mkChainload` + this board), control DTS
[armada-7040-as5114.dts](../../nix/packages/uboot/armada8k/armada-7040-as5114.dts).

```sh
# from ai_re/
nix build path:./nix#uboot-as5114-chainload -o devices/edge-core-as5114-48x/nixos-build/uboot
```

Output: `u-boot.bin` (≈663 KiB, position-independent), `u-boot` (ELF), `u-boot.dtb`, `u-boot.map`,
`.config`, `SHA256SUMS`. 2026-11-18 build: u-boot.bin `ddb93c7f…0e37`, reproducible (`nix build --rebuild` matched).
Prompt `AS5114=> `, banner `U-Boot 2026.10 … as5114-chainload`.

## what it is
The TN48M's proven recipe (factory U-Boot `go` -> this U-Boot -> `bootflow scan` -> systemd-boot), made
generic: the chainload Kconfig (why each line exists is commented there) plus shared patches 0019
(read-only SPI NOR), 0032 (map all DRAM: needed here too, bank 0 3 GiB + bank 1 5 GiB as on the TN48M) and
0033 (build with NO_NET / no MMC env). Stricter than the TN48M build: `sf` is probe/read only, spi-mem
refuses every non-read opcode, no `sspi`, no `saveenv`, no `bubt`; the build fails if any of that comes back.
**It is never to be written to SPI** (fused secure boot, same KAK as the TN48M: a bad boot image is a brick).

The control DTS has only the console, the TLV EEPROM bus (cp0 i2c@701000, at24@56), SATA (cp0 0x540000)
and the boot flash (cp0 spi@700600). Pin-func arrays and the comphy lane plan are the factory U-Boot's own
control DTB, verbatim (mtd0 0x19ce9c, 0x3bf2 bytes, from `dumps/spi-mtd0-uboot.bin`); checked equal after
the build. They are byte-identical to the TN48M's.

Not touched: the TN48M's own working build in `nepeat/nix` (`nixos/module/tn48m/uboot/`). It can move onto
`mkChainload` later; that is a separate change.

## RAM test: done (2026-11-19)
Staged `u-boot.bin` at `/srv/tftpboot/as5114/u-boot-as5114.bin` on the lab TFTP host (same atftpd other
devices use). At the factory prompt: `@wa23` + Enter, `setenv autoload no; dhcp` (bound 10.60.2.163),
`setenv serverip 10.60.2.208; tftpboot 0x7000000 as5114/u-boot-as5114.bin` (679,232 B, matches the build
exactly), `crc32 0x7000000 0xa5d40` = `a8e6b49a`, matching `zlib.crc32` of the staged file byte for byte,
then `dcache off; icache off; go 0x7000000`.

Came up clean: banner `U-Boot 2026.10 … as5114-chainload`, model string
`Edgecore AS5114-48X (Accton AS4224)`, prompt `AS5114=> `. `bdinfo` confirms **both DRAM banks** (0x0+3 GiB,
0x100000000+5 GiB — patch 0032 working), and the reserved region `[0x0-0x3ffffff]` lines up exactly with
the PSCI+TEE area end (0x5400000) seen in the vendor DTB. `scsi info` sees the SSD (ADATA_IM2S3164-0,
correct capacity). Exactly the two gaps the build predicted showed up and nothing else: "Cannot persist EFI
variables without system partition" (no ESP yet) and "No USB controllers found" (no USB node in the DTS).
Comphy banner matches the factory U-Boot's own, lane for lane.

Returned to baseline with `reset` (soft reset -> BootROM -> ATF -> factory U-Boot -> ONIE), `onie-stop` run
again. Nothing written to SPI, env or SSD at any point; the whole test lived in RAM.

Open: no ESP/NixOS on the SSD yet, so this is as far as the chainload goes today. Getting an ESP + NixOS
onto the SSD (so `bootflow scan` has something to find) is the next step, same as the TN48M's second half.

## unconfirmed
- MPP 29 = function 9 and MPP 0-1 = 0xa are copied, not understood (not needed for the four devices here).
- SPI NOR at 20 MHz (factory runs 108 MHz) is a choice, not a measurement.
- No USB node: whether the front USB port is on cp0 usb3@500000 is not checked.
