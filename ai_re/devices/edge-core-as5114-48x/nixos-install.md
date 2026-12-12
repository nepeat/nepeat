# AS5114-48X: NixOS on the SSD

Installed 2026-11-19. It boots unattended from a cold power cycle: the factory U-Boot runs `nos_bootcmd`, which
does `sysboot` of p1's extlinux.conf (raw Image + initrd + DTB, no FIT signature check), then NixOS comes up.
Nix: `nix/configs/as5114` (system), `nix/modules/boards/as5114` (DTS + board), `nix/modules/platforms/armada-7040.nix`.

## What runs
- Linux 7.3.4 (stock nixpkgs `linuxPackages_latest`, cross-built), profile-appliance + profile-rebuildable.
- Mgmt eth0 (mvpp2, 88E1510 SGMII, MAC = TLV base `f8:8e:a1:94:83:00`) on DHCP: **10.60.2.163**. Root ssh with
  the usual keys (`sudo ssh root@10.60.2.163` from the build host). Serial ttyS0 autologin.
- `prestera_pci` loads linux-firmware FW 4.1.0 into the A385 ("Prestera FW is ready" ~13 s after boot).
  That gives 48 front-panel netdevs `eth1`-`eth48`, left unconfigured and down. All 8 GiB of RAM is visible
  (U-Boot memory fixup).
- SSD: p1 FAT `NIXOS_BOOT` 512 MiB = /boot, p2 ext4 `NIXOS_SD` = / (grown to 29 GB).
- Harmless boot noise: crypto-safexcel firmware missing (not shipped), `cpufreq-dt` double registration.

## Install (what was done)
1. `nix build path:./nix#as5114-sd-image -o devices/edge-core-as5114-48x/nixos-build/sd-image`. Image 2,481,655,808 B,
   sha256 `3d7032d1…21bd`. Build log: `nixos-build/as5114-sd-image-build.txt`.
2. SSD backup re-verified first: `dumps/ssd-sda-32GB.img.zst` sha256 and its decompressed sha256 matched the manifest.
3. From ONIE (`ssh root@<onie-ip>`): `onie-stop`, then stream it in:
   `cat img | ssh root@<onie-ip> 'dd of=/dev/sda bs=4M; sync'` (14.7 MB/s). Readback:
   `head -c 2481655808 /dev/sda | sha256sum` = image hash.
4. Manual boot first, at `Marvell>>` (`@wa23` + Enter), RAM-only env:
   `setenv kernel_addr_r 0x30000000; setenv fdt_addr_r 0x10000000; setenv ramdisk_addr_r 0x50000000; scsi reset;
   sysboot scsi 0:1 any 0x0f000000 /extlinux/extlinux.conf`
5. From NixOS, after checking that `/dev/mtd1` still equals `dumps/spi-mtd1-uboot-env-private.bin` (`02d147c5…`):
   `fw_setenv nos_bootcmd '<the line above>'`. New env sha256 `2d1a7bec…261a`.
6. Cold power cycle (lab plug 1): unattended boot to NixOS.

## Deploy / undo
- Update in place: `nixos-rebuild switch --flake path:./nix#as5114 --target-host root@10.60.2.163` (generations land in
  extlinux.conf; the factory U-Boot boots the default one).
- Back to ONIE: `fw_setenv nos_bootcmd true` (the as-received value). bootcmd falls through to ONIE whenever sysboot fails.
- Restore the DENT disk: `zstd -dc --long=27 dumps/ssd-sda-32GB.img.zst | ssh root@<onie-ip> 'dd of=/dev/sda bs=4M'`.

## Open
- EFI path (chainload `uboot-as5114-chainload` → systemd-boot, as on the TN48M). Needs a systemd with its bootloader,
  which profile-appliance turns off.
- Front panel: port map / SFP cages (PCA9548 tree on cp0 i2c1), CPLD (AP i2c 0x40), fans (CPLD; no driver yet).
- Trimmed kernel (stock nixpkgs config for now).
