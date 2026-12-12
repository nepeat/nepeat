# CS8210-32X

## Status (2026-11-30)

- **Runs:** U-Boot 2026.10 boots NixOS 27.05 (`78cc855`), Linux 7.3.6, generation 65 active and the SSD boot default. The kernel booted with generation 64. Generation 64 is the immediate rollback and 59 is the C++ fallback. Both power feeds are on. The switch cold-booted unattended on 2026-11-26 and either PSU alone carried traffic.
- **SONiC at boot** uses the Rust Teralynx libsai (`rust/sai`, default since H4). Cabling (2026-11-30): cages 1 <-> 2 and 3 <-> 17 use TE 2459398-1 400G CR8 DACs. Cages 31 <-> 32 use a Mellanox CAB-Q400-P1M DAC. All three loops are isolated from the house. CONFIG_DB = the Nix
  base: those six ports 1x400G RS FEC, far ends in Vrf-a/b/c with /31s, 26 ports down ([sonic.md](sonic.md) "Running it").
  **All three loops are up at 400G with RS FEC and passed routed pings.** Cold boot and sustained traffic with the new DACs are untested.
- **Cages:** `cs8210-optics` (`rust/cs8210`) is the one owner of the I2C FPGA: declared cages (= admin-up ports) out of
  reset and brought up (CMIS app select 4x100G -> 400G-DR4), all others held in reset; xcvrd and `show interfaces
  transceiver` through its socket; `switch_optic_*` metrics ([sonic.md](sonic.md) "Optics", [optics](evidence/optics-20261125.txt)).
- **LEDs:** system LED green (`cs8210-leds monitor`); port LEDs: LED 1 of 4 magenta on every linked cage from libifcs' own LED
  stream (it sets it up at node create, V), health on LEDs 2-4 proposed (I; sonic.md "LEDs"); fan tray LEDs by fand; `cs8210-leds test|walk` for a human ([leds](evidence/leds-20261125.txt)). Also: fand (no failsafe phase at boot
  since 2026-11-26), PSU telemetry (`cs8210-psu`, `switch_psu_*`), Credo die temperatures, board RTC from the initrd,
  node exporter :9100 (job `cs8210-32x`), [MACsec](macsec.md) (vendor stack hardware-tested, SONiC runner tested offline), sFlow.
- **Reach:** `sudo ssh root@10.60.2.190` (enp0s1). Console: DMC-12 P1 via consoled, `sudo ssh -t console@10.60.2.10 watch cs8210`
  (read-only) / `… cs8210` (attach, `^] w` takes write). **Power: two feeds**, PSU1 = NetBotz 250 outlet `cs8210-psu1`, PSU2 =
  lab plug 1; `direnv exec . lab-power cs8210 status|cycle` from ai_re/ (both; never target 2 = DMC-12), a cut only after
  `systemctl poweroff` printed `reboot: Power down`. The NetBotz outlet's configured normal state is Off (`lab-power cs8210-psu1
  normal-state on|off`); PSUs in [board-control.md](board-control.md) "PSUs" (total draw = sum of both Pin, ~690 W idle).
- **Recover:** `systemctl stop sonic.target`; system-47 from the U-Boot menu (before cs8210-optics: its guard refuses syncd
  with these cages populated); dead I2C FPGA (`/run/cs8210-qsfp.dead`): power cycle. For the vendor U-Boot prompt, send `u` from stage2's banner, then `123<Enter>`
  within 3 s, then ONIE (`run onie_bootcmd`, RAM only) or **Route R** ([uart-recovery.md](uart-recovery.md), [boot-chain.md](boot-chain.md)).
- **Open:** **three fan modules with a dead rotor** (FAN5 rear, FAN6 front, FAN12 rear; LED solid red, still following the
  zone duty): 3 failed rotors <= 4, fand degraded on its curve (~52 %, ASIC ~63 C); replace them, then `fand release`
  the slot if it was swapped while off ([board-control.md](board-control.md) "Fan CPLD register map"); `lab-power cs8210 cycle` once failed with
  NetBotz "E101: Command Not Found" (not reproduced; lab-power now resends once on E101); port LEDs 2-4 (slot codes and colours unknown, I; all LED registers proven R/W at H2 and restored, V; partial panel results in [led-panel-checklist.md](led-panel-checklist.md); H1 read LED_CFG = 0x805: libifcs' LEARN_MSG-based read-modify-write left no junk in bits 4-10, V); bgpcfgd needs a Loopback0 for default-VRF peers; FRR needs the affected BGP peers recreated on a PortChannel move ([hardware-verified procedure](sonic.md#running-it)); al_eth refcount WARN at power-off; our U-Boot items ([u-boot-port.md](u-boot-port.md)); publishing `ifcs_api.h` (owner); SAI gaps
  ([sai-features.md](sai-features.md)); [SONiC MACsec wire and MKA tests](macsec.md#sonic-on-the-rust-sai-2026-11-30); CRM panels empty; learn-wedge watch (L0s off, [learn-wedge.md](learn-wedge.md)).

## Identity

- Celestica CS8210-32X, codename Briggs (SSD device tree + diag package). Chassis S/N `C8210F2B02211113T0029` (label photo).
- EEPROM (switch board, 0x56 behind 0x70:2 -> 0x74:0 -> 0x71:7): CS8210-32X-UN-00, P/N R3181-F9003-01, rev R0B-2,
  mfg 2021-04-28 (TH), base MAC 0C:48:C6:7A:55:CE (4 MACs; the ASIC/SONiC MAC is 0e:48:c6:7a:55:ce), BoardSN R3181-G0001-02TH0321110078.
- CPU card: Annapurna Alpine v3, 16x Cortex-A72 (`0x41/0xd08`), 8 GB DDR (2 x 4 GB, SPD at 0x52).
- Switch: Teralynx 7 (IVM77700, PCI `1d98:1b58` rev 0x10); ports 1-16 through Credo CMS50216 MACsec PHYs (MDIO FPGA
  `1d0f:ec30`), 17-32 straight to the cages; cage I2C/sideband through the I2C FPGA `1d0f:8571` ([fpga/](fpga/README.md)).
- Factory boot chain: AL stage2/3 v3.65.1 -> U-Boot 2018.05-alpine_db-v3.65.1.015 -> ONIE 2017.11.015 (FIT at SPI 0x410000).
  CPLDs: system 0x15, SWLED 2, MACLED 1, fan 3/3. Every programmable part and its copy: [inventory.md](inventory.md).
- SSD: WD Ultrastar DC SA210 120 GB M.2 SATA, model `HBS3A1912A4M4B1`, S/N `A069BCC5`, P/N `0TS1653`, FW `M6102100`,
  120,034,123,776 bytes; imaged 2026-10-17 over a USB adapter (now holds NixOS).
- Console port: 115200 8N1, no flow control (confirmed 2026-11-09); pinout and levels not measured by the agent.
- Not physically inspected by the agent (chip markings, NAND/eMMC population): see HISTORY.md 2026-11-09.

## Standing notes

**Hazards and dead ends** (details in [HISTORY.md](HISTORY.md) under the entry named):
- Mainline panics (SError) on an unanswered MMIO read: unimplemented PBS registers through `/dev/mem` (done twice, power
  cycle each; 2026-11-09 (late) "Mistakes"), or a BAR with memory decode off (both FPGAs leave U-Boot so; (latest+1)).
  `cs8210-pcie-errors` (DWC AMBA error response off) makes such reads return all-ones; keep it ahead of any PCIe user ((i)).
- A dead I2C FPGA stalls the whole SoC on every access (trigger unknown; PCIe remove/rescan not tried). Only
  `cs8210-optics` touches it (it holds `/run/lock/cs8210-qsfp.lock`, checks the root port, marks it dead); never map its
  BAR from another tool ([sai-hw-fpga-stall-20261116.txt](sai-hw-fpga-stall-20261116.txt)).
- **House network:** on 2026-11-11 a CPU 0 soft lockup on an SDK restart under load (round-2 ipd patches, since removed)
  knocked out the Unifi Aggregation <-> UDM link ((z)). The front ports are cabled only as the loops 1 <-> 2, 31 <-> 32,
  3 <-> 17 (cs8210-optics holds every other cage in reset, the guard refuses syncd if one holds a module); before
  any cable to the house again do the (z) checklist (lockup found, forwarding at SDK init/teardown guarded, a topology
  that cannot loop). The vendor `-s` single-L2 mode and a Linux bridge over hardware-bridged fpp ports would loop ((ab)).
- `asic_reset` (sys CPLD 0x03 bit 5) is a pulse and cannot hold the ASIC in reset; it was the one correlate of the
  2026-11-10 SError (opt-in now). PMBus OPERATION-off on the ASIC/MACsec rails not attempted (sequencing risk) ((g), (i)).
- Vendor `otp` has password-gated irreversible subcommands: only ever `otp show direct|shadow` (2026-11-15).
- Stage3 console keys must be queued from stage2's banner; sent after `Executing next` they arrive too late (2026-11-15).
- `modprobe` after `switch-to-configuration switch` loads the booted generation's module: insmod by path or reboot.
  `pkill -f` matched and killed my own ssh twice ((c)). A scripted rewrite once truncated this file ((z) note).
- ONIE: its dropbear accepts root without a key (check `uname -r` before running NixOS scripts); no `/sbin` in a
  non-interactive PATH; `fw_setenv` needs `-f`. U-Boot `dhcp` overwrites `serverip`; `bootm` cannot boot mainline
  (Image > `CONFIG_SYS_BOOTM_LEN`) (2026-11-09 (late)).
- TPM works (DT mux on PBS52/54). The aux SPI flash behind the same mux still reads all ones in every mode/speed tried.
  Ruled out for the aux bus before the mux fix: interrupted autoboot, `scsi init`, `booti` vs `bootm`, probe timing, pin
  mux (2026-11-09 (late), (latest)).
- libifcs's learn thread wedges on an all-ones ring index ((n), (o), (y)): vendor stack (overcommit 0) a failed 32 GiB
  malloc, a spin and a log flood (watchdog + logtrim); SONiC (redis sets vm.overcommit_memory = 1) a 32 GiB memset that
  took the box's memory in seconds (2026-11-16). Since: libsai's learn-ring guard, MemoryMax on syncd and cs8210-switch,
  both watchdogs ([learn-wedge.md](learn-wedge.md)).
- Vendor stack only: ASIC traps unicast to the CPU only for SDK-programmed MACs ((t)); `double_CRC` must be off in
  MACsec bypass ((x)).

**Fans** (user request 2026-11-09: keep them quiet). Chassis labels: FAN1..7 = bottom slots 1..7, FAN8..14 = top slots
1..7 (silkscreen, confirmed by pulls). fand holds PWM 127 (~50 %, ~17k rpm) until the hottest LM75 passes 40 C or the ASIC
die 70 C, full speed at 55 / 95 C. A stalled rotor first gets a short temperature-guarded "calm restart" (all fans low
together, then up); one that stays dead is given up (solid red, its module keeps the zone duty, remembered across
reboots); the zones stay on their curve (degraded) and only sensor loss, critical temperature or more than 4 failed
rotors force full speed. Tray LEDs: green ok, blinking red =
fand handling it, solid red = failed or absent ([board-control.md](board-control.md) "Fan CPLD register map").
A stop forces full speed and re-arms the fan watchdog.
`fand status`, `fand set 80% --for 10m`; `cs8210-fan status|set|quiet|max|watchdog` when no daemon runs;
`hardware.cs8210.fan.controller = "python"` is the old fallback. Code: `nix/nixos/module/cs8210/{fan-control,tools}`.
Tach x150 (vendor driver and fans.yaml). **Still loud from power-on until NixOS userspace (~40 s):** the
vendor U-Boot never touches the fans; untried U-Boot recipe `i2c dev 3; i2c mw 0x74 0.0 0x04` (top; `0x08` = bottom,
but vendor-uboot.md item 12 has U-Boot's labels the other way round), then `i2c mw 0x66 0x0c 0x18` and
`i2c mw 0x66 0x22 0x7f` ... `0x82`.

**External PCIe INTx** is not delivered on mainline (Annapurna IOFIC has no driver; same on the DMC-12). The ASIC uses
MSI-X (ipd: 8 vectors), so only the FPGAs' AER/INTx is lost: a dead FPGA leaves nothing in the kernel log.

Config: `nepeat/nix` flake output `cs8210` (`nix/nixos/machine/cs8210`, `nix/nixos/module/cs8210`) plus the shared
`ai_re/nix` (sai-teralynx, `boards/cs8210`, `switch/sonic`). The vendor userland lives only on the box
(`/var/lib/cs8210-sdk/root`); the factory DIAGOS exists only as the 2026-10-17 SSD image.
Topic files: [sonic.md](sonic.md), [sai-features.md](sai-features.md), [sai-oracle.md](sai-oracle.md),
[sai-qemu.md](sai-qemu.md), [macsec.md](macsec.md), [macsec-400g.md](macsec-400g.md), [boot-chain.md](boot-chain.md),
[vendor-uboot.md](vendor-uboot.md), [u-boot-port.md](u-boot-port.md), [uart-recovery.md](uart-recovery.md), [inventory.md](inventory.md),
[cpld-diff.md](cpld-diff.md), [fib-capacity.md](fib-capacity.md), [switchd/DESIGN.md](switchd/DESIGN.md), [fpga/](fpga/README.md);
earlier offline work: [ssd-analysis.md](ssd-analysis.md), [kernel-review.md](kernel-review.md),
[offline-research.md](offline-research.md), [board-control.md](board-control.md), [bringup/](bringup/README.md),
[review triage](reviews/2026-10-17-triage.md); superseded: [loopback-plan.md](loopback-plan.md).

## Next useful work

1. U-Boot fan control before Linux starts is still optional. The stage3 install and Linux AVS already passed cold and warm boots. [Slot A verification](spi-upgrade-slotA-20261117.txt)
2. Aux SPI flash gating (the i2cfpga flash reads all ones on mainline); what CPLD v15/v2 changed ([cpld-diff.md](cpld-diff.md)).
3. Credo slice temperatures and the ASC10 voltage/temperature monitors; optics as a fand input (owner: fan policy).
4. Populate `/var/lib/cs8210-sdk/root` reproducibly (from the `onie` MTD on the box) instead of by hand.
5. Trace the ASIC software override codes for individual lamp colours. In normal 4×100G stream mode, [cage 31 lamps 1–4 follow subports 1–4](led-panel-checklist.md#cage-31-breakout-in-stream-mode-2026-11-30). A kernel driver for the MDIO FPGA is also open.

## artifacts

- `images/ssd-2026-10-17.img.zst`: full-device image, 1,677,810,900 bytes
  compressed from 120,034,123,776 bytes (98.6% smaller).
- `evidence/`: acquisition metadata, partition table, SMART output, verification.
- `photos/`: original HEIF label photos and converted PNGs.
- `analysis/extracted/`: 856 selected firmware, SDK, diagnostic and identity
  files, 268,351,514 bytes logical size; hashed in `evidence/extracted-manifest.json`.
- `analysis/celestica_cs8210-r0.dts`: decompiled board device tree.
- Temporary raw analysis image was removed after inspection. All mounts and loop
  devices were released; only the zstd full-disk image is retained.
- `scripts/acquire.py`, `scripts/verify.py`: acquisition and verification methods.

Binary images, photos, and raw evidence are local-only and ignored by git. They
can contain device configuration or secrets. Summarized findings belong here.

## log

### 2026-11-30 — SONiC MACsec on the Credo PHY, offline

- The opt-in Rust SAI runner passed shared-slice creation, rekey, independent teardown and restart recovery with the fake PHY. The deployed profile still has SONiC MACsec off. The 3↔17 wire capture and 1↔2 MKA/rekey remain on the bench checklist. [MACsec tests and limits](macsec.md#sonic-on-the-rust-sai-2026-11-30)

### 2026-11-30 — offline LED register map and firmware decode

- Matched the board SKU, lane map and H1 register table for 30 cages, including 31 and 32. The shared groups on cages 17 and 25 still need an LED-table assignment. The independent cage 3 colour-mask replay passed against simulated registers, including restoration after an injected failure. [Register map and replay](led-panel-checklist.md#offline-register-map)
- Decoded all 623 configuration frames from each archived LED v1 controller image. Both embedded frame CRCs matched. The installed SW LED controller reports v2. A trace from ASIC stream inputs to lamp outputs remains open. [Decoder and frame hashes](cpld-diff.md#led-controller-configuration-frames)

### 2026-11-30 — 4×100G breakout on the 31↔32 DAC

- All four 100G pairs linked with KP FEC. Each single-subport shutdown on cage 31 extinguished the matching lamp (1–4) and dropped just the same-numbered peer on cage 32. All four pairs recovered after each re-enable. The final all-up observation was four solid yellow lamps. [Observer table](led-panel-checklist.md#cage-31-breakout-in-stream-mode-2026-11-30)
- Restored the normal SONiC profile. All six ports linked at 400G with KP FEC, and all three loops passed 3/3 routed jumbo pings. [Readbacks and traffic](evidence/panel-20261130.txt)

### 2026-11-30 — cage 3 LED panel replay

- The observer reported only LED 1 purple during the slot 0 walk. At codes 2 and 3 it stayed steady purple while linked. All eight slots driven together at codes 1, 2 and 3 also left only LED 1 steady purple. The CPLD blue test lit cages 1–16, with only LED 1 blue on cage 3. Each ASIC restore matched all six baseline words. Both CPLDs returned to stream mode and each DAC loop passed 3/3 pings. The [panel checklist](led-panel-checklist.md) records the observed lamps and the [transcripts](evidence/panel-20261130.txt) record the register readbacks.
- In the repeat colour pass on cage 3, all four lamps lit white, red, green and blue. The earlier single-lamp blue observation did not repeat. Cage 17 matched cage 3 in normal mode at 400G. A 500/500 jumbo ping across 3↔17 left the panel purple. In a faster packet-size comparison, the IP2ME policer counted 327 red drops, matching the 327 missing jumbo replies.

### 2026-11-30 — fibre checks and DAC replacements

- At 21:21 PST both ports were admin up at 400G with RS FEC and oper down. Both modules reported Ready and all data paths Activated. The Rx CDR loss-of-lock mask (page 11h, byte 148) read `0x06` twice, three seconds apart, at both ends (lanes 2 and 3). The second Rx readings for lanes 1–4 were −6.79 / −6.20 / −8.50 / −2.58 dBm at cage 1 and −4.40 / −5.76 / −6.53 / −3.06 dBm at cage 2. Cage 3↔17 remained up.
- At 21:23 PST the module serials had traded cages. G22077B0312 was now in cage 1, and G21444D0649 in cage 2. Both ports stayed down over two samples 12 s apart. Cage 1 reported no Rx CDR loss of lock. Cage 2 repeatedly reported lane 2 only (0x02, −7.49 then −7.44 dBm). Whether the jumper also changed at that point is unknown.
- At 21:26 PST both cages identified the replacement TE 2459398-1 DAC (serial 5E1CPKA2542158Q). Ethernet0 and Ethernet8 were oper up at 400G, RS FEC. Routed across the DAC, 12/12 pings reached 10.0.1.1 from Ethernet0 and 8/8 reverse 9,000-byte IPv4 pings with DF reached 10.0.1.0 from Vrf-a. The two-Credo loop is available for the MACsec tests.
- At 21:28 PST cages 31 and 32 both identified the Mellanox CAB-Q400-P1M (serial MEN11Q80008). Ethernet240 and Ethernet248 were up at 400G with RS FEC. Routed pings passed 12/12 forward and 8/8 reverse with 9,000-byte IPv4 packets and DF set. The 1↔2 and 3↔17 loops each returned 3/3 pings at the same check.

### 2026-11-30 — checklist handoff

- Confirmed the stage3 install against the [slot readback](spi-upgrade-slotA-20261117.txt) and the [cold-boot console](evidence/rust-h3/23-console-cold.txt). Removed the repeat install from the work list.
- Checked the two sides of the [SONiC MACsec integration](macsec.md#sonic-on-the-rust-sai-2026-11-30) offline. The AArch64 Rust SAI returns `NOT_SUPPORTED` for MACsec creation with the board profile's defaults. The separate fake Credo server passed static keys and MKA rekey. At handoff, the two paths had been tested separately.
- Dry-ran all eight code-1 slots on cage 3. The offline panel replay passed for cages 3 and 31, ran restoration after an injected test failure, and stopped at an incomplete baseline. The next [panel check](led-panel-checklist.md) needs an observer at cage 3.

### 2026-11-30 — offline SONiC review

- The optics daemon now records an FPGA failure detected during a request or a poll before returning to its socket loop. The simulator covers a failure during a module write and a failed marker write followed by a retry. All 56 platform tests passed, and the AArch64 platform package cross-built.
- The Credo loader and optics daemon now share one breakout-mode calculation. With the optics package held fixed, the Credo startup derivation stayed `0wpa22px…`, and the six allowed cages and their modes matched. Indexed duplicate detection in the shared SONiC port validator also produced the same evaluation-test derivation (`9pj19zdv…`, 11 negative cases).
- Teralynx counter polls now index the SAI and IFCS counter mappings. The strict replay passed all 1,047 C++ reference checks and matched all 3,766 IFCS call records byte for byte.
- The full AArch64 NixOS system cross-built to `29sapl3c…-nixos-system-cs8210-sd-card-27.05.20261127.78cc855`. Verification was offline.
- The shared Rust SAI now derives queue, priority-group and scheduler-group IDs from the layout used to create them. Dense attribute IDs use direct lookup. A native virtual-backend C API sweep of each port's queue and priority-group counts and lists took 0.284 → 0.011 ms for 32 ports and 4.496 → 0.046 ms for 128 ports (medians of 42 timed sweeps per version and port count, comparing the returned IDs). The 781 workspace tests passed, and the AArch64 Teralynx library cross-built.
- The strict Teralynx replay again matched all 1,047 reference checks and 3,766 IFCS call records. The mock-SDK VM verified the Rust library and shim in syncd and passed all 40 checks. The shared virtual-backend SONiC VM passed 87 checks, with three breakout checks inapplicable to its fixed port layout.
- Removed the unused G2 fallback and ACL mirror stand-in from the Rust SAI. The AArch64 library kept all 17 dynamic exports, and `nix store diff-closures` reported no differences. The emulated bundle passed the end-to-end and ABI tests. Removing either test binary or forcing the register test to exit unsuccessfully made verification fail.
- The Rust SAI control-plane, L3 and ACL VM tests now use the shared SONiC test definitions directly. All three VM derivation paths matched before and after the wrapper removal (evaluation only).

### 2026-11-28 — fan help fix, generation 65

- Live-activated the generation 64 sources with the help text in `cs8210-fan` quoted. Both help paths printed the commands literally. Fan control kept PID 832 and the same systemd invocation throughout activation and testing. Zero failed units, 3/3 pings across cages 3↔17. Generation 64 still has the unsafe help text.

### 2026-11-28 — switch flake update, generation 64

- Both ai_re systems pins moved from `d4f25a3e` to `78cc855f`, matching the CS8210 host flake. Built `nixosConfigurations.cs8210.config.system.build.toplevel`, installed it in the SSD boot menu, and rebooted. Booted and active closures both resolved to `99rchchk…`.
- After startup, zero failed units. Fan control, optics, syncd and orchagent were active. The Credo metrics collector retried successfully on its timer, as on generation 63. The routed 3↔17 DAC loop returned 100/100 pings. A follow-up sent eight ordinary pings and eight 9,000-byte IPv4 pings in reverse with DF set. All returned. Each port counted 16 more unicast packets in and out, with zero additional errors or discards.

### 2026-11-28 — offline follow-up

- Restored the Rust SAI C ABI driver replay against the H5 goldens. All nine scripts matched on x86-64
  and emulated AArch64 (385 records and 3,999 IFCS byte-trace lines on each). The [panel checklist](led-panel-checklist.md) still needs an observer.
- The H4 capture already verified BFD recovery on Ethernet ↔ PortChannel moves in both directions
  ([procedure](sonic.md#running-it)). No hardware run this round.

### 2026-11-27 (b) — H5: the C++ Teralynx SAI and the frozen frontend are deleted

- Every comparison with the C++ is a golden now (captured at H5-0 from the tree at f900ea0 / 767d9b0); `ai_re/nix/packages/sai-teralynx`
  removed (165 files, 71,324 lines incl. the frozen frontend; last in git at 767d9b0); option `saiImplementation` removed (the
  Rust package only); details: rust/sai/README.md "Parity", "Migration status". The parity harness now runs the Rust
  test_ifcs (`ifcs_e2e`): strict green vs golden, 1047 / 1047, 17 / 17 sections byte-equal, oracle 25 + 2 allowed.
  **Coverage loss:** its driver part (driver-scripts 01-09, 385 ops through the C++ `frontend_driver.cpp`) has no program
  any more (golden kept); owner to decide on a Rust runner. Kept in ifcs-oracle for the isai oracle: `sai_script.cpp`,
  `sai_smoke.cpp`, the C frame tools (isai's SAI 1.16 ABI).
- system-63 (m2dj0zxm…, drop-in x8a9hg10…, libsai sha256 1f78fd80…: vs system-62's 4b177bab… only the NOT_IMPLEMENTED log
  text differs; shim identical) deployed with `switch`, boot default, rebooted; system-59 (C++) in the boot menu
  ([01](evidence/rust-h5/01-build.txt)-[03](evidence/rust-h5/03-reboot.txt)).
- After the boot: 0 failed units, 3 <-> 17 up, guard GOT 1/1/1, ASIC 60 C ([04](evidence/rust-h5/04-base-check.txt)). The
  neighbor-name flake's checks: no `NEIGH_TABLE:inno_0_*`, no route via `inno_0_*`; neighsyncd and fpmsyncd start after
  the last rename (58.40 s < 58.71 / 58.89 s; `systemd`'s "Started" of fpmsyncd is its PortInitDone wrapper)
  ([05](evidence/rust-h5/05-flake-checks-1-2.txt)); with the H4 overlay (BGP + BFD on 3 <-> 17) 3x `restart sonic.target`:
  healthy in 59-72 s, the BGP-learned 10.66.2.0/24 in ASIC_DB each time, overlay removed, CONFIG_DB as before
  ([06](evidence/rust-h5/06-flake-check-3-restarts.txt), [07](evidence/rust-h5/07-final-check.txt)).

### 2026-11-27 (a) — H4: the Rust SAI is the CS8210 default

- `hardware.cs8210.sonic.saiImplementation` defaults to "rust" (`nix/nixos/module/cs8210/sonic`; "cpp" selectable until H5). system-62 (nxgr84rc…; drop-in 9c145w73…, libsai sha256 4b177bab…, H3's R1-fixed build; diff-closures vs system-61: source only) deployed with `switch`, boot default; system-59 (C++) stays in the U-Boot menu ([01](evidence/rust-h4/01-build.txt), [02](evidence/rust-h4/02-deploy-switch.txt)).
- One reboot: 0 failed units, syncd at 51 s, guard GOT 1/1/1, 3 <-> 17 up. H3's overlay cut to 3 <-> 17 ([box/overlay.json](evidence/rust-h4/box/overlay.json)): BGP + BFD 2/2, routes, LACP (selected in 3 s, BGP + BFD in 8 s), ACL +200 for 200 probes, flex QUEUE/RIF/ACL, CRM, CoPP, sFlow (85 samples, 1 in 100) all PASS; overlay removed, CONFIG_DB identical to the Nix base dump ([00-index](evidence/rust-h4/00-index.txt)). sFlow frames must be routed (into a blackhole or with no route: 0 samples).
- 25-min ring soak on 3 <-> 17 alone (new `SONIC_RING_LOOPS=1` in sonic-ring.sh): 366 / 386 Gbit/s per direction, 0 discards / errors / uncorrectable FEC, watchdog quiet, no learn-ring event, syncd RSS 243.5-245.7 MB, ASIC <= 62.3 C, restored and verified ([11](evidence/rust-h4/11-soak-seg-1.txt)).
- Fixed: ring-soak.sh stops only on learn-ring guard events (0x4860 / 0x4864 / 0x485c), refused im_mallocs and the watchdog; an all-ones read of another register (0x104) is counted and printed ([15](evidence/rust-h4/15-fix-a-ring-soak.txt)). The restarted Rust syncd read 0x104 as all-ones once at init (counted; also on C++ inits, H1).
- Not fixed: `systemctl stop sonic.target` + an immediate start. The target is After= its 40 units, so its stop job ends first (0.1 s, 19 unit stop jobs still queued) and the start cancels them: vrfmgrd / intfmgrd restarted, syncd / orchagent / bgpd did not. `sonic-nix reload` does the same (stop, flush + load CONFIG_DB, start), which explains its VRF race. Stopping the target together with its ConsistsOf units waits for all of them (5.3 s, nothing left) ([12](evidence/rust-h4/12-target-stopstart-cause.txt)). The fix belongs in the shared sonic-nix.py and would change the AS7772 / AS7760 systems, so it is only proposed ([13](evidence/rust-h4/13-fix-b-proposed.txt)).

### 2026-11-26 (j) — H3: SONiC on the Rust SAI like a production config

- system-61 (Rust drop-in 9c145w73…, libsai 4b177bab…) on the base CONFIG_DB plus a runtime overlay (BGP+BFD on both loops, LACP on 3<->17, ACL, flex counters, CRM, sFlow): every check equals the C++ (system-59), side by side; guard injection under syncd gives the same watchdog behaviour (x120: one syncd restart, no escalation) ([rust-h3/](evidence/rust-h3/00-index.txt)).
- Rust: syncd restart, kill -9, stop/start, two warm reboots (BGP at 64-66 s) and a cold cycle (BGP at 74/101 s) all recover; a 128-minute ring soak at ~380 Gbit/s had no watchdog trigger, no learn-ring event, flat RSS and ASIC <= 63 C. One counted all-ones read of 0x104 is seen on the C++ too.
- Rollback 61->59->61->59 clean; box back on system-59 (C++), boot default. H4 (Rust as default) waits for the coordinator.
- Found (not SAI): `sonic-nix reload` VRF race (intfmgrd binds Ethernet128 to Vrf-b before vrfmgrd re-creates it), bgpcfgd needs a Loopback0 for default-VRF peers, FRR keeps BFD on the old interface after the address moves to a PortChannel, al_eth refcount WARN at power-off, `stop sonic.target` + immediate start stops nothing, ring-soak.sh stops on non-learn all-ones reads (0x104); cage 32 degrading (lane 1 Rx ~-8.3 dBm, FEC errors under load, slow or absent link on both SAIs; DOWN after the final boot: owner to check fibre/module).

### 2026-11-26 (i) — H2: the feature matrix on the chip with the Rust SAI

- 37 adapted oracle scripts ([scripts/h2/](scripts/h2/); loops 31 &lt;-&gt; 32 primary, 3 &lt;-&gt; 17 variants) run on the box with SONiC stopped, Rust libsai vs the C++ libsai, the same Rust `sai-script` and `tl-frames` on both: statuses, values, frame results, diag lines and libifcs error lines compared per step ([04-feature-scripts.txt](evidence/rust-h2/04-feature-scripts.txt)).
- First pass: 17 PASS, 5 feature-PASS with a cleanup leak, 14 FAIL, 1 inconclusive. One root cause, **R1**: the Rust rim passed by-value IFCS key structs (route / FDB keys) with uninitialised padding, libifcs compares raw key bytes, so route / FDB delete and replace answered NOTFOUND on the chip (some SAI statuses 0 = leaked entries, others -7 / -17, next hops / RIFs / VLANs then BUSY). The mock compares fields, so offline parity missed it ([06-ifcs-key-padding.txt](evidence/rust-h2/06-ifcs-key-padding.txt)).
- Fix: byte-twin types in `ifcs-sys`, an ABI proof fixture (x86_64 + aarch64), a byte-level tap in the parity harness with a poison negative control; 0 unsafe blocks added ([12-offline-proof.txt](evidence/rust-h2/12-offline-proof.txt)). Re-run of the 20 affected scripts: **all 20 PASS**, so all 37 PASS; no route / FDB NOTFOUND, BUSY or -17 in 60 re-runs (30 Rust, 30 C++) ([13-feature-rerun.txt](evidence/rust-h2/13-feature-rerun.txt)). Deliberate non-differences: the /32 count with the prefix table full varies run to run on both libsais (hash placement); counters differ by a few frames of timing.
- Learn-ring guard injection (all-ones reads of 0x4860 / 0x4864 / 0x485c) on the Rust shim = the C shim: 15 journal lines byte-identical, `.prom` counters identical, VmSize flat ([03-guard-inject.txt](evidence/rust-h2/03-guard-inject.txt)). The watchdog's guard signal under SONiC on Rust is not re-proven (H3).
- LED registers (Rust libsai post-init list, 92 steps, owner not at the panel): all R/W; per-PIC words and the blink timer persist across libifcs deinit/init (only LED_CFG and the refresh registers are re-programmed at init); a blink time base exists (off after init); everything restored to R1 ([01-led-walk.txt](evidence/rust-h2/01-led-walk.txt)). What the LEDs show: pending, owner replay [led-panel-checklist.md](led-panel-checklist.md).
- Cage 32 (DR4, marginal lane 1): link missing or late in 13 of the 60 re-runs on either libsai; the verdicts use a pair where both sides had link. 3 &lt;-&gt; 17 had link in every run. [sai-features.md](sai-features.md) Rust column: `hw H2` rows.

### 2026-11-26 (h) — H1: the Rust SAI on the chip

- SONiC stopped, Credo alone: Rust libsai `sai-teralynx-smoke --sonic-is-stopped` SMOKE_OK (3<->17, 31<->32, `--recreate`), guard 1/1/1; IFCS trace equal to the C++ libsai's call for call (only live temperatures differ) ([rust-h1/12-trace-diff.txt](evidence/rust-h1/12-trace-diff.txt)).
- LED registers read (R1): LED_CFG 0x805, refresh 0x15e / 0x18eec2 enabled, blink timer off, SHIFT/COLOR masks 0xffffff, SWCTRL 0 on all 33 PICs, constant over link and admin changes; the predicted LED_CFG junk bits from libifcs' LEARN_MSG-based RMW are NOT present on the chip ([13-led-r1-table.txt](evidence/rust-h1/13-led-r1-table.txt)).
- `hardware.cs8210.sonic.saiImplementation` ("cpp" default; with FLAKE pinned the default toplevel drv is unchanged): system-60 = SONiC on the Rust libsai, ports up, ASIC_DB as on C++ (909 keys), then back to system-59 (C++). 31<->32 sometimes needs >60 s to link after an SDK restart (cage 32 lane 1).
- Open: the drop-in's tools need libstdc++ for libifcs outside syncd (fixed in the package, see rust/sai README); `sai_api_query` answers -5 vs the C++ -15 for API ids beyond the table (a listed deliberate difference); the guard's one all-ones read of 0x104 is seen only on C++ inits (counted only).

### 2026-11-26 (g) — SAI in Rust: the Teralynx backend at parity with the C++ on the mock (offline, not on the box)

- `rust/sai` has the CS8210's libsai in Rust (`sai-backend-teralynx` over the `ifcs` rim, `ifcs-sys` bindings
  generated at build, `elf-got`) and its shim (`ifcs-shim` + `ifcs-guard`): 44467af (scaffold), eb9a34c (every area).
- On the mock libifcs: sai-teralynx's `test_ifcs` 1047 / 1047 on the Rust libsai; parity harness strict green (IFCS
  calls of all 17 sections equal, driver scripts 376 / 376 ops, oracle scripts 25 / 27 equal + 2 allowed: the runner's
  genetlink name clash). The Rust shim is a drop-in for the C one (416-script differential, x86_64 + aarch64
  emulated; one deliberate fix: the guard's counters buffer). Per feature: [sai-features.md](sai-features.md) "Rust" column.
- Rust only: a board register list after every init and a read-only register watch (diag `regs`), for the LEDs.
  [sonic.md](sonic.md) "LEDs" corrected: libifcs sets up the LED stream itself; a linked cage lights LED 1.
- G5: IFCS header generator in Rust (`rust/sai/crates/ifcs-gen`), byte-equal to `gen_ifcs_api.py` on ishell 2.0.1
  (headers sha256 6353998884fc... / c7c75f397eca...), checked live by `rust/sai/nix/ifcs-headers.nix` until the C++
  package is deleted; nothing changes on the box.
- Nothing deployed: the box runs the C++ SAI. Next on the box: a smoke with SONiC stopped, then the hw:* scripts and
  SONiC on Rust. Details: [rust/sai README](../../../rust/sai/README.md) "Teralynx backend", "Parity".

### 2026-11-26 (f) — fans: given-up rotors keep running, state across reboots

- Owner policy: a module with one dead rotor is not stopped (half a module of airflow); fand `stall_recovery.given_up:
  follow` (CS8210 only; other boards keep `isolate`), no duty-0 isolation, given-up rotors persisted in
  /var/lib/fand/recovery.json (migrated from /run once). Live switch to system-59: zones from FAILSAFE back to degraded
  (3 failed rotors), LEDs solid red on FAN5 / FAN6 / FAN12; 5 min after: duty 52 %, ASIC 62.6 C, board zone 40.4 C.
  Caveat (subagent, owner's call): in a true failsafe the dead rotors are driven at 100 % again.
- Two of the three rotor losses came with a reboot; trace and a gentler start/stop proposal in board-control.md
  "Fans at reboot" (not built).

### 2026-11-26 (e) — B4: 5 reboots, 35-min line-rate soak on the two up loops

- 5 reboots (fand degraded policy): 0 failed units, no fand failsafe line, ASIC online in 5 s, 6/6 cages ready every time;
  3 <-> 17 + 31 <-> 32 up in 4 of 5 (31 <-> 32 lost lock once on cage 32's thin lane 1); 1 <-> 2 down throughout.
- A third fan module stalled at boot (FAN6 front) and no dip revives it: 3 isolated modules -> FAILSAFE 100 % (policy).
- Soak 35 min, SONIC_RING_LOOPS=2 (sonic-ring.sh now 3 or 2 loops): 386 / 367 Gb/s per direction, 0 port errors / discards,
  0 uncorrectable FEC (cage 32 lane 1 at -7.5 dBm gives 12e9 corrected codewords, the other ports 0.8-32e6), ASIC <= 55.9 C,
  modules <= 39 C, Credo <= 57 C, syncd RSS flat, watchdog / learn-ring guard 0; ring torn down, CONFIG_DB identical
  ([soak-20261126.txt](evidence/soak-20261126.txt)). First try stopped at once on fand reporting degraded as failsafe
  (metric fixed, system-58).

### 2026-11-26 (d) — fans: FAN12 rear rotor stall, a burnt-smell scare (false alarm), fan CPLD map

- Top fan 5 (FAN12) rear rotor read 0 rpm from the 10:38 boot; fand failsafe 100 %. ~11:10 the owner cut power for a burnt
  smell; it was a false alarm (warm electronics), both feeds back on, NetBotz normal state On.
- Hot-pulled and reinserted fan modules stay unpowered; fan CPLD map from the vendor driver in board-control.md; work open.

### 2026-11-26 (c) — power: NetBotz normal state On, PSU telemetry without the kernel driver, redundancy, cold cycle

- `lab-power <netbotz> normal-state on|off` (`nboutlet -ns`, read back; fake-ssh tests); cs8210-psu1 set On.
- `cs8210-psu monitor` reads the PSUs' PMBus itself (PAGE its only write) and feeds `switch_psu_*` and sonic_platform:
  PSU1 Vout 12.06 V (the generic pmbus driver's probe had it at exponent 0, 6176 V), no more -1 rpm / vcap entries.
  Total draw = sum of both Pin (~349 + 343 W idle; one PSU alone ~701 W in).
- Redundancy under traffic (20 pps ping on all three loops): PSU1 off, then PSU2 off, each ~37 s: box up, the dead PSU
  NOT OK in `show platform psustatus` and logged by cs8210-psu, 0 % loss, 0 port errors; both restored.
- Clean poweroff + `lab-power cs8210 cycle`: back unattended (ssh ~64 s), 0 failed units, all six cages ready, three loops
  up, fand without failsafe. 1 <-> 2 came up at ~10:09 after the owner replaced both modules (cat fur on the faces).
- lab-power's `power` reading for cs8210 not wired: neither feed meters, and the PSU Pin lives on the switch (metrics).
  Evidence: [power-20261126.txt](evidence/power-20261126.txt).

Earlier entries through 2026-11-26 (b) are in [HISTORY.md](HISTORY.md).
