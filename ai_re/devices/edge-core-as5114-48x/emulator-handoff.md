# Emulator handoff: AP806 (Armada 7040) BootROM + U-Boot, QEMU-first

**Scope: build an offline CPU/hardware emulator that runs this box's BootROM 2.03 and, as far as
possible, the factory U-Boot 2019.10, on the main processor (the AP806). Emulation only.
Do not touch the live device (no serial, no power, no lab actions), do not write or flash anything,
and do not grow other docs. Use the captured ROM, factory flash image, and recorded fuse values
as inputs to a virtual machine.**

From the workspace root, enter the existing devshell with `nix develop ./ai_re`, then work in
`ai_re/devices/edge-core-as5114-48x/`. Paths below are relative to that device directory. QEMU
is already in the devshell's package list.

## 1. The target hardware you are emulating (main CPU only)

Marvell Armada 7040 = AP806 quad Cortex-A72 @1.4 GHz + CP115. The BootROM runs on the AP806 at EL3.
You only need the pieces the BootROM (and then U-Boot) touches:

| Region | Physical | Size | Notes |
| --- | --- | --- | --- |
| BootROM | `0xFFFF0000` | 64 KiB | dump: `dumps/ap806-bootrom.bin`, sha256 `c79632ea…a787`; map it as read-only guest ROM. Two reads of the live chip + the top mirror matched this hash. |
| SRAM | `0xFFE00000` | 512 KiB | scratch for the whole boot: page tables `0xFFE00000-0xFFE02FFF`, ROM state `0xFFE04000`, IOROM ctx `0xFFE08000`, IOROM code `0xFFE0C000` (copied from ROM file offset `0xB010`, size `0x4FEC`), prolog buffer `0xFFE1C000`, stack top `0xFFE80000` (SP starts here; grows down). |
| SPI NOR window | `0xF8000000` | 16 MiB | direct read window onto the boot flash. Overlay `dumps/spi-mtd0-uboot.bin` (factory mtd0, 2 MiB, sha256 `b6949693…a01c`) at offset zero and return erased NOR bytes (`0xFF`) for the rest. The BootROM copies from here. |
| UART0/1 | `0xF0512000` / `0xF0512100` | 16550-ish | The observed ROM and U-Boot console uses UART0. LSR `+0x14` (bit 5 = TX empty, bit 0 = RX ready), THR/RBR `+0x00`, registers 4 bytes apart. |
| AP806 misc | `0xF06Fxxxx` | see §4 | HD/LD efuse windows, secure latch `0xF06F4730`, strap registers `0xF06F82D4/D8`, boot-progress latch `0xF06F00A0`, IOROM descriptor regs `0xF06F4720/24`, MPP block `0xF06F4000`. |
| CP0 window | `0xF2000000+` | 16 MiB | the ROM writes the post-auth "unlock table" to `0xF2441920/40`. Record these writes. Later firmware accesses more of this window, including CP0 LD fuses, and may require modeled responses. |
| DRAM | `0x0` and `0x100000000` | 3 GiB + 5 GiB | BL1/TF-A loads at `0x04100000`; U-Boot relocates near `0x7FEFE000`. The two banks provide the recorded 8 GiB without covering 32-bit device apertures. |

There is no PSCI, no GIC interaction, no timer interrupt dependency before BL1: the BootROM is a
single-CPU polling program. Start only CPU0. Cortex-A72 (`-cpu cortex-a72`).

## 2. Boot flow you must support (all decoded, all real code paths)

1. **Reset vector**: `0xFFFF0000` → `b 0xFFFF0400`. The reset path sets VBAR_EL3=0xFFFF0000,
   clears CPTR_EL3, calls a few init helpers, enables the I-cache (`SCTLR_EL3.I`), then
   `0xFFFF07EC` **builds identity page tables in SRAM** and sets `SCTLR_EL3.M|C`, then
   `mov sp, 0xFFE80000; br 0xFFFF0C14` (main). In QEMU these msr/mrs should work natively —
   that is the whole reason to prefer QEMU over the existing Unicorn model.
2. **Page tables** (built by the ROM itself; you don't have to model them, but you must not break
   them): TTBR0=`0xFFE00000`, TCR=`0x20119`, MAIR=`0x4f4400`. 39-bit VA. L1 at `0xFFE00000`
   (512 × 1-GiB blocks, AttrIndx 0 = device → **non-executable**; entry[3] → L2 at `0xFFE01000`);
   L2 = 2-MiB device blocks, entry[0x1FF] → L3 at `0xFFE02000`; L3 = 4-KiB pages:
   SRAM pages (0x40b, cacheable RW) for VA 0xFFE00000-0xFFE7FFFF, ROM pages (0x48b, read-only,
   cacheable) for VA 0xFFFF0000-0xFFFFFFFF (L3 indices 0x1F0-0x1FF). Everything else (DRAM,
   the flash window) stays device/XN.
3. **main(0)** reads the secure latch (`0xF06F4730` bit 0 — **must read 1**, secure boot), stores
   it at ROM-state `0xFFE0402B`, prints `BootROM - 2.03` (printf helper family, output via UART0),
   skips the UART-detect path (secure), then scans boot positions 0..: reads the 0x40-byte header
   at each 2-MiB position from the flash window (magic `B105B002`, alignment checks), runs IOROM
   cmd2 (a no-op), then **copies the prolog** (`prolog_size` bytes from `0xF8000000` to
   `0xFFE1C000`), then the sum32 checksum, then the extension walk, then the image-body read to
   `0x04100000`, then `0xFFFF1E68` (image PSS verify), then the jump helper `0xFFFF0668`
   (cache/TLB teardown, SCTLR M|C|I cleared, `br image_exec`) into BL1/TF-A.
4. **Auth (runs in software, no crypto hardware needed!)**: the SHA-256 and the RSA-2048 PSS
   verifies are all ROM code (`0xFFFF30D8` SW SHA; `0xFFFF487C` SW modexp; `0xFFFF4AA0`
   `emsa_pss_verify`). The "crypto accelerator" registers `0xF2441920/40` are only *destinations*
   of post-auth unlock writes — plain writes you can discard. So a QEMU run of the factory
   image will genuinely authenticate if the efuse values (§4) are right. It is slow — a 2048-bit
   SW modexp under TCG — budget minutes.
5. **Exceptions (important for diagnosing emulator faults)**: sync faults at EL3 vector to
   VBAR slots; the slots are stubs that branch to `0xFFFF043C` → main *restarts* with the vector
   index as its argument. `main(4)` prints `Error: Recieved exception number 4` plus the live
   `ESR_EL3/ELR_EL3/FAR_EL3`, then the failure handler retries the boot (up to 4 attempts), then
   prints `Halting system!` and spins at `0xFFFF0450` (`b .`). Log ESR/ELR/FAR and the last MMIO
   access when this happens, so a missing device can be distinguished from a bad image read.
6. **Extension walker** (needed after the prolog checksum): type-2 BLE entry =
   `ext + ext[1] + 8`; the BLE must return anything except `0xDEADB002` (the failure magic).
   Type-3 contains (dest,value) write pairs. Factory ext chain: BLE at prolog 0x40 (size 0x5BFB8), security ext at 0x5C000
   (KAK at 0x5C008, CSK slots at 0x5C22C/0x5C638/0x5C844/0x5CA50, prolog signature field at
   KAK+0x224).
7. The whole copied prolog (`buffer[0 .. header[4])`) is PSS-signed by CSK[index].

## 3. Serial reference (what a correct factory run must look like)

`serial-20261118-194936-initial-boot.txt` (the first ~200 lines) holds a real cold factory boot
from the ROM banner onward. Your emulated UART output for `dumps/spi-mtd0-uboot.bin` should match
this text closely (ROM prints exactly, then the BLE prints `Starting CP-0 IOROM 1.07`,
`NOTICE: SVC: ...`, `mv_ddr: …`, then BL1/TF-A, then `U-Boot 2019.10 (Marvell 10.3.3.0.3)` …).
Note the captures came through a lossy console relay — missing single lines are capture artifacts,
not behavior.

## 4. Register/efuse values to preload (from read-only dumps of this box + its sibling TN48M)

- Secure latch `0xF06F4730`: bit 0 = 1 (secure boot fused+locked) and bits 8-15 = 2
  (SPI-NOR boot selector). The ROM's secure path reads both fields from this register at
  `0xFFFF2C64`; a value of 1 alone reaches "Unknown device F". Use `(2<<8)|1` at reset.
  The live chip read this register back as 0 after boot, which does not establish its reset value.
- IOROM descriptor `0xF06F4720` → a pointer the ROM consumes (the old model wrote
  `ROM_BASE+0xB000`, and `0xF06F4724`=1). If your QEMU runs the real IOROM init from the reset
  path it reads these — the baseline model's values are known-good.
- S@R / straps `0xF06F82D4`: live read-back `0x0055001a`. The ROM reads bits 8-10 here only
  outside the secure path. It also reads bit 24 of `0xF06F82D8` during setup. Their reset values
  are not established by the post-boot readback; keep any chosen values explicit in the emulator.
- AP806 HD efuse rows occupy `0xF06F9000 + row*0x10`, 64 rows of 16 bytes. Each row has
  little-endian 32-bit `w0` at `+0`, `w1` at `+4`, lock word `w2` at `+8`, and zero at `+12`.
  `w0` holds data bits 0-31, the low 24 bits of `w1` hold data bits 32-55, and its top byte is
  ECC. The ROM reads the data words directly. The baseline Unicorn model supplied only data
  bytes and lock bits; use the **raw recorded words** below for the QEMU profile, including ECC.

  | Row | w0 | w1 | w2 | Meaning |
  | --- | --- | --- | --- | --- |
  | 25 | `11164362` | `6474495d` | `00000001` | KAK digest |
  | 26 | `8847d505` | `345b9e93` | `00000001` | KAK digest |
  | 27 | `20b6f371` | `fa49c554` | `00000001` | KAK digest |
  | 28 | `6854677c` | `f673e71c` | `00000001` | KAK digest |
  | 29 | `0bd852b5` | `46000000` | `00000001` | KAK digest, zero pad |
  | 30 | `c0dec0de` | `0a000000` | `00000001` | Flash ID |
  | 31 | `de8de800` | `6a000000` | `00000001` | Box ID |
  | 37-39 | `00000001` | `86000000` | `00000001` | Revoked CSK slots 0-2 |

  Those KAK data bits encode digest
  `624316115d497405d54788939e5b71f3b62054c5497c6754681ce773b552d80b`; row 40 is
  zero, so the ROM selects CSK index 3. The full 64-row raw profile is in
  `../delta-tn48m/efuse-dump.txt` (`md.l 0xf06f9000 0x100`); it comes from the sibling TN48M.
  Preserve all 64 rows, including row 0, in the default virtual profile. Treat any differences
  between sibling values and this box as an uncertainty to report if later firmware uses them.
  Expose the profile through read-only guest MMIO and support a temporary launch-time override
  for the acceptance test. The secure latch is a separate input, not derived from fuse rows.
- The sibling readout also records AP LD0/LD1 and CP0 LD0/LD1 fuse blocks. For firmware after
  BL1, model AP LD at `0xF06F8F00` with bank select at `0xF06F8008`, and CP0 LD at
  `0xF2400F00` with bank select at `0xF2400008`. Use the recorded words from
  `../delta-tn48m/efuse-dump.txt` as a provisional read-only profile and log accesses so any
  bank-select behavior can be verified from the guest trace.
- Boot-progress latch `0xF06F00A0`: writable RAM-like MMIO; stage [5:0], substage [11:6],
  attempt counter [15:12]. The ROM writes it; model it as plain storage (nice for diagnostics,
  not required for boot).
- MPP block `0xF06F4000`, the misc/TPM init at `0xF06F4238`-driven peripheral: the ROM's
  `0xFFFF2D14` reads live I2C state. Supply the minimum MMIO state needed for this helper to
  complete and record those reads and writes. Keep the ROM code intact.

## 5. Acceptance tests (record serial output and the final PC/stage)

1. **Factory image** (`dumps/spi-mtd0-uboot.bin` at the flash window): the emulated UART must
   print `BootROM - 2.03`, …, `Found valid image at boot postion 0x000`, pass the SW auth (minutes
   of TCG time is fine), run the BLE, and reach the BL1 handoff (`0xFFFF0668` → jump to
   `0x04100000`). Getting to `NOTICE: Starting binary extension` proves the ROM core; getting
   past `0xFFFF1E68` proves the crypto; continue toward the TF-A/U-Boot banners.
2. **Fuse profile check**: boot the same factory image with a temporary, emulator-only profile
   whose rows 25-29 are zero. Confirm the ROM rejects the KAK digest. Restore the recorded fuse
   profile and confirm the factory boot progresses again. Keep the image file unchanged.
3. **Fuse readback and revocation check**: compare guest MMIO reads against the raw 64-row profile,
   including ECC and lock words. Log each read of rows 37-40 on the factory run; rows 37-39
   have `w0=1` and row 40 has `w0=0`, so the ROM selects CSK index 3. The secure latch read must
   independently return bit 0 set. If later firmware reads AP/CP LD banks, compare those reads
   with the provisional LD profile and record which bank was selected.

## 6. How to get there with QEMU (the point of this task — try QEMU first)

- **Stock-QEMU check is complete.** With QEMU 11.1.0, `-bios none` fails because it tries to
  open a ROM image named `none`. With that option removed, a raw `loader` can set the PC to
  `0xFFFF0000` using `cpu-num=0`, but QEMU's monitor reports `Cannot access memory` at that
  address on `virt`. Default `virt` starts this CPU at EL1; `-M virt,secure=on` starts it at EL3.
  The `virt` memory map still lacks the required ROM, SRAM, flash, UART, and fuse apertures, so
  proceed to the custom machine. Do not use `-bios none` or `-kernel none`.
- **Build the custom QEMU machine.** Put the machine source and a reproducible build recipe in
  this device directory. Instantiate one Cortex-A72 with EL3 enabled and start CPU0 at the ROM
  reset vector. Map the 64-KiB ROM, 512-KiB SRAM, 16-MiB erased flash window populated with
  the 2-MiB factory image, and low DRAM around the firmware load addresses. Expand DRAM for
  later firmware while leaving MMIO/ROM apertures visible. Wire 16550-compatible UART0 at
  `0xF0512000` with register spacing of 4 bytes (`LSR` at `+0x14`) to a QEMU chardev. Model the
  §4 straps, descriptor, secure latch, and full HD/LD fuse profiles as guest-visible MMIO.
  Preserve the boot-progress latch's writes and return defined values on otherwise unused MMIO reads. Log unknown accesses so
  later device additions are trace driven. The ROM's MMU and exception code should run unpatched.
- **Use staged milestones.** First show a fetch from the ROM reset vector at EL3, then the
  UART banner, then fuse reads and factory authentication, then the image jump to BL1. A BL1,
  TF-A, or U-Boot banner may require additional CP0/AP806 peripheral and timer models; add them
  from observed accesses rather than treating the ROM-only map as sufficient. Compare each
  captured stage with the cold-boot serial reference.
- If QEMU proves genuinely impractical at some step, say precisely why and finish the step with
  the least-code fallback, but the mandate is: QEMU as far as it will go, C machine and all.
- **Keep the existing Unicorn emulator untouched** (`exploit/emulate_bootrom.py` is the baseline
  that already reaches the auth; `emulate_silicon.py` is a rough unfinished draft). The QEMU
  machine is a separate program with its own file(s).

## 7. Non-goals (explicit)

- No live-device work of any kind: no console sessions, no reboots, no `md.l`, no power. The box
  stays untouched.
- No flashing, no image building, and no edits to the dumps.
- Investigate additional peripheral behavior only when an observed emulator trace needs it.
- No documentation work beyond: your emulator's README/usage notes, the acceptance-run outputs
  saved as capture files, and a short results section. Do not rewrite PROGRESS/HANDOFF beyond a
  one-line pointer.

## 8. Where everything lives

- ROM dump + flash image + U-Boot env: `dumps/` (git-ignored; `manifest.jsonl`, `SHA256SUMS`).
- The private audit with every decode referenced above: `bootrom-audit.md` (git-ignored).
- The baseline Unicorn emulator: `exploit/emulate_bootrom.py` (read its header and MMIO setup
  for the existing fuse byte layout).
- U-Boot reference behavior: `uboot.md`, `uboot-reference-raw.txt`, and the capture files in §3.
- The factory U-Boot binary itself is in the flash dump at mtd0 offset `0x60000+` (it is the
  signed BL1 flow that loads it; reaching U-Boot execution in emulation is the stretch goal).

Target = a single command that boots `dumps/spi-mtd0-uboot.bin` in QEMU through factory
authentication and reaches the U-Boot banner, with recorded fuse reads and a short divergence
list against §3. Reaching BL1 is the first complete ROM milestone. Report the last reached stage
and the exact missing hardware behavior if later firmware cannot advance.

## Current emulator result

`as5114.c`, `build-qemu.sh`, and `run-qemu.sh` now implement the QEMU machine. `./run-qemu.sh`
reaches the factory U-Boot banner. `./run-qemu.sh --blank-kak` produces `Error: Wrong KAK key`,
and guest MMIO logs show reads of the recorded KAK and revocation rows. With the optional full
16-MiB flash dump, U-Boot verifies the ONIE FIT image, and Linux starts ONIE user space. The
serial output reaches `Please press Enter to activate this console.` and ONIE service discovery.
The guest reports missing secondary CPUs and management PHY, so this is a bootable ONIE console,
not a working virtual Ethernet switch. See `qemu-README.md` and `serial-qemu-onie.txt` for the
command, observed behavior, and remaining device gaps.
