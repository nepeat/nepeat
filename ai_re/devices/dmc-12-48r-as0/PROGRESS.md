# DMC-12-48R-AS0 serial console server

## Status
- **Debian unit (2026-12-20):** U-Boot 2026.10 from SPI IPXE 0 at 115200 8N1
  boots Debian 13 via `/boot/boot.scr` on `scsi0:1`. Last recorded after
  clearing the pin: `7.3.9-dmc12.2` default, `7.3.9-dmc12.1` serial fallback.
  Check the actual menu before any upgrade: an empty `DEFAULT_KERNEL=`
  selects the newest eligible kernel. Avoid plain 7.3.9 for IPv6 (UFW fails).
  The archive offers `7.3.11-dmc12.1` (not tested on hardware). Pin a known-good
  kernel before upgrading if a supervised trial is required.
  The factory prompt was readable at 9600 despite reporting `baudrate=115200`.
- **u01 (2026-11-15): stage3 → our U-Boot 2026.10 from SPI → standard boot (`bootflow scan`) →
  nixpkgs extlinux on sda1 → NixOS root sda2**; login ≈ 38 s, soak 3/3. Disk: `dmc12-disk-image`
  (`hardware.dmc12.bootLoader = "standard"`, installed with `reimage.py`).
- **Fans: fand** (python script retired 2026-11-15; failsafe/stop = 100 %).
- **Serial ports on the network: `consoled`** (`rust/consoled`, `boards/dmc12/console-server.nix`):
  on the box `line` (menu; `line list|info|watch|attach|log [-f]|send|expect|run PORT`), remote
  `ssh -t console@10.60.2.10 [watch] P12` (`ssh -t console@…` = the menu); one writer, others watch;
  keys tmux-style (`C-b`, `^]` alias; `CONSOLED_PREFIX`); runtime baud; 1 MiB RAM scrollback per
  port, lost on a consoled restart. P1 = cs8210, P48 = as7760 (115200), the rest 9600 8N1.
- **Kernel: `minimal`** (allnoconfig + explicit; 11 MiB Image, 2 modules loaded, smoke 16/16); `lean` is the fallback
  (`hardware.alpineV2.kernelVariant`).
- **USB interrupts** (494d188): the Pericom OHCI/EHCI INTx go through the PCIe port's IOFIC
  (`amazon,al-fic` @0xfd803000, GIC SPI 47). Before that they never fired and sustained 115200
  input lost ~62 % (`board-notes.md`, "USB/serial").
- **Metrics:** lab VictoriaMetrics job `dmc-12-48r-as0` (node_exporter :9100 with dmc12/consoled/fand textfiles), Grafana `ai-re-dmc12`.
- **Full Nix system (`profile-rebuildable`):** deploy in place with `./deploy.sh 10.60.2.10 [switch|boot]`
  (root flake at committed HEAD, so fand/consoled are in and nobody's uncommitted work is; copies only new paths), generations in the extlinux menu, rollback on
  the box `nixos-rebuild switch --rollback --no-reexec`.
  906 MiB used of 29 GiB.
- **SPI slots** (`spi-upgrade.py slots`; spec `spi-upgrade-plan.md`, journal `inventory/u01/spi-upgrade.jsonl`):
  IPXE 1 = env-origin fix (`.fimg` 929860b1) **[active]**, IPXE 0 = hardened build (squashed series
  0014-0023, a0328d81, fallback), UBOOT 0/1 =
  factory 2015.07. `switch --to ipxe0|ipxe1|factory`, `update` (writes the inactive slot), `rollback`.
  Holding `u` at stage3 = factory U-Boot (recovery prompt; it can't boot the standard disk).
- **U-Boot env persists** (`saveenv` at `=>`): redundant 2 × 64 KiB at 0xf90000/0xfa0000; which copy loaded
  shows on the boot line and in `alpine state` (never stored); recovery `env default -a; saveenv` (`u-boot-port.md`).
- **Open:** no clip read of CS0 yet (`spi-upgrade.py clipcheck`).
- **Board quirks/features at a glance:** `board-notes.md`. Route A / stage3 keys: `uart-boot.md`;
  our U-Boot (checklist, env, recovery): `u-boot-port.md`; boot chain: `boot-chain-details.md`,
  `../../alpine-v2-boot-chain.md`.
- Console: tmux `serial-dmc12`, tio on the FTDI `B0016Y5Q` (by-id path) at **115200 8N1**,
  confirmed from a readable boot. Captures go to `serial-*.txt` (git-ignored, may
  hold env/keys). The AS7760's console is cabled to **DMC-12 port 48**: read-only
  use only, and ask the AS7760 session first.
- Power: lab plug 2, `lab-power 2 …`. Plug 1 is the CS8210 (the other session's); don't touch it from here.
- Into a U-Boot: ours (`=>`): power-cycle and press a key at its countdown. Factory (`ALPINE_DB>`):
  `./stage3keys.py --plug 2 --key u` (stage3 `u` escape). Never `saveenv`/`env default` at the factory
  prompt (BOOT_APP reroute, `board-notes.md`). Commands go through `./console.py`.
- **Our U-Boot's env from Linux:** `dmc12-uboot-env print|set` (`boards/dmc12/uboot-env`; only the
  env window is writable in the Linux DT); `fw_printenv` for reading.
- Recovery ladder: `spi-recovery.md` (A/B in SPI, CS1 older al-boot, UART XMODEM, clip). Full images in
  `dumps/u01/`; the SSD is removable.
- **Debian hosts** (not NixOS): our U-Boot from Linux + kernel debs + kexec trial, `debian.md` (drafts, 2026-12-20).
- Reference: units and versions `units.md` (serials in `units-private.txt`, ignored); images
  `ai-re-images` / `images.jsonl`; K2 uC + factory U-Boot internals `k2-uc.md`, vendor commands
  `uboot-vendor-commands.md`, factory hardware tooling `vendor-tooling.md`. Earlier Status text: `HISTORY.md`.
- Research (`research-open-items.md`): CS1 is picked by the K2 uC; CPLD = MachXO3 configured over
  I2C 4-0x10 (readback needs the owner's OK); uC firmware unreachable without SWD; TPM is SPI-only.
  TPM 2.0 works on SPI SS2 (2026-11-16). CPLD read back + decoded (`cpld.md`). Open: photos of the K2 card (flash/uC/headers).

## Identity
- Board EEPROM (ONIE TLV, 24c02 @ I2C 7-0051): **Accton / Edgecore**,
  `DMC-12-48R-AS0`, part `FU2AOS481000A`, label R02E, platform
  `K2C-AB-T2_DMC-12-48R-AS0`, ONIE V1.0.0.1, diag V1.0.3.0, made 2020-09-10.
  Serial, MAC and service tag are only in `inventory/u01/board-eeprom-private.txt`.
- I2C (factory kernel): SPD 24c64 @0-0057, pca9548 @0-0070, ds1339 RTC @2-0068,
  TPM `tpm_i2c_infineon` @3-0020, pca9546 @4-0071, lm75 @5-004a, tmp75
  @7-0048/49, board EEPROM 24c02 @7-0051. Board CPLD at bus 4 / 0x68 (raw, no driver).
  The live DT also has a SPI TPM (`infineon,slb9670`), sp805 watchdog, pl061 GPIO, gpio-leds.
- Board config `DMC-12 190520a alpine_v2_k2c_ab (rc mode + sata)`. DT model
  `DMC-12 Alpine V2 K2C-AB (RC + SATA)`. SoC: Annapurna Labs Alpine V2,
  4× Cortex-A57 (MIDR 0x411fd073), 4 GiB DDR (SPD at I2C 0x57).
- PCI (U-Boot): 1c36:0001 eth, 1c36:0022 ×2 (crypto, mass storage),
  1c36:0031 AHCI, behind PCIE_0 12d8:400c bridge. 48 ports = 12× CP2108 quad
  UART on USB hubs (`ttyUSB0…47`).
- CPLD (I2C 4/0x68, read-only SMBus reads, `inventory/u01/cpld-regs.txt`): version 0x88,
  fan PWM reg 0x50 = 0x2a (step 41 ≈ 68%, U-Boot's `fan_speed_70`), fans 1–3 = 0x57
  (≈ 8700 RPM at the old tool's ×100 scale), WDT flag 0x2a = 0x01, LED 0x17 = 0x20.
- PCI (Linux): al_eth, 2× al-ssm, AHCI, and a Pericom 12d8:400c bridge to OHCI ×2 + EHCI
  (12d8:400e/400f) feeding the USB hubs. USB tree: `inventory/u01/usb-tree.txt`.
- uC on the SoC card: bootloader 1.13, app 1.35.0. Secure state **NOT-SECURE**,
  recovery disabled, nitro mode disabled, physical-presence 0. Watchdog enabled
  (10 s, reset count 0). It didn't fire after minutes in U-Boot or the
  rdinit shell.
- Interrupting autoboot prints `TPM: u-boot interrupted, extending TPM PCRs!`
  (affects that boot only).

## This unit vs the first iteration (2026-11-15, offline from the SSD image)
- **A deployed fleet unit, not new-in-box.** sda1 has operator config dated Feb 2022:
  hostname, hosts, ntp, `ser2net.conf`, `users/`, `passwd`/`shadow` (changed
  2022-02-09), ssh. Not reproduced here (private). The first iteration's notes describe
  sealed liquidation units. Its env is **stock** (`bootcmd=run dmc12_bootdisk`); the
  first unit's had been rewritten to load `/boot.scr`.
- **Older OS than the one ported.** It boots `/boot/primary` = OS **1.0.457.0**
  (Mar 2020) + kernel 1.0.99.0. `/boot/secondary` is **empty**. sda1's root `/`
  (boot fallback 3) holds a newer **1.0.526.0** (Jul 2020) + kernel 1.0.101.0 that never
  boots while primary is good. The old module's fan floor (step 9 ≈ 2000 RPM, "AS0")
  and `setphyspeed -q` exist only in 1.0.526, so the first unit ran ≥1.0.526.
  1.0.526 adds nftables, sysctl and the factory tools `changemac`, `eepromer`, `fru_gen_bin`.
  It changes `fancontrol`, `setphyspeed`, `interruptmon`, `updbootenv`, `show`, `envmon` and `bindserial`.
- **Two SPI NOR chips** (live DT: dw-apb-ssi CS0/CS1). CS0 = mtd0 = booted DMC-12
  al-boot 2.60.4. CS1 = mtd1 = generic Annapurna al-boot 2.44 (Jul 2018). Unknown
  whether the first unit had the same.
- **Power:** CPLD reg 0x11 = 0x17 → PSU2 detected, **PSU1 not detected**, 12 V
  pass-through not detected. It could just be one PSU cabled; check physically.
- **Hardware otherwise matches** the old module: CPLD at bus 4 / 0x68 is version
  **0x88** (v7+, 64 PWM steps), the USB tree is 3× hub (05e3:0608) × 4 CP2108 = P1–P48 exactly as
  `serial-ports.rules` has it, and the sensors/EEPROM sit on the same buses (factory enumeration).
- Factory burn-in log on sda1 (`/dmc12_diag_log`, serial matches the EEPROM):
  **port 30 failed one serial loopback run**, then passed two reruns (48/48).
  Treat port 30 as suspect if it misbehaves.
- sda2 (14.8 GiB) is empty apart from `lost+found` and flags "needs journal recovery".

## Versions
| part | version |
| --- | --- |
| stage2 / stage3 | `stage2_loader_k2 v2.60.3` / 2.60.4 (b9e30ac, Apr 1 2019) |
| U-Boot | `2015.07-alpine_db-2.60.4-00030-g1e9d506-HAL-00010-g3eb5ee1` |
| U-Boot env | `DMC-12_UBOOTENV 1.0.81.0@edf7fb1b…` |
| kernel uImage | `DMC-12_Kernel 1.0.99.0@5ed0fb00b` (4.19.32-al-linux-v10.2.0) |
| OS initramfs | `DMC-12_OS 1.0.457.0@5035ece96ca` |

## Interfaces and storage
- Mgmt: al_eth `eth0`, RGMII at 1 Gb/s. SFP not connected. DHCP in the rdinit shell
  gave 10.60.2.10; U-Boot's `bootp` (with vendor class) got 10.60.30.12 instead.
- SPI NOR MX25U12835F, 16 MiB (`mtd0`). Flash TOC from `flash_contents_toc_print`: A/B
  stg2, dt, stg3, apcea(+cfg), uboot, uboot-script, ipxe, bootapp(+cfg),
  eeprom ×2 at 0xfc0000/0xfc1000, env 0xfd0000, redundant env 0xfe0000.
- `mtd1`: a second 16 MiB SPI image. Almost every TOC region differs from mtd0,
  and it holds generic al-boot 2.44 (Jul 2018), U-Boot `2.44-13429-g55b29e4`, no
  DMC-12 env strings. Role unconfirmed (second chip, maybe factory/recovery).
- SSD: KINGSTON RBUSNS4180S332GJ (rev SBFK), 62533296 × 512 B. ATA security
  supported, not enabled, **not frozen**. `sda1` (15.0 GiB, ext4:
  `/boot/{primary,secondary}`, `recoverymode` flag) and `sda2` (14.8 GiB). Boot
  tries primary, then secondary, then `/`.
- U-Boot env: `uboot-printenv-private.txt` (git-ignored). Interesting vars: `bootcmd=run dmc12_bootdisk`,
  `bootdelay=5`, `$bootargsextra` hook, fan presets via CPLD (I2C bus 4, 0x68).

## Dumps (`dumps/u01/`, git-ignored; zstd per the runbook)
`dumps/u01/manifest.jsonl` + `dumps/u01/SHA256SUMS` hold raw and `.zst` hashes.
- `mtd0.bin` sha256 `b66dbca586b8189a4ea0e2241d7a07642223154ea6466d7570e384c6f4462b39`
- `mtd1.bin` sha256 `9c3a95563313cdc4ae9c9840e2f1b75cfe5ffdeec2aa7052cd61c0f860178705`
- `sda.img` sha256 `46dac8f9585ee113c13e250317f07e6724d1464c2ea8e2f479148d786feedffa`
  (32,017,047,552 B → 1.05 GB zstd)
- Also copied: `live.dtb` (+ `live.dts`), board EEPROM, SPD, each hash-checked
  against the box (`fetch_small.py`).

## Bring-up checklist (switch-porting-runbook.md, phases 0–1)
Phase 0
- [x] logged tmux/tio session, by-id path; [x] baud from a readable boot
- [x] paced input (`console.py`); [x] scripted power + power-cycle to U-Boot
- [ ] logic levels: the console is the external port on the user's cable; no internal header probed
- [x] fans with no OS: **full speed**. After reset the CPLD WDT flag 0x2a = 3 and the tachs read
  0x90/0x8f/0x8f (≈14.4k RPM) while PWM 0x50 = 0x09, i.e. the CPLD fails safe until software
  clears 0x2a. The bootcmd preamble then sets 70%.
- [x] network: mgmt on the lab LAN (DHCP); [x] recovery inventory (above; JTAG unknown)
- [x] dir 0700 + `.gitignore`
- Gate: met, except for the two open safety notes above.

Phase 1
- [x] clean cold boot: `serial-20261115-initial-boot.txt` (sha256 `9d8d47aa…`)
- [x] versions (table), board EEPROM; [ ] CPLD version, uC FRU
- [x] inventory: I2C (sysfs), PCI, USB tree, CPLD registers, live DTB
- [x] SSD identify (`hdparm -I`)
- [x] dumps: mtd0, mtd1, sda, all triple-hashed and zstd-verified
- [x] unpack offline: GPT, both ext4 (debugfs, read-only), all 4 uImages, both initramfs
- [~] secure boot: uC says NOT-SECURE; OTP unread

### 2026-11-23: Rust al_eth and Rust CPLD reset are the default; trial boots with auto-revert
- **Runs now:** system-26 (`jz6cgwn3`): Rust-enabled kernel, NIC driver `al_eth` version `0.2-rust` (`nix/packages/al-eth/rust`),
  Rust `dmc12_cpld_reset`. Rollback: system-25 (C drivers) in the boot menu. The vendor C al_eth tree stays in the repo
  (CS8210 modes, U-Boot HAL, unreached code retained) but nothing here loads it.
- **Proof:** guarded live swaps, then a 3 h soak on the release kernel: 0 % ping loss, 12/12 transfer checksums, TX
  939-944 Mbit/s with 0 retransmits, error counters 0, slab flat; promoted with `trial-boot promote`:
  [al-eth-rs-hw-20261123.txt](al-eth-rs-hw-20261123.txt), [soak-al-eth-rs-20261123.txt](soak-al-eth-rs-20261123.txt).
- **Trial boots:** `trial-boot` (one-shot generation, network verifier, CPLD watchdog backstop; reverts by itself):
  [trial-boot-20261123.txt](trial-boot-20261123.txt). Tools: [nic-swap.sh](nic-swap.sh), [net-guard.sh](net-guard.sh).
- **Cost on record:** the driver's kernel abstraction layer has about 155 unsafe blocks (7.3 and 7.4 have no Rust
  net_device/NAPI/skb/ethtool APIs); the hardware layer has none.

## Log (newest first)

### 2027-01-01: Debian host kernel 7.3.11

- Published `7.3.11-dmc12.1-1+dmc12` on [apt.owo.me](https://apt.owo.me/owo.sources).
  Fresh arm64 trixie APT verified the signed index and all five downloads.
  InRelease SHA256: `e84a16ff3fc605a4494cfb0763b580d961b9fde683c867cdc1e48712b780b41b`.
- Recovered the published `7.3.9-dmc12.3-3+dmc12` source in `a6f05aa8`.
  The native derivation matched the previous build log and all four archived
  kernel debs matched the signed archive. The x86 cross rebuild had identical
  tracking debs, file inventory, hooks and module code sections. Compiler
  names and embedded source paths differ across builders.
- The [host-only update](../../nix/packages/linux-alpine/debian-arm64.nix)
  uses sid `7.3.11-1` as a build reference, not a runtime source. Both Binder
  patches and all 4,487 module paths checked against signed Debian indexes.
  No lock bump: minimal, lean, trimmed, u01, AS7760 and AZ3048UP kernel
  derivations and AS5114/AS7772 system derivations stayed identical.
- [7.3.10](https://cdn.kernel.org/pub/linux/kernel/v7.x/ChangeLog-7.3.10)
  changes arm64 fixmap barriers and module veneers, ext4 recovery and
  write errors, IPv6 fragment reassembly and NFQUEUE cleanup.
  [7.3.11](https://cdn.kernel.org/pub/linux/kernel/v7.x/ChangeLog-7.3.11)
  disables br_netfilter in user namespaces and fixes tunnel offloads.
  ENA is not al_eth; the PCI, USB serial, JMicron AHCI and watchdog fixes
  did not target Alpine, CP210x or SP805. No hardware validation.
- `7.3.11-dmc12.1-1+dmc12`: eight slow tests, APT simulation and all
  4,287 Debian modular settings passed. Debian 12/13 and Ubuntu 24.04
  arm64 installed and reinstalled image and headers. Each DKMS probe
  loaded and unloaded in Cortex-A57 QEMU with trixie UFW IPv6 rules.
  Module signatures remain unenforced. No board has booted this build.
- Two [signed trixie upgrade tests](../../nix/packages/dmc12-kernel-debs/apt/README.md)
  from the published .3 preserved the previous image, initrd, boot script,
  DTB and both menu entries. The unpinned menu selected 7.3.11; the pinned
  menu kept .3. These were disposable containers, not board upgrades.

### 2026-12-26: trial boots check the desktop at 10.60.2.209

- sea420-desktop moved from 10.60.2.208, so `system.trialBoot.verify.hosts` follows. Not deployed here yet.
  Until it is, a trial finds no answer at the old address and reverts.
- The `10.60.2.208` defaults in this directory's scripts are unchanged: pass `--server`, or edit `ws=`/`SERVER`.

### 2026-12-20 — .3 package compatibility

- Published `7.3.9-dmc12.3-3+dmc12` and verified all five downloads.
  This keeps the kernel, modules and DTBs unchanged.
  Direct header hooks avoid the linux-base version floor. GCC 12/13 use
  the alignment fallback and reinstalls preserve DKMS 3.0 registrations.
- Arm64 Debian 12/13 and Ubuntu 24.04 built the DKMS probe. All three
  probes passed QEMU load/unload and UFW IPv6 tests. Signed trixie APT
  upgrades from .2 and .3 revision 2 kept the fallback. No board changes.

### 2026-12-20 — Debian .3 release and automatic selection

- Built `7.3.9-dmc12.3-2+dmc12` on dreamflasher. Only the release suffix
  and native compiler name differ in the kernel config from .2. Module
  inventory matched .2. [Packaging and tests](../../nix/packages/dmc12-kernel-debs/README.md).
- On isolated trixie arm64, the .2 headers skipped a registered DKMS probe.
  With the .3 image configured first, the .3 headers built it automatically.
  The menu selected .3 and the .2 image and initrd checksums stayed intact.
  Cortex-A57 QEMU passed module insertion/removal and the UFW IPv6 test.
  The modules remain unsigned.
- Published the signed feed and matched all five downloads from a fresh
  arm64 APT cache. Simulated upgrade from .1 tracking plus .2 installed
  selected four packages with zero removals.
- Cleared the board's boot pin and marked the versioned image/header pairs
  automatic. Tracking packages stay manual. Last observed after cleanup
  was default .2 with .1 fallback. The operator owns the .3 upgrade and reboot.

### 2026-12-20: live .2 trial on the Debian unit

- Installed only the versioned image and headers after pinning .1. The
  tracking packages and APT feed stayed on .1. Fallback image, initrd,
  DTB and boot script checksums were unchanged.
- After the successful trial, `dmc12-trial-boot promote` pinned .2.
  Verified the saved pin, menu default, .1 fallback and idle request.
  No second reboot. The pin overrides automatic newest-kernel selection.
- Serial showed CPLD reset after the SP805 shutdown warning, U-Boot
  clearing the request and arming the watchdog, then Linux booting .2.
  The verifier confirmed the IPv4 gateway and sshd at +41.55 s. The
  request sector was idle and CPLD register 0x28 was zero. No forced expiry.
- SSH worked over both families. UFW loaded both IPv6 matches. Loopback,
  IPv6 gateway, external IPv6 and IPv4 gateway each passed 3/3. All 48
  CP210x ports enumerated. Fan control, three temperature sensors and
  both MTD block devices returned. A C module built natively against .2.
- OpenIPMI started. DHCP and TFTP still failed as on .1. systemd logged
  a bpf-restrict-fs object load failure. Chrony corrected the 1209 s RTC
  offset at +130 s. The hardware clock itself remained fast.
- Local evidence under `~/Documents/Codex/dmc12-recovery-2026-12-20/kernel-7.3.9-dmc12.2/live/`:
  `serial.txt` (SHA256 prefix 090c2b6385a52da3), `live-checks.txt` (78b613bbcbc7922f).

### 2026-12-20: Debian arm64 module audit

- The deployed `7.3.9-dmc12.1` covered 216 of Debian 7.3.9-1's 4,487 loadable
  paths (146 files + 70 built-ins). [Host build and checks](../../nix/packages/dmc12-kernel-debs/README.md#checking-debian-module-coverage)
  for `7.3.9-dmc12.2` cover all 4,487 (4,416 + 71) and all 650 Debian
  built-ins (648 built in, FUSE and virtiofs modular). The package has
  4,420 modules including both board drivers. The minimal appliance kernel
  derivation stayed `2qfkdh65nzkfa62lsy0xdflg8b22r2rh` before and after.
- The extracted deb passed depmod with no unresolved symbols. Removing
  `xt_hl.ko` in a scratch copy failed the inventory check. APT simulation
  and a cross-built arm64 C module using the packaged headers passed.
  On QEMU Cortex-A57, 48 modules loaded, Landlock and BPF both appeared
  after fixing LSM quoting, and loopback passed 3/3 with trixie's UFW
  before6 rules and input policy DROP.
- The image package
  uses about 347 MiB installed. Modules lack individual signatures, as
  on .1, and QEMU logged an unsigned-module taint. GCC warned about an
  uninitialized read in the unrelated Myricom driver.

### 2026-12-20: Debian kernel upgrades

- UFW failed to load `before6.rules` on the original host kernel. The
  IPv6 input policy was DROP and even `::1` timed out. Both `-m rt` and
  `-m hl` failed in an isolated network namespace. Restoring loopback,
  neighbor discovery with hop limit 255 and return traffic at runtime
  restored loopback, the static gateway and external IPv6.
- The new host kernel adds `ip6t_rt` and `xt_hl` and uses a distinct
  `7.3.9-dmc12.1` release so the original remains selectable. The first
  APT simulation with only a package revision change would have replaced
  the original files in place.
- The initial trial helper 1.0.1 setup had no pin. Its menu generator selected
  7.3.10 over 7.3.9 in scratch tests, skipped a release without its DTB,
  honored a pin and fell back after initrd removal.
- [APT metapackages](../../nix/packages/dmc12-kernel-debs/README.md)
  and versioned image and headers installed as four new packages with no
  removals. Debian's `linux-libc-dev` stayed installed. The old image and
  initrd still matched their backups.
- The Debian unit now uses the [signed trixie arm64 feed](https://apt.owo.me/owo.sources).
  A clean APT client downloaded all five packages. The board authenticated
  the index and the metapackage install simulation proposed no changes.
- The default entry booted unattended. UFW loaded the IPv6 rules, both
  modules loaded and loopback, gateway and external IPv6 each passed 3/3.
  The tested route was static. SSH accepted IPv4 and IPv6 connections, all
  48 serial ports appeared and a C module built against the new headers.
  The previous shutdown still logged the watchdog warning. No expiry test.

### 2026-12-20: Debian boot from SPI

- The default bootflow scan skipped Debian's GPT root. A RAM boot with
  `bootflow scan -lb scsi0:1` reached Linux. The SPI build now tries that
  partition after the default scan returns.
- Both SPI chips were backed up. The factory loader accepted the new IPXE 0
  object, and readback matched the expected image and boot selector.
- After reset, the SPI build found the boot script and reached Linux 7.3.9.
  All 48 USB serial ports enumerated, the gateway answered, and SSH came up.
  The CPLD watchdog was disarmed on the normal boot. Linux emitted
  `watchdog0: watchdog did not stop!` during shutdown and reached the boot ROM
  afterward.
- The rebuilt image and headers installed on Debian. The rebuilt image booted
  from SPI and the installed headers compiled a minimal external arm64 C module.
  The optional `linux-libc-dev` stayed staged to preserve Debian's UAPI headers.
  UFW still reported IPv6 errors in `before6.rules` on both 7.3.9 builds.
- The [firmware pin](../../nix/packages/dmc12-firmware/default.nix) identifies
  the tested cross build. The factory environment was left alone. Keep serial
  access for recovery. No forced watchdog expiry was tested on this image.

### 2026-12-20: Debian hosts: Linux SPI flasher, kernel-deb installer, kexec trial (drafts)
- Reviewed a production Debian DMC-12 (64.71.168.163; vendor 4.19 kernel, factory U-Boot, CPLD 0x8a,
  SPI BOOT_MODE/IPXE/env window blank, CS0 writable from Linux). Findings + plan: [debian.md](debian.md).
- New, not yet run on hardware: `spi-upgrade-linux.py` (spi-upgrade.py through /dev/mtd0; fake-flash
  simulation passes), `debian/dmc12-kernel-install.sh`, the `dmc12-trial-boot` 1.0.0 deb
  (`nix/packages/dmc12-trial-boot`: boot.scr default + one-shot trials, kexec and kexec-uboot rehearsals),
  kernel debs on the new `linux-alpine` `host` variant.
- Open: unit id, VLAN attach on that host, console/hands for its first SPI boot, a Debian kernel config.

- Earlier entries through 2026-11-16: [HISTORY.md](HISTORY.md).
