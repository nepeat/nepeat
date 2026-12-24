# NixOS on the BlueField-2 (plan, 2026-12-16: nothing built)

Goal: a NixOS system for the card's Arm cores, delivered the same way NVIDIA's
Ubuntu is (a BFB pushed with `bfctl boot`), then updated with
`nixos-rebuild --target-host` over the network, so reflashing is rare.

## what the stock BFB tells us (bf-bundle-3.6.1-20, read with `bfctl bfb info` + dd)

- Firmware images (ids 1-52: bl2/bl31/bl32, certs, PSC, DDR blobs, the UEFI
  capsule) are NVIDIA-signed. The chip is **"lifecycle GA Secured"**: BL2/BL31
  must stay NVIDIA's. We copy those images unchanged, never rebuild them.
- Linux part = three images we can replace:
  - 62 `image`: arm64 `Image`, gzip (10.8 MB → 47 MB)
  - 63 `initramfs`: gzip cpio (1.47 GB: the installer *and* the Ubuntu rootfs it unpacks)
  - 59 `boot-args`, two variants:
    - v0: `console=ttyAMA1 console=hvc0 console=ttyAMA0 earlycon=pl011,0x01000000 earlycon=pl011,0x01800000 initrd=initramfs`
    - v2 (BF3): `console=hvc0 console=ttyAMA0 earlycon=pl011,0x13010000 initrd=initramfs`
- 57/58 `boot-desc`/`boot-path`: "Linux from rshim",
  `VenHw(F019E406-8C9C-11E5-8797-001ACA00BFC4)/Image`. UEFI's RShim boot
  device loads `Image` + `initramfs` from the stream.
- `hvc0` is the TMFIFO virtio console: what `bfctl console` shows once Linux runs.
- **UEFI Secure Boot is on** ("EFI stub: UEFI Secure Boot is enabled"). A
  NixOS kernel won't be accepted until we deal with that (below). This is the
  first real risk.

## the pieces

1. **Kernel**: nixpkgs `linux_6_x` (aarch64), plus config for the BlueField
   drivers that are upstream and ACPI-matched (UEFI gives ACPI, there's no DT):
   `MLXBF_TMFIFO` (console + net over RShim), `MLXBF_GIGE` (OOB port),
   `MLXBF_BOOTCTL`, `MLXBF_PMC`, `I2C_MLXBF`, `GPIO_MLXBF2`,
   `MMC_SDHCI_OF_DWCMSHC` (eMMC), `MLX5_CORE`(+`_EN`), `EDAC_BLUEFIELD`.
   Check: diff against the Ubuntu kernel's config (extract from the initramfs
   rootfs, `/boot/config-*`), to catch anything NVIDIA carries out of tree.
2. **Build host**: native aarch64-linux via nix-darwin's `linux-builder` VM on
   this Mac (same arch as the card, so no cross-compiling).
3. **BFB assembly** as a Nix derivation:
   - `fetchurl` the NVIDIA bundle by sha256 (never commit blobs).
   - extract the firmware images (ids 1-55, 57, 58).
   - rechain them with our `Image`, initramfs and boot-args using
     `mlx-mkbfb` (BSD-3, python).
   - `bfctl bfb info` checks the result in the build.
4. **Two image flavours**:
   - **`nixos-ram.bfb`**: kernel + an initrd holding the whole system (squashfs
     closure), root on tmpfs. Nothing touches the eMMC. The dev loop is
     `nix build && bfctl boot result/nixos-ram.bfb --yes` (~2 min push, already
     measured). We do this first.
   - **`nixos-install.bfb`**: same, plus an installer unit modelled on NVIDIA's
     `install.sh`: partition mmcblk0 (ESP + root), copy the closure in, install
     systemd-boot, `efibootmgr` entry, write the RShim log milestones
     ("DPU is ready") so `bfctl` sees the end, reboot.
5. **Config knobs** (where bf.cfg sat): plain NixOS options. Users/ssh keys,
   `hvc0` getty, OOB DHCP, hostname. The test password `bflabtest_42069_donotuse` here too.

## secure boot (pick one, decide before step 4)

- **a. disable it** in the UEFI menu (the new 4.17.1 UEFI prints "Press
  ESC/F2/DEL twice"; our console passes keys through). Fastest; check it sticks
  across a BFB push.
- **b. enroll our own keys** and sign with `sbsign`/lanzaboote. The proper
  route; the exact BF2 enrollment path (UEFI menu vs capsule) isn't verified yet.
- **c. shim**: no, it needs a Microsoft-signed shim with our cert.

## phases

| | what | done when |
|---|---|---|
| 0 | extract the Ubuntu kernel config and NVIDIA `install.sh` from this BFB (in build/research, not git) | config diff + installer notes in this file |
| 1 | secure boot decision (a first) | a stock-Ubuntu kernel still boots after toggling |
| 2 | `nixos-ram.bfb`: hvc0 login via `bfctl console` | `login:` on the console |
| 3 | OOB networking (`mlxbf_gige`, DHCP), sshd | `nixos-rebuild --target-host` works |
| 4 | `nixos-install.bfb` to eMMC + systemd-boot | survives `bfctl reset` |
| 5 | mlx5 / ConnectX side: rdma-core, OVS, mstflint (DOCA isn't in nixpkgs; leave it) | the 25G ports pass traffic |
| 6 | tmfifo network on the Mac side (PLAN.md PR 7) | ssh to the card with no cable |

## open questions

- Does NVIDIA's UEFI need anything from Ubuntu's ESP layout (e.g. their
  `/EFI/ubuntu` paths, UPVS boot entries) or does a plain systemd-boot entry do?
- Which Dell-specific things live in the Ubuntu image (the "0JNDCM" platform
  handling we saw in BL2/UEFI is firmware-side, so probably none)?
- BMC (BF-23.04-3) redfish boot overrides: can they get in the way of an
  eMMC boot entry we create?
