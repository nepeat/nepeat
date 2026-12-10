# Delta (DNI) AZ3048UP / 3048UP

48x1G PoE switch on a Broadcom Helix4 SoC (dual Cortex-A9 with the switch in the same chip), made by Delta
Networks (DNI). The owner calls it AZ3048UP; ONIE and the TLV EEPROM say `3048UP` / `arm-dni_3048up-r1`.
Nix for this device lives in `ai_re/nix/` (see [nixos-port.md](nixos-port.md)).

## Status (2026-12-10)

- **Powered off** since 2026-12-10 (owner): clean `systemctl poweroff` after 21 h up from RAM, then the NetBotz
  outlet off (read back). Power on = ONIE; NixOS needs the netboot steps again. Metrics target left in place (shows down).
- **Runs:** NixOS 27.05 (armv7l) on mainline Linux 7.3.6, **from RAM**: TFTP'd FIT booted by the factory U-Boot
  2012.10, root in tmpfs + squashfs. Nothing is installed: a power cycle with no key press is ONIE again
  (no NOS installed, `nos_bootcmd=true`). Both cores, 1 GiB, management port, RTC, TMP75s, USB disk, fans.
- **Works:** `fand` on the MAX6639 (two fans, curve from 25 %; stop and kill -9 end at 100 %), node exporter
  :9100 with `fand_*` and hwmon metrics, lab VictoriaMetrics job `delta-az3048up`. System state `running`, 0 failed units.
- **Reach:** `sudo ssh root@10.60.2.9` (DHCP lease of MAC 6c:b9:c5:45:ec:fb; lab keys). Console: DMC-12 P1
  (consoled label still `cs8210`), 115200 8N1, root autologin; capture: tmux `az3048up-serial` appends to
  [serial-20261206.txt](serial-20261206.txt). ONIE on the same address has open root (ssh/telnet, no password).
- **Boot it:** [nixos-port.md](nixos-port.md) "Netboot": build `az3048up-netboot` from the root flake, copy
  `nixos.itb` + `boot.scr` to `/srv/tftpboot/az3048up/`, four lines at `u-boot>`. U-Boot's TFTP is slow and lossy (3 to 8 min).
- **Power:** NetBotz outlet, `lab-power cs8210-psu1 off|on` (target name and "feeds" text are stale). Check the
  exit code and `status`: the NetBotz has refused a switch twice without the box changing state.
- **Recover:** nothing of ours is on the device. Pristine dumps of the 32 MiB NOR and the USB disk are in
  `dumps/u01/`; three things on the device differ from them since the vendor diag ran (section "Vendor diag: it runs by itself").
- **Board control:** [board-control.md](board-control.md) (CPLD, MAX6639, PSU mux + PMBus, PoE MCU on ttyS1).
- **Open:** install to the USB disk (U-Boot script boot; owner decision) so boots stop depending on U-Boot's TFTP;
  `reboot` halts (no restart handler); SPI NOR disabled in Linux on purpose; NEON off; fand's duty readback
  mismatches on big steps (33 Hz PWM: the chip returns the old duty for a moment), so each start spends one
  calm period at 100 % and a stop reports "could not set exit duty" although 100 % is written; fan curve and
  minimum duty not calibrated; PSU PMBus, CPLD and PoE not in Linux yet; switch chip untouched; unit u02.

## Identity (unit u01)

- ONIE TLV (`mtd3`): product `3048UP`, vendor/manufacturer DNI, platform `arm-dni_3048up-r1`, device version 3,
  label revision 1, serial 3048CN18190134, service tag 3807000565, base MAC 6C:B9:C5:45:EC:FB (53 MACs),
  made 2018-06-30, diag V1.0.0.5, ONIE vendor id 5324.
- SoC: Broadcom Helix4 (`Hardware: Broadcom Helix4`), 2x Cortex-A9 r3p0 at 1 GHz, 1 GiB RAM (`mem=1024M`, RAM at
  0x61000000). No PCI: the switch is in the SoC. U-Boot SPL: `Device: Helix4 (0xdc14)`, `SKU: BCM56340 (0xb340)`,
  HWRev 0x63, DDR3 800 MHz, `NAND AutoConfig Fail` (no NAND fitted or not configured).
- Storage: 32 MiB SPI NOR, Macronix MX25L25635E (qspi_iproc, "1-lane output, 3-byte address") and a 14.9 GiB internal USB disk (`USB DISK MODULE`, rev PMAP;
  MBR, one empty FAT32 partition, UUID D31A-503F; no files, the only other data is about 270 MiB of a factory
  `ABCDEFGHIJKLMNOP` test pattern). U-Boot has NAND code but reports no NAND mtd.
- I2C devices ONIE registers (names only, none bound to a driver): bus 0: AVS_PWR 0x10, CPLD 0x28, TMP75_MAC 0x49,
  TMP75_PHY 0x4a, SFP 0x50, RTC 0x68; bus 1: FAN 0x2c, CURRENT_MONITOR_IC 0x40, PS_1_EEPROM 0x50, PS_2_EEPROM 0x51,
  POE_PS_EEPROM 0x52, POE_MAIN_PWR 0x54, PSU_FAN_CONTROL 0x58. The live DT is a copy of another DNI board
  (mux `dni,6448-i2c-mux`, SFP ports 49-52, max6651, m41st85) and does not match those names: treat it as unverified.
- ONIE ships `poe_fwup`, `vme` (Lattice CPLD programmer) and `iorw`: do not run them.

## Ports (from the diag's SDK config, not yet checked on the chip)

The diag ships `config.bcm` + `rc.soc` per family board under `/usr/bcm/` (c2024, c2048, c3024, c3024F, c3048,
az3448up, each with a `10GB_T` variant); `diag_user` knows types 3024, 3048, 3448P, 3048UP, 3024F, 2048, 2048P.
`c3048` and `az3448up` are byte-identical; which directory the 3048UP loads is not proven. Copies: `vendor-config/` (git-ignored: vendor files). From `c3048/config.bcm`:

- Ports 1-48: 1G copper, six octal PHYs at MDIO 0x01/0x09/0x11/0x19/0x21/0x29 (`mii info` at U-Boot: OUI 0x50EF
  model 0x3F at those addresses), `pbmp_xport_ge=0x1fffffffffffe`.
- Ports 50-53: 10G (`pbmp_xport_xe` bits 50-53, `bcm56340_4x10=1`), BCM84754 PHYs at MDIO 0x44-0x47 (SFP+).
  The `10GB_T` variant instead has BCM84752 + BCM84846; u01 is the SFP+ one (SDK `phy info`: 4x BCM84754).
  Plus hg0/hg1: two 21G HiGig ports (stacking).
- `snake1g48p.soc`/`snake10g.soc`: the vendor's port snake tests (VLAN pairs).

## Vendor diag: it runs by itself (do not `run mfgdiags` casually)

`run mfgdiags` boots the diag from RAM, but its init then starts `diag_user` + the SDK on its own, runs
"POE initialize", and after a 3 s "Hit any key to stop MFG continuing test" countdown loops a full self-test until a
key is pressed. One loop ran on u01 on 2026-12-06 before it was stopped ([diag-boot-20261206.txt](diag-boot-20261206.txt)).
What it changed, each checked against the earlier dumps:

- **SPI NOR:** lower 16 MiB unchanged (U-Boot crc32 bffaa31f = dump). Upper 16 MiB: one 64 KiB block differs, 0xe00000
  in the diag partition (flash 0x1e00000), 17 bytes: the MFG test log (magic `FGFM`, counters 0 -> 1, new checksum).
  The "Flash access test" erases and rewrites 64 KiB blocks from 0xf00000 of that partition and restored them exactly.
  Before: `nor-upper16m-diag.bin` (crc32 d53c1a36); after: `nor-upper16m-after-diag-run.bin` (3b2cc513).
- **PoE MCU saved config:** power banks 12/13/14 went 1900/950/950 W -> 1600/800/800 W (the diag's low-line values;
  we are on 119 V). All other 546 compared replies are equal or live measurements
  ([before](inventory/u01/poe-mcu-readback-20261206.txt), [after](inventory/u01/poe-mcu-readback-after-diag-20261206.txt)).
- **USB disk:** the USB test mounted sda1 and wrote to it: whole-disk sha256 is now `c201a059…` (was `a920562e…`);
  16 MiB chunks 0 (FAT metadata) and 17 (file data) differ in the first 384 MiB. The filesystem was empty before.
- Volatile only (gone after the power cycle): CPLD LED/module/IRQ-mask writes, fan controller RPM mode, RTC untouched.
- The "USB", "I2C" and "LB" items failed for known reasons: no second USB stick, the PSU's FRU string, no PSU2, no SFPs,
  no loopback cables.

What the stop gave us ([diag-bcm-shell-20261206.txt](inventory/u01/diag-bcm-shell-20261206.txt), DIAG `show` output in the boot file):
SDK 6.3.10 on `BCM56340_A0`; ge0-47 = 48x BCM54282 (QSGMII), ge48 internal, **xe0-3 = 4x BCM84754 (the SFP+ variant)**,
hg0/hg1 = two 21G HiGig stacking ports; chip temperature monitors 32-35 C; fans 11707 RPM under the diag's 12000 RPM
target (so the diag's RPM formula holds once it has configured the MAX6639); RTC is running and holds a sane date (UTC+8).

## Flash layout (SPI NOR, 64 KiB erase blocks)

| mtd | offset | size | name | what |
| --- | --- | --- | --- | --- |
| 0 | 0x000000 | 1 MiB | uboot | U-Boot 2012.10-gcc95722 (Jul 28 2016), iProc |
| 1 | 0x100000 | 128 KiB | uboot-env | env, 64 KiB used (`fw_env.config`); holds ONIE's ssh host private keys |
| 2 | 0x120000 | 256 KiB | shmoo | DDR calibration (`SHMO` magic) |
| 3 | 0x160000 | 64 KiB | sys-eeprom | ONIE TlvInfo (identity above) |
| 4 | 0x170000 | 14.6 MiB | onie | FIT: kernel 3.2.69, initramfs, `dni_3048up-r1.dtb` |
| 5 | 0x1000000 | 16 MiB | diag | vendor diag uImage (Linux 3.6.5 + SDK 6.3.10); **not reachable from ONIE** (aliases 0x000000, below) |

Boot: `bootcmd=run check_boot_reason; run nos_bootcmd; run onie_bootcmd`, `bootdelay=3`. `nos_bootcmd` is the
one variable a NOS sets.

## NOR aliasing (do not write mtd5 from ONIE)

ONIE's 3.2 kernel drives the 32 MiB MX25L25635E with 3-byte addresses, so `/dev/mtd5` (0x1000000 up) wraps to 0:
its dump is byte-identical to the lower 16 MiB (kept as `mtd5-onie-view-ALIAS-of-lower16m.bin`). **A write or erase
of `/dev/mtd5` from ONIE would land on U-Boot, the env and ONIE.** U-Boot's memory-mapped window (0x1e000000, 32 MiB)
aliases the same way (`crc32` of both halves equal). U-Boot's `sf read` does reach the real upper half, so
`mfgdiags` works and `uplddiag`/`upldonie` address what they say (not run).

How the upper half was read (2026-12-06, RAM only, no `saveenv`): at `u-boot>`: `sf probe 0; sf read 0x70000000
0x1000000 0x1000000; cp.b 0x70000000 0x90000000 0x1000000; crc32 0x90000000 0x1000000` (d53c1a36), then
`setenv onie_initargs … mem=512M …; run onie_bootcmd`, then an mmap of `/dev/mem` at 0x90000000 from ONIE
(`read()` on /dev/mem fails there; a 30-line static C tool built with `zig cc -target arm-linux-musleabi`; the CPU
has no VFP). Two reads equal, crc32 = U-Boot's.

## Vendor diag (upper 16 MiB, `nor-upper16m-diag.bin`)

uImage "Broadcom Linux", 13.3 MiB, built 2016-06-23: Linux 3.6.5 (Broadcom LDK) with an LZMA initramfs
(`dumps/u01/unpack-diag/root`). In it: `/root/bcm.user` (Broadcom SDK shell, **sdk-6.3.10**) with
`linux-kernel-bde.ko`/`linux-user-bde.ko`, `/usr/sbin/diag_user` + `diag_kernel.ko` (DNI diag: CPLD read/write,
I2C mux for PSU1/PSU2, fan RPM/speed, PoE power banks and 4-pair setup, LEDs incl. two stack digits, RTC, sys EEPROM),
`vme`, `S99dnidiag`. The fan controller check expects device id 0x58 at reg 0x3D and manufacturer 0x4D at 0x3E
(MAX6639, ids read live). Disassembly results: [board-control.md](board-control.md).

## Files

- [inventory/u01/onie-inventory-20261206.txt](inventory/u01/onie-inventory-20261206.txt),
  [onie-inventory2-20261206.txt](inventory/u01/onie-inventory2-20261206.txt),
  [onie-dmesg-20261206.txt](inventory/u01/onie-dmesg-20261206.txt),
  [onie-live-devicetree-20261206.dts](inventory/u01/onie-live-devicetree-20261206.dts).
- `inventory/u01/uboot-env-private.txt` (git-ignored: private host keys).
- `dumps/u01/` (git-ignored): `manifest.jsonl`, `SHA256SUMS`, per-partition images, `nor-upper16m-diag.bin`, `nor-32m.bin` (physical order, real upper half), `sda.img.zst`.
- [uboot-session-20261206.txt](uboot-session-20261206.txt): stop at U-Boot, `version`, `bdinfo`, `help`, `mii info`, `sys_eeprom`, the upper-half read.

```
f176379439b1263e8ded25f8090635d030567f937b798ce447d14f8da5ee3e8f  mtd0-uboot.bin
f218d15712e748b9a5f668a8caa30d06b257aa326c18adeedfa23c5fdb301694  mtd1-uboot-env.bin
6b69023277b6774aa49a9c16fd9aecc5c7f92c22b84bf5745434b1a3f2f57889  mtd2-shmoo.bin
7a1bc260a8cb4bb4120c3dda1ddbcfd7d277d88c4537cfbbdcdc9ae8225cd862  mtd3-sys-eeprom.bin
bc84519d117ad19c72634254b8d29e5f16d670c940b091c4f34c3c251eccc290  mtd4-onie.bin
5015d5b3d964fa6fe42c877ed0a8a9e6f76cb64d70c7e6df626688a3615c1d79  mtd5-onie-view-ALIAS-of-lower16m.bin
2c42ba5c5afd82b50b32990553d2390a788a7726e5f85ae2162a0f928056b205  nor-upper16m-diag.bin
fdd99e04fd9346d237b228529851b50b92c5ea42a91f9c67fd1190d8428595ec  nor-upper16m-after-diag-run.bin
082eb8025642e5acabe5fd5d26ad1d5b6e459fc19c6b91010320e2e8652c7566  nor-32m.bin
d4ab1bc3b53fe6e8a5e13780e9541f88eef904a122be083830eec56cb7b5c564  device-tree.tar
9ce1e16e9c3d5fe7e7df116c6cbf08fe2777d01aac0fce484440e826f3fd4356  sda.img.zst
```

## Runbook ([switch-porting-runbook.md](../../switch-porting-runbook.md))

Phase 0: [x] logged console · [x] scripted power · [x] baud confirmed · [ ] fan behaviour with no
driver · [ ] recovery inventory · [x] dir 0700 + ignore rules · network map: only the management port is known.
Phase 2: [x] RAM boot of full NixOS (volatile env, no saveenv) · [ ] QEMU smoke · [x] management Ethernet + SSH ·
[ ] install · [ ] rollback. Phase 3: [x] allnoconfig kernel · [x] DT on a mainline dtsi · [x] both cores, all RAM ·
[x] bulk transfer hash · [ ] boot flash (disabled on purpose). Phase 4: [x] fan driver + fand, stop/kill tests ·
[x] temperature sensors · [x] RTC · [ ] PSU, CPLD, PoE, LEDs, watchdog.
Phase 1: [x] cold-boot capture · [x] versions (partly) · [x] ONIE inventory · [x] NOR 32 MiB dumped (lower: 3-way hash; upper: crc32 = U-Boot's) ·
[x] USB disk (3-way hash, 599 KiB zst) · [x] diag unpacked · [x] diag mined (board-control.md) · [ ] secure-boot state.

## Log

- **2026-12-10:** committed (58c4d1f); the RAM system had run 20 h 54 min with no failed unit; powered off.
  `poweroff` ends in "Power off not available: System halted", as expected with no power-off handler.

- **2026-12-09: NixOS runs from RAM, with fan control and metrics.** New in `ai_re/nix`: `packages/linux-iproc`
  (allnoconfig kernel + one hwmon patch), `platforms/iproc-helix4`, `boards/az3048up` (DTS on `bcm-hr2.dtsi`),
  `thermal/az3048up-fan`, `configs/az3048up`, `packages/az3048up-images` (FIT netboot). Eight boots to get
  there; each cause is in [nixos-port.md](nixos-port.md) "Gotchas" (no-MMU allnoconfig, NEON disabled by the loader,
  time32 syscalls, GMAC PHY, GMAC coherency needs the SCU, i.e. SMP).
  - CPU read at U-Boot: Cortex-A9 r3p0, FPSID 0x41033094, MVFR0 0x10110222, MVFR1 0x01111111, CPACR 0x80f00000.
  - Checks on the running system: 200 MB over ssh each way with equal sha256 (14 / 24 MB/s); dmesg has no
    warnings beyond the USB disk's missing cache page; 2 CPUs; `systemctl is-system-running` = running.
  - Fans: PWM is active-low at 33 Hz on this board; the mainline max6639 driver hard-codes active-high 25 kHz,
    so `packages/linux-iproc/patches/0001` makes it take both from the fan's `pwms`. With it: 11707 RPM at 100 %,
    about 8400 at 25 %. fand tests on hardware: `systemctl stop fand` -> pwm 255/255, 11707/11428 RPM;
    `kill -9` -> pwm 255 within 1 s (ExecStopPost), restarted after 3 s; both sensors 23 C throughout.
    Not tested: sensor loss, stalled rotor, second instance.
  - Side finding: the NetBotz refused an `off` once more (no error seen because the exit code was not checked).

- **2026-12-06:** first contact. Cold-cycled the NetBotz outlet (off about 12 s); 10.60.2.9 dropped and returned
  51 s after power-on, which identified the management address (no console: DMC-12 unreachable). ONIE installer
  mode with open root; stopped discovery; collected the inventory read-only; dumped all six NOR partitions over
  ssh, each with device hash before = file hash = device hash after. Started the USB disk dump. Nothing written.
  Found the NOR aliasing above. The DMC-12 came back later; console confirmed at 115200 8N1 and logged.
  USB disk dumped (stream hash = device hash after = `.zst` reread, `a920562e…`). Second cold cycle (off 15 s) with the
  console logged: uninterrupted boot to ONIE in about 50 s; discovery stopped again. U-Boot autoboot delay 3 s, any key.
  Third cycle: stopped at U-Boot, read-only inventory, read the real upper 16 MiB (the vendor diag) and unpacked it.
  The box was left in ONIE booted with a volatile `mem=512M`, discovery stopped; the next power cycle is stock again.
  Later the same day: USB disk found empty (FAT32, factory test pattern); port map from the diag's `config.bcm`;
  `diag_user` disassembled by an Opus subagent into board-control.md; CPLD/fan/TMP75 registers read live from ONIE
  (reads only): board id 6, HW rev 3, CPLD rev 1, PSU1 good, PSU2 not, 23.5/24.0 C.
  Evening: read the PoE MCU's config with our own read-only tool; booted the vendor diag (`run mfgdiags`), which
  unexpectedly ran its self-test loop: stopped after one pass, read `show` and SDK-shell facts, then verified NOR, PoE
  MCU and USB disk against the dumps (section "Vendor diag: it runs by itself"). `lab-power … cycle` once left the
  outlet off (the "on" step did not land; `on` fixed it): check `status` after a cycle.
  consoled's `run --prompt "u-boot> $"` never matched here (prompt is `u-boot>` with no space): use `send` and read the capture.
