# DMC-12-48R-AS0: archived PROGRESS text

## PROGRESS log entries, 2026-11-15 afternoon through 2026-11-16

- 2026-11-16 14:05: **p01 runs our U-Boot from SPI.** Forge 41a06a5 (lock c337363) deployed by comin, one reboot
  for the DT windows (status: factory, IPXE 0/1 blank, pins match, disk `both`), `dmc12-firmware install` (owner)
  -> IPXE 0, reboot -> `running: our U-Boot`, proof recorded 14:03. Next, owner's call: `bootLoader = "standard"`.
- 2026-11-16 13:50: `dmc12-firmware` is a standalone package too (`nix/packages/dmc12-firmware`; the board module
  uses it, payload drv unchanged): `nix run --refresh 'github:nepeat/nepeat?dir=ai_re#dmc12-firmware' -- status`
  on any DMC-12. Built that way it detects the disk layout from /boot (`bootLoader=… (detected from /boot)`).
  Checked on u01: status correct (standard), install = no-op. It still needs the firmware windows in the running DT.
- 2026-11-16 13:30: **U-Boot builds reproducible on any build host** (f13a8d5; every U-Boot incl. AS7760, TN48M):
  the cross prefix in CC_VERSION_STRING shifted the image, so a native aarch64 build (p01/comin) differed from the
  x86 cross one. Now byte-identical (d3df4b80); `dmc12-firmware` pins it. Rehearsed on u01: A/B update IPXE 0 ->
  IPXE 1 from Linux, cold boot (`Loading application ... 488632 bytes`), proof, smoke 16/16.
- 2026-11-16 13:05: **`dmc12-firmware`: our U-Boot installed from Linux** (vendor-style; `nix/modules/boards/dmc12/firmware`,
  56ce4fd..3a8f548). DT windows ipxe0/boot-mode/ipxe1 rw, the rest of CS0 ro and pinned; payload pinned (94f29fd0);
  boot proofs from `/chosen/u-boot,version`. Reviewed (Fable + Opus; all findings fixed). Rehearsed on u01 along
  p01's path: rollback --force -> install factory->IPXE 0 (CS0 diff: only IPXE 0 + 2 B of BOOT_MODE) -> cold boot of
  the new payload (stage3 `Loading application ... 488664 bytes`) -> proof; `u` escape still reaches the factory
  U-Boot; repeat install = no-op; smoke 16/16. Not tested: fault injection (kill mid-write, read-only /var).
  u01 now runs IPXE 0 = 94f29fd0 (IPXE 1 = 929860b1, proven). spi-upgrade.py's host model of u01 no longer matches
  the live flash (it doesn't know Linux-side writes): re-baseline before using it on u01 again.
- 2026-11-16 12:25: **factory U-Boot boots gzip'd kernels up to 64 MiB** (its CONFIG_SYS_BOOTM_LEN, `mov w7,
  #0x4000000` in bootm). Proven on u01 via the stage3 `u` escape: TFTP'd lean 7.3.4 (45.8 MiB raw, 15.7 MB
  gzip uImage) -> `Uncompressing Kernel Image ... OK` -> Linux banner. The `both` layout now gzips the
  factory half below 60 MiB (p01: /boot per generation 132 -> 67 MB); plain uboot-menu unchanged.
  Side finding: the factory U-Boot can't read our standard image's partition table (`No partition table
  - scsi 0`), so it can't load files from u01's /boot (TFTP works).
- 2026-11-16 12:10: **gzip'd kernels, slimmer initrd, "both" boot layout** (f6b7cca). u01 boots its extlinux
  kernel gzip'd through our U-Boot (`Uncompressing Kernel Image`, boot 10.2 s, smoke 16/16); minimal Image
  11.6 -> 4.9 MB, initrd 19.6 -> 15.6 MB (no LVM/TPM2/FIDO2 in stage 1, zstd -19), /boot 211 -> 153 MB.
  `bootLoader = "both"` (uboot-menu in /boot/nixos-uboot + extlinux in /boot/nixos) for moving factory-SPI
  units (p01) to our U-Boot; tested on a copy of p01's /boot, not yet deployed there.
- 2026-11-16 03:00: **CPLD decode complete to readable RTL** (agents; `cpld.md`, `tools/machxo3/`): ladder
  L4 lossless netlist / L5 blocks / L6 templates each rebuild cfg.bin byte-identical; L7 = 18 readable
  Verilog modules, yosys-equivalent to the netlist (1042/1042). Reads of any 0x68 register proven
  side-effect-free. Found: 0x28/0x29 = a CPLD watchdog (1.034 s ticks, expiry resets), 0x2a.b1 = sticky
  WDT-reset flag forcing full fans, 0x20 = level (not latched) status, TMP75 alerts force full fans in
  hardware, 5 "I2C masters" = stuck-bus recovery engines. Top bug: no fan failsafe on a host hang unless
  the WDT is armed (software fix possible). Design data stays in dumps/.
- 2026-11-16 01:40: **production unit p01 inventoried read-only** (`units.md` "Production units"): CPLD identical
  to u01, SSD differs; its `/run` is full (journald) and it has the USB INTx bug. Tools: `cpld-readback.py
  --emit-sh/--parse-sh` and `fw-inventory.py --busybox --no-sudo` for python-less hosts. A readback leaves
  config status bits 0/3 set (`…0109` vs `…0100`, also on u01; ISC off, logic unaffected; clear on refresh).
- 2026-11-16 02:00: **CPLD read back and decoded; firmware inventory.**
  - `cpld-readback.py` (read-only subset of the factory cpldupd flow, transparent mode): LCMXO3LF-2100C
    confirmed, two identical reads, CPLD/fans unaffected (1efd88c).
  - Decode (agent; `cpld.md`, tools in `tools/machxo3/`, f6fb8b4): cfg.bin -> frames -> Trellis config ->
    cfg.bin **byte-identical**; netlist 1082 LUT4 / 921 FF / 74 pads, soft I2C slave 0x68, register map
    matches u01; 7 bug candidates (unsynchronised SCL/reset inputs, LUT-gated latches, PWM glitches).
    Phase 2 (readable RTL + equivalence, bit semantics, pin map) running. Design data stays in dumps/.
  - `fw-inventory.py` (ac8bd75): per-unit component versions + blobs, `table`/`diff --bytes`/`drift`;
    provision.py runs it. u01: 137 components, drift = BOOT_MODE + IPXE 0/1.
- 2026-11-16 00:20: **SPI TPM** (516bf72): SLB9670 node on SS2, I2C tpm@20 dropped. Probes as TPM 2.0
  (0x15D1/0x1B), PCR reads work (all zero: nothing measures), flash sha256 unchanged across the probe
  (before/after of all four mtd partitions), smoke 16/16 on minimal.
- 2026-11-16 00:05: **minimal kernel, provisioning, research.**
  - `minimal` variant fixed (MDIO_DEVICE gone in 7.3) and checked against what lean binds on u01
    (agent; 7ab341c, neutral for lean). Booted on u01: 11.1 MiB Image vs 45.7, 20 modules vs 1506,
    -70 MiB closure; no failed units, 48 ports, nft, env. Smoke failed only on the missing
    `WATCHDOG_SYSFS` (sp805 was bound): added. Reboot from minimal works. MTD numbering differs from lean
    (spi0-tail = mtd0); everything uses `/dev/mtd-u-boot-env`/names.
  - `provision.py` (87894a5): one resumable command per new unit (20 coming), Fable review fixes in.
    Untested on hardware. Needs a free switchable plug.
  - Research agent (`research-open-items.md`, read-only on u01; its bus-5..8 scan sent 4 receive-byte
    reads to the CPLD's 0x68, no writes, fans unchanged). Folded into board-notes, vendor-tooling,
    spi-recovery. `show power` printed 0 (gawk hex): fixed, 11.9 V / 1.73 A / 21.2 W.
  - Console user takes erin@sea420-desktop; VictoriaMetrics scrapes u01 (job `dmc-12-48r-as0`).
- 2026-11-15 23:15: **serial byte loss fixed: USB INTx via the IOFIC.** Reported by the AS7760/CS8210 session:
  sustained 115200 on P1 lost ~62 % of lines in contiguous ~650-byte gaps every 100 ms. Same loss with
  consoled stopped and only P1 open (plain `cat`), so not consoled; `/proc/interrupts`: the shared
  OHCI/EHCI IRQ fired once in 72 min (DT mapped INTx to GIC SPI 41). INTx go through the x8 port's app
  interrupt group A (0xfd803000, GIC SPI 47, as in the factory DT); mainline `amazon,al-fic` + `AL_FIC`
  (494d188, rising edge). After: stream-check (`rust/consoled/tools/stream-check.py`, 2.13 MB nonstop
  through consoled with all 48 open) **0 lost**; enumeration 21 → 4 s, 48 opens 56 → 0.45 s; smoke
  16/16. Also deployed b817802 (consoled keys/send/expect/run/log -f/baud); `deploy.sh` now builds from
  committed HEAD (3d93e11) after it shipped another session's uncommitted fand edits for ~10 min.
- 2026-11-15 21:35: **consoled + env-origin fix.** U-Boot 0021 no longer stores `$env_source` (origin computed
  from gd: boot line + `alpine state`), rehearsed + `update` into IPXE 1. New Rust service `rust/consoled`
  (own workspace: fand's package source is the whole `rust/crates` workspace): daemon owning the 48 ports
  (TIOCEXCL, raw termios, poll loop; device open/close/break on a worker thread: opening the 48 CP2108
  ports took 56 s and starved clients in the first version), `console` client (ssh ForceCommand, `^]`
  escapes, `--metrics` textfile producer). OpenSSH front: `console` user, any authorized key, any port.
  Tests: 3 unit + 2 daemon-vs-pty integration. On u01: 48/48 ports open, list/attach/watch over ssh,
  arbitrary ssh commands refused; smoke 16/16 (new consoled check).
- 2026-11-15 21:10: **fand, review fixes, squashed U-Boot, hardened build in SPI.** Fable reviews (U-Boot: no
  must-fix; host: 4 must-fix) fixed and simulated (3fd0b4f, c879b77, b720366); cold boot settled two U-Boot
  questions (GPIO 22 reads back out 1, CS1 crc 3d086ac6). fand on u01 via `deploy.sh` (ddc9cbd): WDT
  handshake, PI to the floor, stop → 100 %, metrics; python script retired (7d95452, system path unchanged).
  U-Boot hardening by the agent (allowlist w/o 0x35 EQIO, address width, pinned chip; sandbox + exhaustive
  window tests), then the Alpine/DMC-12 series squashed 22 → 10 (81d6a04, binaries byte-identical; map in
  `nix/packages/uboot/README.md`). Rehearsed + `update` into IPXE 0: cold boot with no refused opcode,
  `saveenv` persisted over AC power-cycle, smoke clean, escape OK. Build lock retired (owner).
- 2026-11-15 19:40: **env from Linux + quiet disk.** `boards/dmc12/uboot-env` (492c10e): Linux-only DT overlay
  (CS0 = spi0-boot ro, u-boot-env rw, spi0-tail ro; U-Boot's DTS untouched), U-Boot's envtools (67 KiB;
  `ubootTools` would be +23 MiB), `dmc12-uboot-env` wrapper (logged, counted, 20/day before `--force`).
  Deployed with `nixos-rebuild boot` + reboot; Linux→U-Boot and U-Boot→Linux round trip; then `status`:
  CS0 outside the window == model. First wrapper run had an empty-count bug (fixed, `switch`). Idle
  writes 9.6 → 0.6 MiB per 5 min (100b3a3): interruptmon logs alarm changes once (was PSU1 every
  60 s at err), producer units `LogLevelMax=notice`. Housekeeping: test generation removed; rehearsal
  images deleted and `rehearse` now deletes its own; stale docs fixed; this Status trimmed (`HISTORY.md`).
- 2026-11-15 18:45: **SPI env works cold.** Cause (U-Boot agent, 0cc8c34, patches 0030/0031): stage3 leaves
  the SSI slave select set (CS0) and U-Boot's DW SPI driver never deselected before its first transfer, so
  the env's RDID read ff ff ff; the factory U-Boot deselects, which hid it in the chainload test. Fix:
  clear SER at init and before each transfer. Route A rehearsal passed but **can't reproduce SPI state**
  (the factory U-Boot ran first and stage3 reads its image from RAM), so the real test was `update` into
  IPXE 1: 3 cold boots print `SSI: slave select 0x1 left set by the firmware, cleared` + `Env: SPI flash,
  copy at …`; a variable saved at `=>` survived an AC power-cycle (copies alternate 0xfa0000/0xf90000).
- 2026-11-15 18:15: **u01 is a rebuildable Nix system.** New `profile-rebuildable` (nix + switcher; no nixpkgs
  source/channel/registry, `max-jobs = 0`, idle daemon, weekly GC; installer tools off: `nixos-generate-config`
  dragged in bcachefs-tools, which failed to cross-build). Closure 866 → 919 MiB (boost 17, nix ~17, AWS
  libs 6, switcher 2.7). AS7760 toplevel drvPath unchanged. `disk.nix`: first-boot `nix-store --load-db` +
  system profile (as sd-image). Reimaged u01; 528 paths registered. No-op `nixos-rebuild switch
  --target-host`: 37 s, 2.4 MiB written; a real change (marker in /etc): 5 MiB written, gen 2 in the boot
  menu; `nixos-rebuild switch --rollback --no-reexec` on the box back to gen 1 (plain `--rollback` tries to
  rebuild nixos-rebuild from `<nixpkgs>`). `nix copy --to ssh-ng://` refuses unsigned paths; `nix-copy-closure`
  (nixos-rebuild's path) doesn't.
- 2026-11-15 17:40: **slots, standard boot, SPI env.** (1) Selfinit trimmed (f5901b0, 41 KiB free in
  the slot), RAM test PASS, rehearsed and `update`d into IPXE 1 (app 0x10000110); the running copy was
  CRC-proven at `=>` (`crc32 0x08000000 0x60000`). (2) Standard boot (f9aac05): `dmc12-disk-image` =
  sda1 /boot (generic-extlinux-compatible) + sda2 root, no raw partition/factory env; reimaged u01
  (`reimage.py` reaches the factory prompt via `u`), smoke PASS, soak 3/3; chainload image drvPath
  unchanged. (3) `spi-upgrade.py slots` + `switch` (8464421, 4bfb078): live ipxe1→ipxe0→ipxe1,
  CRC-proven, escape OK. (4) SPI env (af039fd, patch 0029 write window 0xf90000+0x20000 in the blank
  BOOT_APP 1 tail): chainload RAM test saved twice, persisted over a power-cycle, CS0 outside the window
  bit-identical; rolled into IPXE 0. **Bug:** as stage3's app the env load probes SPI too early
  (`unrecognized JEDEC id bytes: ff, ff, ff`, defaults used); `sf probe` at the prompt works. Wear:
  MX25U12835F min 100,000 erase/program cycles (datasheet Rev. 1.8 §14), redundant env = 200k saves.
  Harness bugs found and fixed on the way: stale-screen matches (console.py clears history per
  command; match after a marker instead) in rehearse, reimage boot, switch.
- 2026-11-15 16:00: soak from SPI, 6/6 PASS (power, warm CPLD reboot, 30 s cold): login 37.7–40.2 s, smoke clean,
  CPLD WDT flag 0x01 and uC 50–56 °C as before (`inventory/u01/soak.jsonl`; soak.py now matches the selfinit
  banner too).
- 2026-11-15 15:30: **u01 SPI install done** (`spi-upgrade.py install --write`, 3f28637; owner: "yolo -
  apply it either way", clip read + cold PCIe gates overridden). Two independent reviews first
  (Opus + Fable): typed-blind `sf` commands and a torn-BOOT_MODE trap (good header + bad data hangs
  stage3 past its key poll) fixed in de26892; fake-flash simulation of all paths. Writes: IPXE 0
  (0x2c0000, erase 0x80000, data then header) and BOOT_MODE app 0x110 (0x340000, 0x1000), each read
  back; full CS0 re-read `161a8c6d` = model (only those regions changed). **First real cold boot of our
  U-Boot:** `x0=0x0`, `MUIO: 5 pins, 3 changed`, `GPIO: 22 out 1 (was in 1)`, `PCIe 0: link up (our
  init)`, bootflow → NixOS, login 37.7 s, smoke 15/15. `u` escape → factory prompt + `sf probe` OK, then
  ours again. Soak: the entry above.
- 2026-11-15 14:50: `spi-upgrade.py` (189696e; spec `spi-upgrade-plan.md`), first runs on u01, zero
  SPI writes. Selfinit build with GPIO 22 (683d033, stage3app `.fimg` sha256 `2c00d920…`, 3884 B
  left in the 512 KiB IPXE slot): chainload RAM test PASS, `GPIO:  22 out 1 (was out 1)`, readback
  `dir 40 data cf` = factory (`serial-chainload-20261115-143753.txt`). `status`: CS0 crc32 08145ce6 ==
  model, OTP secure boot off, IPXE 0/1 + BOOT_MODE blank, factory `obj_validate UBOOT 0` OK (fixed: the
  factory prints `MX25U12835F` in caps). `rehearse`: RAM image with IPXE 0 + 0x40-B BOOT_MODE (app 0x110)
  → our U-Boot from stage3 (x0=0x0) → NixOS, smoke 15/15; same image with `u` → "User request for
  loading U-Boot" + factory 2015.07. Record: `inventory/u01/spi-upgrade.jsonl`. Found: the BOOT_MODE TOC
  slot is 64 KiB (docs said 4 KiB; only its first sector is written). GPIO 22 was already out 1 on the
  stage3-app path too, but the factory U-Boot ran earlier in that power-on (Route A), so cold is untested.

## Status bullets of the morning of 2026-11-15 (moved verbatim 2026-11-15 19:45; superseded)

- NixOS: generic image `nix/configs/dmc12` on `boards/dmc12` + `platforms/alpine-v2` +
  `packages/{linux-alpine,al-eth}` (mainline 7.3.4, new DTS, CPLD reboot hook,
  interrupt monitor). Outputs `dmc12-netboot` (TFTP RAM boot) and `dmc12-disk-image`.
  Reimaging: `reimage.py` / `reimage.md`. **RAM-booted on u01 2026-11-15** (TFTP, kernel
  variant `trimmed`): system `running`, 0 failed units; eth0 al_eth 1G up via DHCP; 48 cp210x +
  /dev/P1..48; I2C numbering = factory; lm75/tmp75 read; GPIO lines named; both SPI NOR
  read-only; sp805 bound; fancontrol PI holds step 21 (3200 RPM); interruptmon logs + masks
  the PSU1 alarm. Disk install not done yet. Raw report: `inventory/u01/nixos-first-boot-private.txt`.
  Open from that boot: kernel was misaligned at 0x04080000 (now 0x04200000); `show power`
  INA219 on i2c-7 reads 0 (unverified); tpm_i2c_infineon "could not request locality";
  al_eth "serdes regs base failed" (harmless, RGMII).
- 2026-11-15 round 2 (lean kernel, 1454 modules): `smoke.py --reboot` **18/18**. Reboot is a full
  CPLD board reset from the kernel module `dmc12_cpld_reset` (reboot notifier; WDT flag 0x03 after).
  A systemd-shutdown hook never ran in NixOS's exitrd. Fan policy uC 60 C / board 45 C holds the 2000 RPM
  floor (uC ~53 C). node_exporter + dmc12-metrics serve (182 dmc12_* series); `dmc12_cpld_alarm`
  reads 0 for alarms interruptmon has masked (PSU1), so use `dmc12_psu_present`. Chainload
  U-Boot with patch 0017: fdt/initrd_high 64-bit, coherency regs 0xf0090004=7, 0xf0094000=0xc0000001.
- 2026-11-15 round 3: **upstream U-Boot with al_eth works on u01** (eth-b, patches 0018-0021,
  chainloaded from RAM): dhcp, ping, TFTP 8.6 MiB/s and HTTP `wget` ~27 MiB/s (278 MB initrd in
  ~10 s), both CRC-exact vs the host. NixOS booted from HTTP-loaded files: smoke 15/15, Linux eth0 =
  board EEPROM MAC, al_eth board info present. Board params (60000001 00000004 00000000) and the EC
  MAC are already set at the factory prompt right after power-up, before any dhcp, so on this unit
  the "handoff gap" does not occur; U-Boot's handoff keeps them. Host firewall: use HTTP port 8000
  or 8080 (open); 8608 is not.
- Monitoring (built + offline-tested, not yet imported or run on u01): `boards/dmc12/monitoring.nix` =
  upstream node_exporter :9100 + read-only `dmc12_*` producer (`nix/packages/dmc12-metrics`), Grafana `ai-re-dmc12`.
- **Upstream U-Boot 2026.10** chainloads into RAM from the factory `bootm` and works on
  u01 (console, I2C/CPLD, PCIe, AHCI/SSD, CPLD reset): `u-boot-port.md`, `chainload_uboot.py`.
  Nothing flashed. On-disk boot through it (raw sda1 U-Boot slots, extlinux on sda2):
  `dmc12-disk-image-chainload`, built + offline-checked, not yet written to an SSD.
- **Left in:** the rdinit shell, powered on, at 10.60.2.10, with nothing mounted from disk.
  So no ser2net, and the AS7760's console on port 48 isn't served. A
  power-cycle returns it to the factory OS.
- **How this unit differs from the first iteration's:** see "This unit vs the
  first iteration" below. In short: it was deployed in a fleet, boots an older OS
  (1.0.457, while the old module ported ≥1.0.526), and only PSU2 is detected.
- **Images:** `ai-re-images` (tools/README) catalogs, tags and verifies every dump across devices;
  tags for this device are in `images.jsonl`. `export-qcow2` makes a zstd qcow2 for read-only nbd attach.
- **Units:** many more boxes are coming in. `units.md` has per-unit versions and the
  collection steps; serials are in `units-private.txt` (ignored). This box is **u01**.
- **K2 uC + factory U-Boot internals** (for future U-Boot patches): `k2-uc.md`.
- **Factory U-Boot vendor commands** (disassembled), what the boot path does for Linux, and
  port verdicts: `uboot-vendor-commands.md`. Before any on-disk boot, read its Ethernet
  board-params gap. Also: never reset the env, and uC GPIO 2.2 is the likely CS1 select.
- **Factory hardware tooling vs the module:** `vendor-tooling.md` (CPLD register map,
  reboot via CPLD/sp805, interrupt monitor, uplink re-sync, GPIO lines). Read it before
  reworking `board-dmc12`.
- Reboot: the **CPLD reset works** (0x29←1, 0x28←1 from Linux: full board reset, stage2 in
  under 1 s, U-Boot in about 7 s). Whether mainline's own `reboot` works is still to test.
- U-Boot netboot: `setenv autoload no; dhcp` (lab LAN lease) reaches the TFTP host
  10.60.2.208. No env writes needed for RAM boots.
- Open: what selects CS1 (mtd1), the PSU1 alarm (CPLD IRQ line gpio465 is held low by it).
  **Next kernel:** trim to allnoconfig + explicit (as linux-qoriq-t2080), from the drivers
  the first boot binds. Owner: the full nixpkgs module set is unnecessary.
  **After NixOS:** back up and analyse the CPLD (MachXO3 JTAG readback, cf. `cpldupd`), the uC
  firmware and the SPI `APCEA`/`APCEA_CFG` objects.

## PROGRESS log entries, 2026-11-15 up to 13:00 (moved verbatim 2026-11-16)

- 2026-11-15 13:00: chainload disk image finished (`u-boot-port.md` "on-disk boot").
  `hardware.dmc12.bootLoader = "chainload"` → output `dmc12-disk-image-chainload`
  (`/nix/store/9kfqi1zd…-dmc12-disk-image`, disk.img sha256 `f5e6c1ea…`, U-Boot uImage
  `3851ae72…`, new because patch 0017 sets 64-bit `fdt_high`/`initrd_high`). No kernel
  rebuilt. Offline: MBR sda1 type da 2048+16384, sda2 18432+1048576 bootable, sda3;
  `dumpimage -l` on both slots = the uImage (byte-equal); extlinux.conf names the raw
  `Image`, initrd, `FDT …/amazon/alpine-v2-dmc12.dtb`; root ext4 DMC12ROOT holds the
  toplevel, both fs `e2fsck -n` clean; QEMU alpine-v2 tests pass ("Using Device Tree in
  place"). uboot-menu image: same `.drvPath` as before. The factory env now runs
  `dmc12_boot_preamble` first (al_eth params via `bootp`). reimage.py/md changes for the
  image's `factory-env.txt` are with the main agent. Dropped the previous agent's
  unfinished QEMU network stage (needed a test e1000 + www dir, not wired up).
- 2026-11-15 03:40: factory tooling pass (`vendor-tooling.md`). Found the CPLD reboot
  driver (0x29/0x28, disassembled from the vendor kernel via vmlinux-to-elf), the
  interrupt monitor + GPIO lines, and that uplink re-sync is ≥526-only. Kept the factory OS
  images, symbol ELF and burn-in logs in `dumps/u01/factory-os/`. Moved everything to
  per-unit `dumps/u01/` and `inventory/u01/`, added `units.md`.
- 2026-11-15 03:20: inventory + offline analysis (above). Also learned: plain `.zst`
  can't be mounted. nbdkit 1.48 has no zstd decompress filter, but its `qcow2dec` (nixpkgs build) and
  qemu read zstd-compressed qcow2, so that's the random-access format (runbook).
- 2026-11-15 03:00: SSD image done. The first run verified the raw image, but its zstd step
  (`-T0`) died at 02:56 in a host-wide OOM: a `cc1plus` nix build plus zstd. The OOM
  killer took `sd-pam` and with it the whole user session (tmux, tio, every Claude
  session). Recompressed from the re-hashed raw with `acquire.py --compress` (now
  `-T6`, niced). The box stayed in the rdinit shell throughout (uptime >30 min, so the
  uC watchdog doesn't fire there). Then: I2C sysfs map, `hdparm -I`, live DTB,
  EEPROMs.
- 2026-11-15: info-gathering pass. Moved the FTDI session over from `serial-7760`
  (told that session; the AS7760 is SSH-only now). The first power-cycle missed
  autoboot because of tio log buffering; the helper now watches the pane. Got into
  U-Boot, saved the env privately, ran read-only `uc_get_*` and the flash TOC, booted
  rdinit shell, imaged mtd0/mtd1 (triple-hashed, zstd). Imported the first
  iteration's NixOS module verbatim into `ai_re/nix`.
- 2026-11-15: `lab-power` now needs a plug number. Plug 2 on/off tested,
  plug 1 unchanged (HA state only).
