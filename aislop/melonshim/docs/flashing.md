# how BlueField flashing works (research, 2026-12-16)

sources: rshim-user-space (pinned `a0e15b6` + full history), the last
`scripts/bfb-install` before it moved to doca-installer (removed in
`5ed7ad5`, 2026-09-17), `Mellanox/bfscripts` (`mlx-mkbfb`, `bfcfg`,
`bfrshlog`), `Mellanox/bfb-build` (installer `install.sh`), NVIDIA BSP docs.

## the short version

"flashing" a BlueField over RShim is not writing flash from the host. the
host **boots the card from a stream** and the stream contains an installer:

1. host selects RShim boot (`BOOT_CONTROL = 0`), stops the Arm watchdog,
   resets the chip;
2. the boot ROM reads the **BFB** from the boot FIFO: ATF (BL2R, BL2, BL31),
   certs, DDR images, UEFI (BL33), then a Linux kernel + initramfs;
3. the initramfs runs `install.sh`, which partitions and writes the eMMC,
   updates the ATF/UEFI boot partitions (`bfrec`), optionally NIC firmware
   (`mlxfwmanager`, unless `WITH_NIC_FW_UPDATE=no`), applies `bf.cfg`, and
   reboots into the installed OS;
4. progress is reported through the **RShim log** (not the console), ending
   in one of `Rebooting...`, `DPU is ready`, `Linux up`, `CRITICAL ERROR`
   (bfb-install's exit filter).

so the host's job is: push bytes reliably, append config, watch the log and
console. everything dangerous happens on the Arm.

## BFB format (`mlx-mkbfb`)

a sequence of images, each = 24-byte little-endian header + data padded with
zeros to 8 bytes:

| word | bits | field |
|---|---|---|
| w0 | 0..31 | magic `0x13026642` ("Bf^B^S") |
| w0 | 32..35 / 36..39 | major (1) / minor (<= 2) |
| w0 | 44..47 / 48..51 | next / current image version (minor 2) |
| w0 | 52..55 | header length / 8 (= 3) |
| w0 | 56..63 | image ID |
| w1 | 0..31 | image length (padding not included) |
| w1 | 32..63 | CRC-32 (zlib) over data **and** padding |
| w2 | 0..63 | bitmap of image IDs that still follow |

IDs: 1 BL2, 3 BL31, 5 BL33 (UEFI), 6..15 certs, 29 sys (part number/PSID),
30 BL2R, 32..35 DDR, 41 NIC FW, 48/49 golden images, 50 version info,
52 UEFI capsule, 54 ramdisk, 55..61 UEFI boot options (acpi, dtb, desc,
path, **59 boot-args**, timeout, tests), 62 boot image (kernel), 63 initramfs.
the full table is in `mlx-mkbfb`'s `image_list`.

this means a BFB can be **checked offline** (magic, versions, CRC of every
image, following-bitmap consistency) before anything touches the card.

## bf.cfg

- local bfb-install: `cat bfb bf.cfg [rootfs] > /dev/rshimN/boot`. plain
  text appended after the last image, in the same stream.
- flat/PLDM bundles instead re-pack it as the boot-args image
  (`mlx-mkbfb --boot-args bf.cfg`).
- the installer applies it (`bfcfg`, UEFI variables, `bfb_pre_install` /
  `bfb_modify_os` / `bfb_post_install` hooks). typical keys: `ubuntu_PASSWORD`
  (a hash), `WITH_NIC_FW_UPDATE`, `NIC_FW_RESET`, network settings.
- the default Ubuntu BFB **forces a password change on first login** unless
  bf.cfg sets one.

## RShim log (`rshim_log.c`)

a ring the Arm firmware / `bfrshlog` writes into, readable from the host:

- take `RSH_SEMAPHORE0` (ch1 0x0028): reading returns 0 when acquired;
- `RSH_SCRATCH_BUF_CTL` (0x0600) low 7 bits = number of words; set it to 0
  to rewind, then read `RSH_SCRATCH_BUF_DAT` (0x0610) word by word;
- each entry: header word (module 63:60, type 59:56 (1 panic, 2 exception,
  4 msg), length in words 54:48, 32-bit arg 47:16, has-arg 15:8, level 7:0
  (INFO/WARN/ERR/ASSERT)), then `length` words of NUL-padded text;
- write CTL back (0 for clear-on-read, else the old index), release the
  semaphore by writing 0.

it is a 128-word window. bfb-install polls it every second with clear-on-read
on. it needs register **writes**, so it belongs behind ownership.

## things bfb-install does that matter for us

- `BOOT_TIMEOUT` (rshim default 150 s here, 300 s in our pinned core): a
  no-progress limit while pushing.
- BF2 register overrides (`apply_chip_settings`): boot FIFO 0x10488/0x10408,
  scratchpad2 0x10c28, SWINT 0x10318, breadcrumb1 0x10518. the
  *deferred/runtime upgrade* path (`BOOT_RESET_SKIP`, SP2 bit 2, SWINT2) is
  for upgrading a running OS without reset. **out of scope for now**.
- NIC mode check is BF3-only.
- bfb-install itself is deprecated; DOCA 3.5 (2026-07) was the last to ship
  it, replaced by doca-installer. the wire protocol did not change.

## where to get a BFB for this card

NVIDIA's DOCA downloads (`bf-bundle-<doca>_<bsp>_ubuntu-22.04_prod.bfb`,
roughly 1-1.5 GB; a firmware-only BF-FW-Bundle also exists). BF2 support in
recent DOCA needs checking against the release notes before picking one
(DOCA 2.9 is an LTS line for older hardware). the card currently runs
ATF/UEFI 4.0.2 (2023-05). **not downloaded; your call which.**

## what this means for bfctl

| command | needs | risk |
|---|---|---|
| `bfctl bfb info FILE` | host only | none: offline parse and CRC check |
| `bfctl log` | DEXT: semaphore + scratch-buf reads/writes | low: upstream does it every second during installs |
| `bfctl boot FILE [--cfg bf.cfg] --yes` | DEXT: boot begin/write/finish/abort with bulk transfer | high: this re-images the card |

throughput is the open question: a 1.5 GB BFB is ~190 M 8-byte MMIO writes.
the timer-driven path (509 words per 10 ms tick) would take an hour; the
write call has to loop on FIFO credit itself, and bulk data has to arrive by
memory descriptor, not 4 KiB inline structs.
