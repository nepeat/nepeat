# AS5114-48X factory U-Boot

Read-only survey 2026-11-18 from the console. Raw output: [uboot-reference-raw.txt](uboot-reference-raw.txt)
(version, bdinfo, help, i2c, pci, map, tsen, fuse/OTP reads, scsi); full env in
`uboot-printenv-private.txt` (git-ignored: it has the ONIE dropbear host keys). Same vendor
base as the [TN48M](../delta-tn48m/uboot.md), one major version newer; differences are noted here.

## build
`U-Boot 2019.10-10.0.0-gfdfdb3a4-dirty (Mar 09 2021 - 02:29:58 +0000) - 10.3.3.0.3`, Linaro gcc 7.5.0,
ATF/BL31 v2.2 Marvell-10.0.0 (Mar 1 2021), mv_ddr 14.0.0. The env's `ver` names another build
(g8ae0710, 10.3.3.0.7): stale env. The control DTB is Marvell's `armada7040-db` (model "DB-88FA7040"),
not a board DTB: it lists a pca953x at bus 0 0x21 that isn't there, hence "Error reading output
register" at every boot and `gpio status` failing.

## getting a prompt
- "Type password to STOP autoboot", `bootdelay=10`. **Password `@wa23`** (verified 2026-11-18), typed
  a key at a time, no Enter. Prompt `Marvell>> `. `bootstopkey`/`bootdelaykey` are unset, so the
  compiled default (mtd0 0x16223d) applies. Don't set them.
- Over consoled: `--prompt 'Marvell>>'` (no spaces in the pattern; see PROGRESS gotcha).

## what is enforced
- Control DTB `/signature/ihm_dent_image_signing`: `required = "conf"`, sha1,rsa2048,
  **k-sha256-fp `3f66d8e8…6c92`, the same Amazon IHM DENT key as the TN48M**. So `bootm` of a FIT
  needs an Amazon-signed config.
- **`booti` of an unsigned raw Image is not checked** (proven 2026-11-18: ONIE's kernel unzipped from its
  FIT, booted with `booti 0x30000000 0x50000000:${is} 0x10000000`, came up normally). `go`, `sysboot`,
  `pxe` and `bootefi` are in the build too (bootefi untested; the TN48M's 2018.03 EFI was broken).
- **Secure boot is fused and locked, with the TN48M's KAK.** AP806 HD OTP (`md.l 0xf06f9000 0x100`): rows
  25-29 = KAK digest `624316115d497405d54788939e5b71f3b62054c5497c6754681ce773b552d80b`, which is the sha256
  of the 524-byte KAK field at mtd0 0x5c008 and identical to the TN48M's; rows 30/31 flash_id `c0dec0de` /
  box_id `de8de800`; rows 37-39 = 1 (CSK revocation: the live CSK is index 3). All have the lock bit set. Row 0 is
  blank here (the TN48M has a value there). Map and method: [TN48M efuse.md](../delta-tn48m/efuse.md).
  So SPI U-Boot can't be replaced; chainload instead.
- LD blocks: AP LD0 `000c0000 1a100002 6a712818 000a6a6a 0 0 00000080 0`, CP LD0 `0003420f 3a53ee86 0…`.

## BootROM: same as the TN48M
`md.l 0xfff00000 0x4000` (twice) and the top mirror `md.l 0xffff0000 0x4000` all give the same 64 KiB,
sha256 `c79632ea306ff2896a620d39e66ba1dea1132f0c474bd4166162f33dde1ca787` = the TN48M's
`ap806-bootrom.bin` (2026-11-18). Saved as `dumps/ap806-bootrom.bin` (git-ignored: Marvell code). IO window 0
(0xf06f0000) = `0000fff1`, as on the TN48M. So the ROM analysis in [TN48M bootrom.md](../delta-tn48m/bootrom.md)
(debug monitor, UART fallback, secure-boot checks) applies here unchanged; and with the same KAK fused, an
image signed for one box passes the ROM on the other. CP110 IOROM (1.07) still not located or dumped.

## board facts from U-Boot
- DRAM bank 0 0x0 + 3 GiB, bank 1 0x1_0000_0000 + 5 GiB. U-Boot at 0x7fefe000, stack ~0x7f5e91b0, so keep
  RAM staging below 0x7f000000. `loadaddr=0x20000000`, `ramdisk_addr_r=0x8000000`.
- I2C probe: bus 0 (`i2c@701000`) 0x48 0x49 0x4b 0x4c 0x56 (TLV EEPROM) 0x5e; bus 1 (`i2c@701100`) 0x6a,
  0x71-0x76 (likely the SFP mux tree); bus 2 (AP `i2c@511000`) 0x40 (likely the CPLD). Not yet identified.
- SATA: `scsi reset` finds ADATA_IM2S3164-0 (rev S180), 62,533,296 sectors. p1 (ext4) holds
  `arm64-accton-as5114-48x-r0.itb` (ONL loader FIT) + `boot-config`.
- PCIe: the ASIC link is **up on a cold boot, down after a warm reset** in U-Boot. ONIE's Linux retrains it
  and sees `11ab:cc1e` either way.
- `tsen`: AP 30 °C, CP 33 °C idle in U-Boot.
- `imxtract` of the ONIE kernel fails ("inflate() returned -5": its output buffer is too small); use
  `fdt get addr/size` on `/images/<name>` + `unzip` instead. FIT config `accton_as4224`, images `kernel`
  (gzip), `initramfs`, `dtb`.

## dangerous commands in this build (never without asking)
`fuse prog`, `SatR write/default`, `sar`, `avs`, `bubt`, `sys_eeprom`, `hw_info store`, `saveenv`,
`env` writes, `sf write/erase/update/protect`, `ext4write`, `gzwrite`, `mtd` writes, `nvme`/`scsi` writes,
`mw/mm/nm` on device registers.
