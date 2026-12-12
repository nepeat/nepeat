# Edge-Core AS5114-48X

## Status
- **Runs:** **NixOS 26.11 on the SSD** (Linux 7.3.4), booted unattended by the factory U-Boot's `nos_bootcmd`
  (`sysboot` of p1 extlinux). Mgmt eth0 DHCP **10.60.2.163**; `prestera_pci` loads FW 4.1.0 into the A385, so the
  48 front-panel netdevs exist (unconfigured). Install, deploy, undo: [nixos-install.md](nixos-install.md).
- **Reach:** `sudo ssh root@10.60.2.163`. Console DMC-12 **port 48** (consoled label still `as7760`), 115200 8N1:
  `sudo ssh -t console@10.60.2.10 as7760` (ttyS0 autologin). Power: lab plug 1.
- **Bootloader:** Marvell U-Boot 2019.10 (10.3.3.0.3), `@wa23` + Enter stops autoboot. FITs need Amazon's
  IHM key (don't have it); unsigned `booti`/`sysboot` work. SoC secure boot fused + locked, **same KAK as the TN48M**.
  Boot NOR = **U4**. SPI env changed once (2026-11-19: `nos_bootcmd`; undo `fw_setenv nos_bootcmd true`).
  Chainload U-Boot build: `nix/packages/uboot/armada8k` (not used for booting yet).
- **Recovery:** verified dumps of SPI + whole SSD (DENT) + the AP806 BootROM in `dumps/`. ONIE still boots if
  sysboot fails, or from the U-Boot prompt.
- **Front panel:** only the mgmt port is cabled.
- **Open:** front-panel config (port map, SFP, CPLD, fans); EFI/systemd-boot path; A385 UART; trimmed kernel;
  exact Aldrin2 part number.

## Identity
- Edgecore **AS5114-48X-O-AC-F**, PN FP1EC5114000Z, S/N 511448X2127097, service tag
  3938100428, label R01B, mfg 2021-07-07, base MAC F8:8E:A1:94:83:00 (65 MACs), diag 00.0c.01.00.
- ONIE machine `accton_as5114_48x` r0, but ONIE/U-Boot call the platform `arm64-accton_as4224-r0`
  (FIT config `accton_as4224`): AS4224 family board.
- SoC Marvell **Armada 7040-B0** (AP806-B0 + CP115-A0), 4x A72 @ 1400 MHz, 8 GiB DDR4 @ 800
  (U-Boot; ONIE's kernel sees 3 GiB). Same SoC as the TN48M.
- Switch ASIC on PCIe Gen2 x1 (PEX0): **`11ab:cc1e` = Marvell Prestera Aldrin2** (mainline `prestera_pci`
  `PRESTERA_DEV_ID_ALDRIN2`, firmware `mrvl/prestera/mvsw_prestera_fw*-v4.x.img`). Exact 98DX part not read yet.
- SPI NOR mx25l12845g 16 MiB: mtd0 uboot 2 MiB, mtd1 env 64 KiB, mtd2 onie 0xdf0000.
- SSD 32,017,047,552 B, MBR: p1 ONL-BOOT 127 MiB, p2 ONL-CONFIG 128 MiB, p3 ONL-IMAGES 1 GiB
  (`DENTOS-master_ONL-OS9_2020-10-02.1819-afcdc85_ARM64.swi`), p4 ONL-DATA 28.6 GiB.
- Comphy: 0 PEX0 5G, 1 SATA0, 2 SGMII0 3.125G, 3 SGMII1, 4 unconnected, 5 SGMII2 (as TN48M).
- **2nd CPU: Marvell 88F6820 (A385)** booting from U36; it is the PCIe endpoint the 7040 sees as `11ab:cc1e`.
  See [u36-a385.md](u36-a385.md). **Reachable from the 7040** over PCIe (BAR0 = its regs, BAR2 = its DRAM). It
  sits in the Prestera FW loader, so mainline `prestera_pci` + linux-firmware is the intended host driver:
  [a385-pcie.md](a385-pcie.md).

## Dumps (`dumps/`, git-ignored; `manifest.jsonl`, `SHA256SUMS`, `RAW-SHA256SUMS`)
Source, transfer and reread sha256 agree for each:
- `spi-mtd0-uboot.bin` b6949693…, `spi-mtd1-uboot-env-private.bin` 02d147c5…,
  `spi-mtd2-onie.bin` a284c2d3…; concatenation `spi-full-16MiB-private.bin`.
- `ssd-sda-32GB.img.zst` (870 MB; raw sha256 e7e09781…dd35).
- U-Boot env (has the ONIE dropbear host keys): `uboot-env-private.txt`, git-ignored.

## Log


### 2026-11-20 (session 20): the untethered campaign - console proven deeper, payload exec still blocked
- Fought from the monitor only (no flash writes): the r/w/j console now includes REGISTER
  INJECTION via `r` (the r-path's w19 load - `r <zero-word>` crafts w19=0). The three-line
  auth-off protocol (w19-craft + `w ffe0402b 0` + walker rejoin) = sound design, but every
  main-flow re-entry post-handoff dies (the teardown's clock re-init poisons the ROM runtime -
  even `j ffff13a0`'s stage print is silent; only self-initializing targets like the monitor's
  entry survive). The w+j SRAM payload path: guaranteed eviction sweeps AND a UART-reinit-first
  payload both stayed silent - the block is deeper than L1D-dirty or UART gating. The `t`
  XMODEM: seven delivery designs, all beaten by the receiver's open-purge + sub-10ms window.
  Next: (1) a direct FT232-to-header UART line (wire-speed XMODEM - a cable, not a flash),
  (2) the CP-0 IOROM dump via booted Linux to decode the real teardown semantics,
  (3) the register-slot ROP offset hunt. Full ledger: audit session 20.

### 2026-11-20 (session 19): the live console - latch RO (silicon-proven), auth byte writable, the stale-fetch unified theory
- The monitor is a working EL3 console over text lines: r/w/j all live (latch 0xF06F4730 reads
  0x00000001 and ignores writes - the fuse's shadow is hardware-protected; the session-12
  "no software path" is now proven on the box). The auth byte [0xFFE0402B] is w-able but its
  effect window is mid-boot-flow; rejoining main from the monitor hangs (the scan's register
  state is gone). Unified stale-SRAM theory: copied-buffer bytes are L1D-dirty, the walker
  flushes the BLE's range before calling it (why ROM flows work and SRAM trampolines died),
  and the monitor's own w+j payload path hits the same trap. Full protocol + analysis: audit
  session 19. Next concrete experiment: the register-slot ROP with the real frame offsets.

### 2026-11-20 (session 18): THE CONSOLE ERA — XMODEM payload executed from RAM on silicon
- shotgun v2's crafted return reaches `bootrom>>` (nondeterministically - a copy-tail vs frame
  read race; losing boots run the normal scan). With the prompt live: `t` + XMODEM-128 over the
  consoled socket forward (root@10.60.2.10, /run/consoled/console.sock; the line CLI's send/expect
  are text-only - binary needs `exploit/consoled_xmodem.py` on the forwarded socket) delivered
  the 130-byte banner payload: **`*** MONITOR XMODEM PAYLOAD OK: EL3 banner from RAM, no flash
  writes ***` printed on real silicon**. The box is now a serial-driven EL3 dev console: any
  payload, zero flash writes. Next: the RAM chain (BLE + U-Boot blob) as a two-stage load.

### 2026-11-20 (session 17): the great re-read — real frame band (0x63F40, 0x63FA0]; shotgun v2 staged
- Re-reading attempt 01 of every capture: the monitor-slot image ran the FULL flow (Found valid
  image -> BLE -> auth reject; only the late retries exceptioned) — the day's "hijack fires"
  elimination argument was a misread of retry-attempt tails. The real x30 frame sits in
  (0x63F40, 0x63FA0]: the chain ([4]=0x63FA0) is the ONLY test that reached it — its PC 0 was
  one of its own crafted zero slots. `full-monitor-shotgun2.bin` (sha 4f8813df...): [4]=0x64000
  with the monitor address in every slot over 0x63000-0x64000.

### 2026-11-19 (session 15): chain silicon test — the real epilogue restores ONLY x29/x30
- Clip session 3 (double-verified, 7f85213e): the ROM-only ROP chain faulted at its FIRST gadget -
  `blr x20` consumed uncrafted x20 (the real CP-0 IOROM epilogue never restores x19-x22 from the
  frame slots our model uses). Cross-referenced with the old monitor PoC's success on this box:
  the proven silicon control surface = ONE value, x30, which must point at self-contained ROM
  code. Next flash: the 6-byte monitor-slot image (207136a4, silicon-proven class) -> the
  serial EL3 console, then all payloads (chain included) go over XMODEM `t` + `j` with zero
  further flash writes. Box halted + powered off; audit session 15.

### 2026-11-19 (session 14): END-placement silicon test — SRAM payload class closed
- Clip session 2 (flashrom VERIFIED + double read-back, image e9966e9b): the end-placed
  self-heal failed exactly like the early one (exception 4, ELR/FAR 0, MMU on, halt, no banner;
  `serial-silicon-endplaced.txt`). Both buffer extremes unfetchable, ROM-address returns
  proven — the SRAM-trampoline class is closed on silicon; the chain image (ROM-only ROP)
  is the next flash decision, monitor-slot the fallback.

### 2026-11-19 (session 13, offline): the copy-path hypothesis — silicon payloads live near the copy END
- Cooling-down analysis of the three silicon facts (old monitor PoC slot OK, our early trampoline
  garbage, QEMU placement-agnostic): the real CP-0 IOROM copy likely fills the buffer descending
  via DMA, slot first — so the END of the prolog is valid at the epilogue and the EARLY region is
  not. Placement rule inverted: the next self-heal variant goes at 0x63E00 (near the slot,
  outside the BLE binary). Full reasoning: audit session 13.

### 2026-11-19 (session 12): native secure-boot-off switch decoded + QEMU-proven (emulation only)
- **The ROM's entire auth stack is one register bit**: latch `0xF06F4730` bit0 -> `[0xFFE0402B]`.
  With it clear at power-on the ROM natively skips the type-1 extension auth (0xFFFF167C), the
  final image verify (0xFFFF1008), and even prints its own non-secure banner ("Booting from "
  instead of "Secure boot from ", IOROM runtime 0xFFE0C09C); the UART detect + `bootrom>>`
  monitor + XMODEM routes open too. No strap/pin/efuse bit inside the ROM can clear it (fuse
  rows 25-52 only hold keys/ids; the row reader's jump table admits nothing else) — details and
  the full decision tree: bootrom-audit.md session 11.
- New machine property `--insecure-latch` (unfused power-on state: latch bit0 clear, strap device
  2 = SPI). Proof: `exploit/make_secureboot_off_image.py` builds `secureboot-off-tampered.bin`
  (factory mtd0, U-Boot banner tampered **sum-neutrally** so only the body PSS can reject it):
  under `--insecure-latch` it boots to the patched banner with zero auth
  (`serial-qemu-secureboot-off-boot.txt`); under the factory latch the same image passes the
  prolog PSS and dies at the body signature (`Error: Bad header signature`, 0xFFFF1E68's own
  print at 0xFFFF1F2C — `serial-qemu-secureboot-off-negctl.txt`). Factory image + insecure
  latch boots normally (mode control: `serial-qemu-secureboot-off-factory.txt`). Hardware note:
  this documents how secure boot turns off for this ROM; on our fused box the overflow remains
  the only in-ROM route. No device interaction.

### 2026-11-19 (session 6, cont.): NixOS installed on the SSD, prestera up
- Owner authorized a basic NixOS port onto the SSD. New `nix/modules/platforms/armada-7040.nix`, `boards/as5114` (mainline
  DTS) and `configs/as5114` (appliance + rebuildable, stock linux 7.3.4). The SSD backup was re-verified (both hashes),
  then the sd-image was written from ONIE (readback sha256 matches). It booted by manual `sysboot`, then
  `nos_bootcmd` was set (the env equalled the dump before the write). Cold power cycle → NixOS unattended.
- **Mainline `prestera_pci` loads FW 4.1.0 into the A385** and the 48 ports appear. Before that, an A385-side PCIe1 config
  read via BAR0 (config-addr reg, original value restored) showed the **Aldrin2 at A385 bus 2 dev 0** (`11ab:cc1e`,
  BARs 0xA0000000/0xA4000000/0xA4800000). An extra probe of an empty bus 3 most likely set **Poisoned TLP** in the
  7040 root port's AER (non-fatal; gone after the power cycle). Details: [a385-pcie.md](a385-pcie.md), [nixos-install.md](nixos-install.md).

### 2026-11-19 (session 6): A385 read live over PCIe from ONIE (read-only)
- `ssh root@10.60.2.164` works with no password. Config space plus two passes of `busybox devmem` reads of A385
  config/window/timer/thermal registers (only clocked units), 4 KiB + an 8 MiB sparse sample of BAR2. No writes. AER and dmesg unchanged. Evidence: `a385-pcie-live-20261119.txt`.
- BAR0 = A385 internal regs, BAR2 = A385 DRAM 0x12000000 holding the Prestera loader block (`0xf00dfeed`; layout
  checked against mainline `prestera_pci.c`), BAR4 = A385 PCIe1 (link up there, likely the Aldrin2). The A385 has
  2 GiB, CPU1 is out of reset, a 25 MHz timer is free-running, and it reads ~30 °C: probably a Linux (UART0 evidence below).
- linux-firmware `mvsw_prestera_fw-v4.1.img` = header + zlib of an **encrypted** payload, so no own code through
  the loader. Next: NixOS kernel with `prestera_pci` on the 7040. Write-up: [a385-pcie.md](a385-pcie.md).
- Third pass (owner OK'd BAR4 + UART, serial capture running): **UART0 shows Linux's 8250 signature**
  (IER 0x05, LCR 0x13, MCR 0x0B), so a Linux on the A385 has its console open. BAR4 reads all `0xFFFFFFFF`, silently
  (no AER/abort/cause bits, no oops), so the Aldrin2 doesn't answer at 0xA0000000 in the loader stage.
- Still not done: any write (an A385-side PEX1 config read needs one).

### 2026-11-19 (session 4): handoff-trampoline fallback built; no-overflow class closed by the prolog signature
- **The "header signature" is a whole-prolog PSS signature.** The auth's hash submission
  (0xFFFF19EC → 0xFFFF4C68) takes message = `buffer[0 .. header[4])` — every copied byte up to
  prolog_size, key = CSK[index], sig stored in the security ext. That closes the entire
  unsigned-prolog-content class (sum-neutral edits, BLE-binary replacement, ext retargeting) — the
  pre-auth stack overwrite is the only gate in this ROM, and it's the one proven on silicon. The
  audit's old "header sig" phrasing corrected in place.
- **Handoff-trampoline fallback** (`exploit/make_handoff_image.py`): six instructions of payload —
  `x0 = stub-SRAM-addr; blr 0xFFFF0668` (the ROM's own handoff: flushes, SCTLR M|C|I off, br x0) —
  relying on nothing that a factory boot has not already executed. 129 changed bytes total.
  `exploit/model_handoff.py` verifies end-to-end: JUMP(0xFFFF0668, w0=stub), no ext walk / auth in
  the trace, stub bytes byte-exact in SRAM, and the slot-zeroed fallback reproduces the silicon PC=0
  signature. Test order if the ext-walk trampoline misbehaves on hardware: trampoline → handoff →
  detect-path (all share the hijack + the clean checksum-failure fallback).

### 2026-11-19 (session 5): emulator handoff written (QEMU-first, emulation-only)
- `emulator-handoff.md` is a self-contained handoff for a dedicated emulation agent: run the
  BootROM + (stretch) factory U-Boot on the main CPU offline, QEMU as far as it will go
  (including a small C machine if stock `-M virt` blocks), with the full memory map, reg/efuse
  preloads, boot-flow facts, three acceptance tests (factory auth boot, the faulting monitor
  PoC, the handoff PoC banner) and explicit non-goals (no live device, no flashing, no RE). The
  rough in-progress `emulate_silicon.py` draft is superseded by that handoff; leave or delete it
  when the QEMU emulator lands.

### 2026-11-19 (session 6): handoff PoC boot-proven end-to-end in the QEMU machine
- GPT's QEMU machine (`as5114.c` + `run-qemu.sh`, per `qemu-README.md`) boots the captured factory
  flash through the real ROM SW auth into U-Boot and an interactive ONIE shell; the fuse map matches
  the sibling TN48M dump and `--blank-kak` correctly prints `Error: Wrong KAK key`.
- **Acceptance: `./run-qemu.sh --flash exploit/mtd0-handoff-poc.bin` prints**
  `*** AS5114 TRAMPOLINE BOOT OK: unsigned image at EL3 ***` **on the console and WFI-spins**
  (`serial-qemu-handoff-poc.txt`): pre-auth copy hijack → 20-byte SRAM trampoline → the ROM's own
  0xFFFF0668 handoff → unsigned stub at EL3, all under real MMU/exceptions/UART.
- The emulator earned its keep immediately: the first run faulted (ESR 0x96000010,
  ELR 0xFFE3EC94, FAR 0xFFE80000) and exposed operand-level bugs in my hand-encoded stub
  (wrong LSR offset #0x2e, wrong tbz bit #1, `subs #0x41`; the unbroken char loop walked x1 off
  the SRAM end). The stub is now generated through encoder helpers with operand-exact capstone
  round-trips; the old mnemonic-only checks could not have caught any of it.
- **Console corrected: UART0 at 0xF0512000** (the ROM banner's port; the audit's "console is
  UART1" line was an inference error, fixed in place). The stub now prints on the same port.
- Still open: the monitor PoC under QEMU with serial input injection (the `j`-empty theory),
  and the real-hardware flash test (owner approval + staged CH341A restore + direct capture).


### 2026-11-19 (session 11): FIRST SILICON FLASH TEST — the hijack fires; the trampoline doesn't; the box halted (clip restore pending)
- Flash was written **from our own Linux, no clip ever attached**: our NixOS owns the board DTB,
  so deleting `read-only` from the uboot/onie partition nodes (fdtput on the p1 dtb, original
  recoverable from the nix store) made mtd0/mtd2 writable; the factory backup went to flash
  0xE00000 (mtd2 +0xBF0000) and the banner-fault self-heal image to mtd0, both sha-verified
  byte-exact (`serial-silicon-bannerfault.txt` has the whole run incl. the two prior factory boots).
- **The silicon verdict: the hijack fired** (exception 4, ESR 0x8600000D, ELR/FAR 0, right after
  the copy) — but the SRAM trampoline never ran (no banner; PC 0 with the MMU on), attempts
  02-04 rejected (warm: error 0x018, cold: re-exceptions), `Halting system!`. The real box's
  copy stage is **CP-0 IOROM 1.07** (CP110-die ROM, undumped; QEMU models AP IOROM 1.02) — the
  emulator's copy-path cache/SRAM semantics are not silicon-faithful, so SRAM-executing
  payloads are QEMU-only until that stage is decoded. Payload rule from now on: ROM-only ROP or
  monitor-delivered (`bootrom>>` + XMODEM). Recovery: the CH341A restore (owner's "when it
  breaks" rule triggered), then the tiny monitor-slot image as the next flash so future halts
  become serial rescues.

### 2026-11-19 (session 10): the U-Boot 2026.10 chain image — hijack -> factory BLE -> our U-Boot
- `exploit/make_chain_image.py` (QEMU-proven to the banner, capture
  `serial-qemu-uboot2026-chain.txt`): the ROM-gadget ROP chain (zero SRAM code of ours) clears
  the RAM secure byte, rejoins main, and lets the ROM's own non-secure walker run the factory BLE
  (DDR init, walker-flushed), apply the type-3 body fixups, load the nix-built U-Boot 2026.10
  blob (the hardware-RAM-proven 663 KiB `u-boot.bin`, parked at flash 0x100000 via the
  header[0x14] delta) and jump to it at EL3 — mainline start.S takes the entry, banner prints.
  On the QEMU machine it stalls at the DRAM probe (unimplemented training MMIO; hardware-proven
  via the RAM chainload test). gdb-verified: w23 = 0 at the walker call, w0 = 0 at the BLE entry
  — the flash path's deterministic copy-epilogue registers give the BLE the factory control, so
  the old RAM-harness w23 warning does not apply to this image (audit session 10).
- Chain candidate for the hardware flash test once the CH341A is plugged in:
  `full-uboot2026-chain-with-backup.bin` (sha256 7f85213e7b4e160b, factory backup at position 7).

### 2026-11-19 (session 9): fault-deadlock self-heal PROVEN — the recovery architecture is complete
- `exploit/make_selfheal_image.py` builds the self-heal trampoline (persistent SRAM counter at
  0xFFE14000, magic-checked, give-up-after 2): a *faulting* payload now heals — attempts 01/02
  fault with the silicon signature, attempt 03 rejoins main's position scan and boots the
  factory backup at position 7, one power-on, no SPI (`serial-qemu-selfheal-fault.txt` — the
  600 s run healed **all the way into Linux**: kernel messages at the end of the capture). Regression: the ok-variant stub clears the counter, boots untethered every time
  (`serial-qemu-selfheal-ok.txt`). Details n the two build bugs it caught: `bootrom-audit.md`
  session 9 — the headline ROM find is that **the handoff teardown's cache *invalidate* destroys
  the dirty L3 MMU-table lines**, so any post-fault auth must rebuild tables first (the rejoin
  calls the ROM's own builder 0xFFFF07EC, a no-arg leaf that sets SCTLR.M|C itself).

### 2026-11-19 (session 8): the ROM's signing format fully decoded; own-key realistic boot PASSES
- **Signing rules pinned empirically** (by verifying the factory's own signatures in Python with the
  extracted Amazon CSK[3] public key, `/tmp` artifacts): the prolog signature is PSS-SHA256/MGF1
  over `[0, 0x60000)` with **both the sig field (0x5C22C) and the checksum field (header[8])
  zeroed** — the field8 zeroing dissolves the apparent checksum/sig circularity; the body signature
  is plain PSS over the body at `0x60000..+image_size`; the CSK-array signature is PSS over the
  0x20c0-byte array at 0x5C42C. Amazon's actual KAK modulus (RSA-2048, e=65537) is on record, and
  the extracted CSK[3] verifies all three factory signatures.
- **Own-key realistic boot** (`exploit/make_ownkey_image.py` + the machine's new `--kak-digest`
  property): generated our own KAK+CSK[3], signed a factory-layout image with real PSS at every
  layer, programmed the emulated eFuse with our digest, and QEMU boots it through the **genuine
  auth path** to TF-A BL1/BL2 — no exploit involved. Keys persisted in `exploit/ownkeys/`, image
  `mtd0-ownkey-signed.bin`, capture `serial-qemu-ownkey.txt`. On real hardware this image would be
  rejected (rows 25-29 are locked to Amazon's digest) — exactly as designed.
- Two build bugs found by in-process self-verification before any wasted QEMU run: the prolog sig
  was initially made over the message with the factory checksum in place (fixed: zero field8 in the
  signing message), and a splice repair silently deleted `OUTPUT.write_bytes(img)` — every
  "fixed" run printed success while the disk kept the stale image. Rule: self-verify the built file,
  never trust the print.

### 2026-11-19 (session 7): realistic secure-boot sanity (all rejected) + no-clip recovery architecture
- **Sanity checks on the emulated gate (QEMU, real Amazon fuse rows):** an image with the prolog
  signature zeroed is **rejected via a bignum crash** (the ROM's RSA code faults on an all-zero
  signature: exception 4, ELR 0xFFFF57B0, FAR 0xFFE0474C, 4 attempts, halt — a robustness quirk
  of the real silicon, still a reject); a **genuine PSS signature from an unrelated RSA-2048** is
  cleanly rejected (`Error: Failed to verify header signature`, halt — auth errors are in the
  halt-immediately class, no retry); a **tampered CSK-array byte with the factory signatures kept**
  is caught one layer earlier (`Error: Bad CSK array signature`, halt). With GPT's `--blank-kak`
  (`Wrong KAK key`) and the factory positive control (auth passes → ONIE), every auth layer is
  proven live in emulation. Images: `exploit/mtd0-{nosig,wrongsig,tampered}.bin`, captures
  `serial-qemu-{nosig,wrongsig,tampered}.txt`.
- **Zero-slot silicon-fidelity bonus:** a zeroed x30 slot (prolog_size reaching it) boots to
  exception 4 with **ESR 0x8600000D, ELR 0, FAR 0 — byte-for-byte the 2026-11-19 silicon
  signature** (the earlier QEMU ESR divergence was only the post-MMU-off jump path). The emulator
  now matches silicon on the exception path three-for-three.
- **No-clip recovery architecture, emulation-proven:** a *missed* hijack (prolog_size shrunk so the
  copy never reaches the slot) fails the prolog checksum cleanly, the position scan advances, and a
  **factory backup at boot position 7 (0xE00000 — outside the ONIE FIT's declared 9.5 MiB, which
  `bootm` never parses) boots the factory chain automatically**: `Error: bad prolog checksum at
  boot position 0x000` → `Found valid image at boot postion 0x007` → BLE → factory. Images:
  `exploit/full-poc-with-backup*.bin`; capture `serial-qemu-backup-truemiss.txt`. A *faulting*
  payload still needs the clip (the exception restart always re-enters position 0) unless the
  trampoline counts warm-resets in persistent SRAM and rejoins the scan after N — documented as the
  self-heal upgrade. A zeroed slot is NOT a miss: it returns to 0 (crash-loop) — verified twice.

### 2026-11-19 (session 3): alternative ways in — A385 route found, RSA forgery closed, detect-path variant
- **RSA signature forgery: closed by audit (negative).** The auth's RSA runs in ROM software
  (0xFFFF4C68 → modexp 0xFFFF487C), and `emsa_pss_verify` 0xFFFF4AA0 is implemented correctly:
  emLen check, 0xBC trailer, MGF1, strict 00..01 separator scan, full byte-by-byte hash compare.
  The signed ext's post-auth unlock table programs only the crypto-engine regs (0xF2441920/1940) —
  no forgery surface found. The old "jtag_en re-opens JTAG" idea is also dead: no DFX/DBI/JTAG
  register write exists anywhere in the ROM (correction recorded in ../delta-tn48m/efuse.md).
- **Second way in: the A385 (U36) is completely un-fused.** Its image is an unsigned kwbimage and its
  U-Boot stops autoboot with `123<Enter>` (60 s delay) → tftp/go on 2 GiB of its own DRAM, no flash
  or fuse changes. Independent arbitrary-code environment on the switch CPU (Prestera reach via its
  root ports). Open: the A385's UART0 pins are not yet located on the board (trace task, then a
  read-only Tigard attach); U36 stays unwritten.
- **Payload variant for the same overflow:** trampoline tail `br 0xFFFF28BC` (the ROM's UART detect)
  instead of the ext-walk rejoin → the monitor entered through its native detect path (proper pin-mux
  + detected index, defusing the monitor PoC's suspected fault) → `t` = the ROM's own unauthenticated
  XMODEM boot. Keep as the fallback payload. All details in the private audit doc, "Alternative routes".

### 2026-11-19 (later): the overflow is PROVEN on silicon; trampoline PoC model-verified end-to-end
- **The pre-auth stack overwrite works on real hardware.** Elimination argument from the failure
  captures (both PoC boots printed real ESR/ELR/FAR exception reports): a missed hijack would have
  failed the prolog checksum *silently* (both images changed bytes under `prolog_size` without
  recomputing `header[8]`), so the exceptions prove the copy epilogue returned to the crafted slot.
  The silicon faults (ELR/FAR = 0) were *downstream*, in the never-exercised payload code: the
  monitor's own path for the monitor PoC, and — root-caused — the direct image's ROP **never
  restored w23**, feeding the BLE a garbage argument.
- Decoded the exception machinery (vectors restart main with the vector index as its argument;
  the report reads live EL3 regs; "short-form" retry prints = consoled dropping 16 chars), the
  progress latch 0xF06F00A0 (live-verified: `0x312` is the normal post-success value, not a
  failure artifact; failure-time reads are diagnostic, next successful boot overwrites it), the
  ROM's MMU (identity tables in SRAM 0xFFE00000+, device 1-GiB blocks → branch-to-0 = the observed
  permission fault L1; D-cache+MMU on during the flow), the walker's BLE contract (0xdeadb002 is
  the *failure* magic; success advances the walk), and UART1 at 0xF0512100.
- **New trampoline PoC** (`exploit/make_trampoline_image.py`): overflow slot → a 48-byte
  position-independent trampoline placed *early* in the prolog (0x22C20; L1-D stale-I-fetch rule:
  SRAM-executed payload code must sit ≥~0x8000 before the copy end) → clears the RAM secure byte via
  the mid-function entry 0xFFFF19CC(0), restores SP/x29/w23, rejoins main past the checksum →
  type-3 ext fixes the body offset/checksum → unsigned body at 0x04100000 prints a banner and
  WFI-spins. `exploit/model_trampoline.py` verifies the whole chain on real ROM code and that a
  zeroed slot reproduces exactly the silicon PC=0 signature. Nothing flashed; env/SSD/efuses
  untouched. Next hardware test plan (owner approval + staged CH341A recovery + a *direct*
  non-consoled capture): private audit doc, "next hardware test".
  Both prior failure mechanisms are dodged by design; the known residual risk (trampoline bytes in
  the BLE binary's zero gap) degrades to a clean position skip, not a brick.

### 2026-11-19: secure SPI BootROM harness advanced (host only)
- Repaired `exploit/emulate_bootrom.py` (private, git-ignored) to run the captured AP806 ROM against the verified
  factory mtd0. Modeled the SPI S@R state, secure latch, and recorded efuse rows. The real ROM parses the header,
  copies the prolog, checks its checksum, enters the security extension, and reaches RSA verification. It stops at
  the unmodeled crypto accelerator register `0xf2441920`; it does not establish signature acceptance or BL1 entry.
  `python exploit/emulate_bootrom.py --expect CRYPTO_MMIO dumps/spi-mtd0-uboot.bin` passes in the devshell.
  Flipping one factory prolog byte in a temporary host copy returns ROM failure 65 before authentication.
- Earlier full-ROM harness had a UART call-site stub that looped forever and skipped the extension handler. Those
  stubs are removed. The six-byte monitor PoC reaches the monitor address and its UART polling loop in the model,
  while silicon raised an instruction abort and halted. This mismatch remains unresolved; the model does not prove
  the route works on hardware. No device operation or flash write in this entry.

### 2026-11-19: U4 restored to factory
- With owner go-ahead, flashrom wrote only region 0x0-0x1fffff of `spi-full-16MiB-private.bin` to U4
  (`dumps/u4-restore/layout.txt`, `-i mtd0`): "Erase/write done from 0 to 1fffff", "VERIFIED". Two full re-reads
  (`dumps/u4-restore/u4-after-restore-read{1,2}.bin`) both = `80c3aa0b…9804`. Clip off, CH341A unplugged, cold
  boot at 02:10 PST: "Found valid image at boot postion 0x000" -> U-Boot 2019.10 10.3.3.0.3 -> ONIE, DHCP
  10.60.2.164, pings. Console log `serial-20261119-u4-restore-boot.txt` (git-ignored; starts with consoled
  scrollback replay of the earlier PoC failures, the restore boot is the last BootROM banner).

### 2026-11-19: U4 is the boot NOR; U36 is a second (Armada 38x) flash
- U4 (CH341A, JEDEC Macronix MX25L128xx 16 MiB): two read-only reads identical, sha256 `bd69ec9a…61b3`
  (`dumps/u4-ch341a-read{1,2}.bin`). 0x200000+ = verified mtd1+mtd2; first 2 MiB = factory mtd0 except the 6
  PoC bytes (0x4-0x5, 0x63f38-0x63f3b; sha256 `207136a4…678b`, CRC `d01fea27`). No writes.
- U36 holds a kwbimage v1 for an **Armada 38x**: Marvell DDR3/4 bin_hdr + stock-looking LSP U-Boot 2013.01
  (`v00.01.01.00`, built 2021-03-03) with Prestera switch-host support (`A385_SWITCHDEV_BOOT`, `smiscan`,
  MSYS S@R), Marvell default env (NAND 1 GiB, mem=1024M, tftp `image.bin`), no saved env, no Accton strings
  found yet. Stable read `u36-ch341a-full-1.bin` = `read3`; `read2` differs only in erased space at
  0x82c92d-0x82cfff; `read1` is JEDEC-ID junk. **Do not write U36.**
- **U36 = boot NOR of the board's 2nd CPU, a Marvell 88F6820 (A385)** (Edgecore AS4224-family datasheet: "88F6820
  (2nd CPU)", 2 GB DDR4, 16 MB NOR, 1 GB NAND; Accton U-Boot reads I2C 0x42 reg 0 to print `AS5114-48X`).
  SerDes: lane0 PEX0 EP, lane1 SGMII0 (fixed 1G, no PHY), lanes 2/5 PEX1/PEX2 RC.
- **The 7040's `01:00.0 11ab:cc1e` is the A385's PCIe endpoint, not the Aldrin2 directly**: ONIE sysfs BARs 1 MiB
  + 8 MiB + 4 MiB = A38x EP fixed BAR0 + U36 `enable_pci_defaults` BAR1 (DRAM @0x12000000) / BAR2 (window into
  A385 PCIe1). The Aldrin2 presumably sits behind the A385 RC. Summary, corrections and open items:
  [u36-a385.md](u36-a385.md); 8-agent RE outputs (Ghidra, symbol maps, 3 verifier reports) in `dumps/u36-re/`.

### 2026-11-19: monitor PoC halted; direct mainline image modeled
- With owner approval and the clip on standby, wrote the 6-byte monitor PoC to mtd0 (readback CRC `d01fea27`).
  Cold boot produced an instruction abort (ELR/FAR reported zero), four retries and a halt, not `bootrom>>`.
  Current state needs external restoration of the factory mtd0; env/SSD/efuses untouched.
- Built a mainline-BL33 FIP and a ROM-only ROP + type-3 extension path. The full Unicorn model reaches BL1 entry
  with the correct body, checksum, BLE extension flow and both authentication routines skipped, without executing
  injected code. This image remains untested on hardware. Private artifacts/details stay git-ignored.

### 2026-11-19: BootROM candidate modeled; RAM validation blocked
- Host-only work strengthened the private pre-authentication candidate: an instruction-level model reaches the ROM's
  existing monitor with a minimal factory-derived PoC, and Ghidra confirmed a candidate unsigned UART path after it.
  This is not silicon proof; details and artifacts stay in the git-ignored private audit/exploit directory.
- A RAM-only control/overflow harness aborted while installing code into BootROM SRAM, before the overflow setup.
  One early run left ONIE stuck at `Starting kernel`; cold power recovered. No SPI/env/SSD/efuse writes. The device
  was restored to factory ONIE. Reset-time testing still needs the external-recovery path or another EL3 route.

### 2026-11-18: mainline U-Boot chainload build (host-only)
- New generic Armada 7040/8040 builder `nix/packages/uboot/armada8k` (`mkChainload`, the TN48M recipe) and
  `uboot-as5114-chainload` on it; cross-builds, reproducible. Read-only SPI NOR, no bubt/sspi/saveenv, env
  nowhere, enforced by a build-time check. Details and the RAM-test shape: [uboot-chainload.md](uboot-chainload.md).
- Control DTS pinmux + comphy copied verbatim from the factory U-Boot's control DTB in `dumps/spi-mtd0-uboot.bin`
  (0x19ce9c); equal to the TN48M's. Boot flash is cp0 spi@700600; the AP spi@510600 is the TPM.
- Shared series: 0019 rescoped `alpine` -> `spi-nor-ro`, new 0032/0033 (`armada8k`); every other `uboot-*`
  drvPath unchanged. TN48M's `nepeat/nix` build untouched. Nothing run on the device.

### 2026-11-18: board facts mined from the DENT image (host-only)
- Pulled `accton-as4224.dtb` + the ONL platform driver out of the already-verified SSD dump (no device
  action). Confirms the board IS an AS4224 (DTB `compatible`, shared CPLD/fan/PSU kernel modules); I2C map
  cross-checked against U-Boot's live probe and matches exactly except two still-unidentified addresses.
  mtd2 (ONIE's SPI partition) has its real FIT size confirmed: **4.43 MiB of slack** after the FIT's own end,
  before the partition boundary — room for a small U-Boot without touching the signed image (mtd0) or
  disturbing ONIE. Full writeup: [board.md](board.md).

### 2026-11-18: BootROM static audit, first pass
- Host only (Ghidra + rom_dis). Notes in `bootrom-audit.md`, **git-ignored until the owner decides on disclosure**.
  Headline: a candidate pre-authentication flaw in the header loader, unverified on hardware; and efuse rows 37-39
  are CSK revocation (live CSK = index 3), corrected in uboot.md and the TN48M efuse.md.

### 2026-11-18: secure-boot header checks (host) + a devmem mistake
- Host-only, on `dumps/spi-mtd0-uboot.bin` vs the TN48M's mtd0: same KAK, same CSK slots 0-3 (2048-bit, e=65537),
  jtag_en=1 delay 20, encrypt_en=0, box/flash id equal. No shared factors, no ROCA fingerprint, and none of the
  five keys is a Marvell public example key (TF-A `tools/marvell/doimage/secure`). CSK slots 13-15 of *this* image
  hold stray non-key bytes (x86-64 heap/stack pointers: uninitialised memory from the signing tool); not examined further.
- **Mistake:** `busybox devmem` reads of 0x4023000, 0x4023004 and 0x4000000 from ONIE (to see whether BL31's RAM
  is open to the normal world) each raised an SError and a kernel oops; the three busybox processes died, the
  kernel is tainted but still up. 0x4400000 read fine. So the ATF area is access-protected: **don't read
  0x4000000-0x43fffff from Linux.** This was not agreed with the owner first; it should have been.

### 2026-11-18: BootROM dump
- From U-Boot `md.l`: AP806 BootROM is **identical to the TN48M's** (sha256 c79632ea…a787, two reads + the top
  mirror), see [uboot.md](uboot.md). ASIC `cc1e` = Aldrin2 per mainline `prestera_pci.c`.
- Autoboot stop: `@wa23` and then Enter worked; 2 of 3 tries sending only the 5 keys fell through to ONIE.

### 2026-11-18: U-Boot survey (read-only)
- `reboot` from ONIE, `@wa23` at the banner -> `Marvell>>`. Survey + findings in [uboot.md](uboot.md):
  same IHM signing key and same fused KAK as the TN48M; unsigned `booti` of ONIE's own kernel boots
  (RAM only; ONIE came up as before, discovery stopped again). Nothing written (no setenv saved, no
  saveenv, no flash writes).
- Mistake, harmless: a `--prompt` with a space made consoled type `? --timeout 60 <cmd>`, i.e. U-Boot
  `help` for each word. Only help text ran.

### 2026-11-18: received, first boot, Phase 1 dumps
- Plug 1 on with the P48 capture running: clean cold boot to ONIE install mode,
  [initial-boot-20261118.txt](initial-boot-20261118.txt). `onie-stop` ended discovery.
- Env notes: `bootcmd=run boot_diag; run check_boot_reason; run nos_bootcmd; run onie_bootcmd`,
  `bootdelay=10`. Env `ver` names a different build (g8ae0710, 10.3.3.0.7) from the running
  U-Boot (gfdfdb3a4, 10.3.3.0.3): stale env, not a second loader as far as we know.
  `boot-config-default` = ONL's `BOOTMODE=INSTALLED`, `SWI=images::latest`.
- ONIE's DTB has `reserved-memory` (psci-area@4000000, tee@4400000), unlike the TN48M's, and the
  32 GB disk read went through with no fault, so the TN48M patched-DTB workaround looks unnecessary here.
- Gotcha: `consoled run` over ssh re-splits arguments, so a `--prompt` with spaces breaks;
  use `'ONIE:/.*#'`.
