# AS5114-48X handoff (2026-11-19)

Present state only. Journal: [PROGRESS.md](PROGRESS.md). Bootloader facts: [uboot.md](uboot.md).
Sibling with the same SoC, BootROM, signing key and password: [TN48M](../delta-tn48m/PROGRESS.md).

## the box right now
- Edgecore AS5114-48X-O-AC-F, S/N 511448X2127097. Armada 7040, 8 GiB, Prestera Aldrin2 behind an A385 co-CPU, 32 GB SATA SSD.
- **Runs NixOS from the SSD** (2026-11-19), booted unattended by the factory U-Boot (`nos_bootcmd` = sysboot of
  p1 extlinux). Mgmt eth0 DHCP 10.60.2.163, `sudo ssh root@10.60.2.163`. prestera FW 4.1.0 loaded; 48 front ports
  exist, unconfigured. [nixos-install.md](nixos-install.md) has deploy and undo (`fw_setenv nos_bootcmd true` → ONIE).
- The DENT disk is gone from the SSD; it's in `dumps/ssd-sda-32GB.img.zst` (verified). U4 is factory, the SPI env
  differs only in `nos_bootcmd`, and U36 has never been written.
- The 2nd CPU (A385) is readable from Linux over PCIe: [a385-pcie.md](a385-pcie.md).
- Only the management port is cabled. This device directory is still untracked in git (see below).

## access
- Console: DMC-12 port 48, 115200 8N1, consoled label is still `as7760` (not renamed; the AS7760's own
  docs still claim P48 and plug 1 — fixing that labeling is still open): `sudo ssh -t console@10.60.2.10 as7760`.
  Scripted: `run as7760 --take --prompt 'ONIE:/.*#' CMD` or `--prompt 'Marvell>>'`. **No spaces in the
  prompt pattern** (consoled re-splits arguments on them).
- Power: `lab-power 1 status|on|off`.
- U-Boot prompt: at "Type password to STOP autoboot" send `@wa23` **then Enter** (keys alone without
  a following Enter missed autoboot-stop on 2 of 3 tries).
- NixOS: `sudo ssh root@10.60.2.163`; ttyS0 autologin. ONIE (when booted): `ssh root@<ip>` works without a
  password, and there is a root shell on serial after pressing Enter. Bulk transfer pattern: `nc -l -p PORT < file` on the
  box, `nc 10.60.2.164 PORT | head -c SIZE` on the host (same pattern as the TN48M).

## recovery
- Verified dumps in `dumps/` (git-ignored; `manifest.jsonl` + `SHA256SUMS`): the three SPI partitions,
  the full 16 MiB SPI image, the whole SSD (zstd), and the AP806 BootROM.
- SoC secure boot is fused and locked to Amazon's key (confirmed: same KAK digest as the TN48M).
  Factory mtd0 is `dumps/spi-mtd0-uboot.bin` (sha256 `b6949693…a01c`). **The boot NOR is U4.** External
  restore recipe (used 2026-11-19): `flashrom -p ch341a_spi -c "MX25L12835F/MX25L12873F" -l
  dumps/u4-restore/layout.txt -i mtd0 -w dumps/spi-full-16MiB-private.bin`, then two full reads. Before the restore: Two CH341A reads (`dumps/u4-ch341a-read{1,2}.bin`, flashrom `-c
  "MX25L12835F/MX25L12873F"`, read-only) are identical (sha256 `bd69ec9a…61b3`); 0x200000+ equals the verified
  mtd1+mtd2 dumps, and the first 2 MiB differs from factory mtd0 in exactly the 6 PoC bytes (sha256
  `207136a4…678b`, CRC `d01fea27`). Restoring = writing factory mtd0 to U4 0x0-0x1fffff; needs owner go-ahead.
  **Do not write U36**: it holds a separate Armada 38x / U-Boot 2013.01 image (`dumps/u36-ch341a-full-1.bin`,
  sha256 `3efc5f26…78948`); it is the 2nd CPU (A385) that the 7040 sees as PCIe `11ab:cc1e`, see [u36-a385.md](u36-a385.md). `flashrom`, `ch341eeprom`,
  `minipro` and `usbutils` are already in the root devshell; use 3.3 V, never the 1.8 V adapter.

## gotchas (safety-relevant, keep applying)
- Don't read 0x4000000-0x43fffff from Linux via `devmem`: raised SError + kernel oops three times already
  this session (harmless — tainted kernel, reboot clears it — but don't repeat it without discussing first).
- `imxtract` can't unpack the ONIE kernel (buffer too small); use `fdt get addr/size` + `unzip` instead
  (recipe in [uboot.md](uboot.md)).
- The ASIC's PCIe link shows down in U-Boot after a warm reset, up after a cold boot; Linux retrains it
  either way, so this hasn't blocked anything.

## where the BootROM thread stands
A static, read-only audit of the AP806 BootROM (identical binary to the TN48M's, confirmed by hash) is
written up in a git-ignored, private file in this directory (not linked from here on purpose). It documents
the ROM's boot flow and efuse semantics at a level the owner wanted kept off any public branch pending a
disclosure decision, since this ROM ships in many Marvell Armada 7K/8K products, not just this one. The
2026-11-19 failures are now understood: **the pre-auth stack overwrite itself is proven to fire on
silicon** (the exception reports cannot be produced by the clean checksum-failure path), and both
faults were inside the payload code — the monitor's own path, and the direct image's ROP never
restoring w23 (the BLE got a garbage argument). A **trampoline PoC** (`exploit/make_trampoline_image.py`)
dodges both mechanisms and is verified end-to-end in the emulator (`exploit/model_trampoline.py`):
hijack → SRAM trampoline → secure-byte clear → rejoin → unsigned image at 0x04100000, with the
slot-zeroed fallback reproducing the exact silicon PC=0 signature. **It is untested on hardware.**
The next test needs owner approval, the practiced CH341A restore staged, and a direct (non-consoled)
serial capture; the private audit doc has the checklist and the failure-time latch read
(`md.l 0xf06f00a0` before any recovery boot). Earlier history: PROGRESS.md, 2026-11-19 entries.
