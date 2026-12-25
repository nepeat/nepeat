# DMC-12 on Debian: our standard-boot U-Boot + DMC-12 kernel debs + one-shot trials

Goal: a Debian DMC-12 reboots straight into the DMC-12 kernel (7.3.x) through our SPI U-Boot
(`#uboot-dmc12-stage3app`), with every new kernel tried once under the CPLD watchdog first.
First target: **overtime-contingency** (64.71.168.163, AS21903), a production router; unit id
not assigned yet (`u02` below is a placeholder).

| piece | where | does |
| --- | --- | --- |
| kernel debs | `#dmc12-kernel-debs` (`nix/packages/dmc12-kernel-debs`, `host` variant) | linux-image/-headers/(-libc-dev) 7.3.x with al_eth, DTB |
| `dmc12-trial-boot` 1.0.1 | `#dmc12-trial-boot-deb` (`nix/packages/dmc12-trial-boot`) | the boot config and trials, below |
| `debian/dmc12-kernel-install.sh` | here, run on the box | checks the debs against this host's needs, installs them + dmc12-trial-boot (kexec-tools never takes over reboots), runs `setup` |
| `spi-upgrade-linux.py` | here, run from a workstation | our U-Boot into IPXE + BOOT_MODE through `/dev/mtd0`; **vendor 4.19 kernel only** (whole-chip writable mtd0) |

## How the box boots under our U-Boot

The SPI build tries `bootflow scan -lb scsi0:1` if the default scan skips the
GPT root partition. U-Boot tries extlinux before the boot script on each partition.
- sda1 holds **no** `/boot/extlinux/extlinux.conf` (`setup` moves one aside) and holds
  `/boot/boot.scr` (`profiles/trial-boot`'s script + a default `sysboot`, built by Nix).
- `boot.scr`: request (`TRIALBT1` in LBA 2047)? → clear it, arm the CPLD watchdog (240 s), sysboot
  `/boot/dmc12/trial.conf` once. Otherwise (or if the trial won't start) disarm and sysboot
  `/boot/dmc12/extlinux.conf`, the **default** (entries: `/boot/vmlinuz-<v>`, initrd, DTB from
  `/usr/lib/linux-image-<v>/`, root=PARTUUID; default = `DEFAULT_KERNEL` or newest).
- In a trial (`trialboot=<nonce>`), `dmc12-trial-boot-verify.service` waits for the default
  gateway + sshd (180 s); pass: disarm, stay up; fail: reboot → default. `promote` makes it the default.
- Kernel debs regenerate the default via `/etc/kernel/postinst.d/zz-dmc12-trial-boot`; a new kernel is
  the default only while `DEFAULT_KERNEL` is empty (set it by `promote`).

Commands: `dmc12-trial-boot setup | update | stage REL [--reboot] | cancel | status | promote |
wdt-selftest | kexec REL | kexec-uboot [REL] | verify` (header of the script). Config
`/etc/default/dmc12-trial-boot`; history `/var/lib/dmc12-trial-boot/history`.
`kexec REL` is the trial without our U-Boot (watchdog armed, then kexec). `kexec-uboot` kexecs
into the RAM build of our U-Boot (`uboot-dmc12-chainload`, which has an arm64 Image header) with a
trial staged: it rehearses boot.scr, sysboot and the extlinux files on this disk without flashing.
A failure there may be the kexec entry, not the real boot path; a pass is strong evidence.

## Production router before migration (2026-12-20)

- **Boot:** factory U-Boot 2015.07 (SPI CS0, BOOT_MODE blank) → `bootcmd=run dmc12_bootnep`
  (custom env: preamble with `bootp`, `ext4load scsi 0:1 /boot/uImage`, `bootm … - 3b07010` =
  the vendor DT from the TOC, no initrd) → **vendor kernel 4.19.32-al** (2020), Debian 13.8
  userspace. Up 269 days. `/boot/vmlinuz-6.x` (5 stock Debian kernels) and grub/EFI files are
  leftovers that never boot here.
- **SPI:** mtd0 = CS0 (spi0.0), writable from Linux (flags 0xc00), 64 KiB erase blocks;
  BOOT_MODE slot, IPXE slots and our env window 0xf90000–0xfb0000 are blank (0xff), so our U-Boot
  would start on its built-in env. LBA 2047 of sda is zero. CPLD version **0x8a** (u01: 0x88).
- **Disk:** GPT, sda15 = 127 MB ext3 "ESP" at LBA 2048, sda1 = ext4 root (64bit, metadata_csum)
  at LBA 262144, 8.9 GB free.
- **What it does:** router/NAT between VLANs 10 (public 64.71.168.163/29, default route), 11
  (172.19.59.0/24: DHCP + TFTP server, route to 23.183.104.0/28) and 12; tailscale subnet router;
  ufw, fail2ban, apache, exim, zabbix agent, `fancontrol` (python, CPLD PWM over smbus i2c-4),
  48 CP2108 console ports (`ttyUSB*`; another admin has `screen /dev/ttyUSB2` open for 11 days).
  Several admins log in (other users' sessions were open during the review).
- **Broken today, caused by the 4.19 kernel (no modules):** `ufw.service` failed (the v6 rules
  load, v4 `limit` doesn't), tailscale can't add its `MARK` rules, `openipmi` failed.
  A kernel with full netfilter changes firewall behaviour: ufw and tailscale's rules start
  working. Expect that, and check the rule set after the first boot.

### Reboot risks that don't depend on the kernel (fix or check first)

1. **VLANs:** the `10-enp0s1.1x.netdev` files are dead (no `.network` has `VLAN=`). The VLANs come
   from `network-fix.service`: sleep 30, `/root/network-fix.sh` runs `ip link add … type vlan id
   10/11/12` + restarts networkd, which then configures them from `20-enp0s1.1x.network`. It works
   (did both March boots), and works on 7.3 too (`ip link add` autoloads `8021q`, `=m` in the host
   variant). Costs: ~30 s with no public IP per boot, so the trial verify (gateway ping, 180 s)
   waits it out. Clean fix, optional, owner's call: drop-in
   `/etc/systemd/network/10-netplan-enp0s1.network.d/vlans.conf` (`VLAN=enp0s1.10` …), then
   disable network-fix.
2. **Console ports by number:** `/dev/ttyUSBn` order is USB enumeration order. A new kernel can
   renumber them. Use `/dev/serial/by-id/…` or udev names.
3. **No console, no remote power known:** the box's own ttyS0 runs a getty; nobody here knows
   where it's cabled. Without a console or hands, a U-Boot or kernel that fails is an outage
   until someone is on site.

## What the kernel must have

Build: `nix build 'git+file://<repo>?dir=ai_re#dmc12-kernel-debs'` (7.3.x;
`packages/dmc12-kernel-debs`): `linux-image-<ver>` (raw `Image`, modules, al_eth +
dmc12_cpld_reset in `updates/` loaded by `modules-load.d`, the DTB under
`/usr/lib/linux-image-<ver>/amazon/`), `linux-headers-<ver>`, opt-in `linux-libc-dev`.
The **`host` variant** uses the Debian arm64 baseline with the DMC-12 board
requirements. The default output includes versioned packages and APT metapackages
under `tracking/`. The optional userspace headers are in the separate `^uapi` output.
See [build and upgrade notes](../../nix/packages/dmc12-kernel-debs/README.md).
The appliance's `minimal` (what the first debs had) lacks VLAN, TUN and iptables: this
host would lose its public address and firewall on it.

`dmc12-kernel-install.sh --check` enforces what this host needs (need = refuse, want = warn):
`MODULES`, `ARCH_ALPINE`, `SERIAL_OF_PLATFORM`, an AHCI driver, ext4, sd, **al_eth**, VLAN,
TUN, nf_tables + `NFT_COMPAT` + xt conntrack/addrtype/limit/mark, ip(6)tables, IPv6, EHCI/OHCI
PCI, CP210x, DesignWare I2C + pca954x + i2c-dev; warns on lm75, sp805, RTC, SPI NOR, sit, nbd,
md, kexec. `vmlinuz` must be `Image`/`Image.gz` (not EFI zboot); DTB `amazon/alpine-v2-dmc12.dtb`.

The image postinst also copies the DTB to `/boot/amazon/` for separate boot partitions.
Trial boots use per-release DTBs and `/boot/dmc12/*.conf` on the root partition (sda1).
Keep `/boot/extlinux/extlinux.conf` and `/extlinux/extlinux.conf` absent so U-Boot runs `boot.scr`.

On the mainline kernel `/dev/mtd0` is a DT partition (and 4 KiB erase), so
`spi-upgrade-linux.py` runs **only on the vendor 4.19 kernel**; after the switch, SPI updates
would go through `dmc12-firmware`, which needs the firmware windows that only the NixOS
board module adds to the DT. Open: put those windows in the Debian DTB.

## Serialless plan (each step's fallback in brackets)

Use the full release printed by `--check` in the trial commands below.
The examples use `7.3.9-dmc12.2`. See the [Debian unit log](PROGRESS.md)
for the tested release and the IPv6 issue on the original 7.3.9.

1. Optional: the VLAN drop-in (risk 1); if done, prove it with a vendor reboot first.
   `spi-upgrade-linux.py --unit u02 --host … backup` + `status` (read-only).
2. Copy the kernel debs + `dmc12-trial-boot_1.0.1_arm64.deb` + `debian/` over;
   `sudo ./dmc12-kernel-install.sh --check <dir>`, then without `--check`. Factory boot unchanged.
3. `sudo dmc12-trial-boot wdt-selftest` (CPLD 0x8a is unverified; arm/count/disarm, no reset).
4. `sudo dmc12-trial-boot kexec 7.3.9-dmc12.2` → verify [watchdog → board reset → factory U-Boot → vendor
   4.19]. Check VLANs, firewall (ufw rules start working: zabbix :10050 / apache :80 may become
   blocked), tailscale, console ports, fans. Then `reboot` (back to vendor; proves the fallback).
5. `sudo dmc12-trial-boot kexec-uboot 7.3.9-dmc12.2` [same fallback]. Then `reboot` back to vendor.
6. From the vendor kernel: `spi-upgrade-linux.py … install --proven-on u01` (dry run), then
   `--write --console-plan "…"`; then `sudo dmc12-trial-boot stage 7.3.9-dmc12.2 --reboot`.
   [**none serialless**: the default is the same 7.3.9-dmc12.2, and only a running vendor Linux can roll
   BOOT_MODE back. If the selfinit U-Boot or its cold al_eth/PCIe init fails on this unit: UART, `u`
   at stage3 → factory U-Boot → `run dmc12_bootnep` → `rollback --write`.]
7. On the verified trial: `dmc12-trial-boot promote`.

What step 6 still risks after 4 and 5 pass: the selfinit build's own hardware init (external PCIe /
USB, MUIO, SerDes) on this unit (CPLD 0x8a vs u01's 0x88), al_eth board params from a cold
boot, and the first boot of that exact payload on a disk other than u01's.

### Pre-flash checklist (step 6)
- [ ] `/var/lib/dmc12-trial-boot/history`: kexec trial **and** kexec-uboot trial verified for this release
- [ ] the kexec trials came back with all three VLANs (network-fix or the drop-in)
- [ ] `dmc12-trial-boot status`: default = the release, request idle; `/boot/boot.scr` present, no `/boot/extlinux/extlinux.conf`
- [ ] `spi-upgrade-linux.py status`: `cs0_now: matches model`; console users told; UART reachable if it goes wrong

## Owner decisions

1. Unit id for this box, and whether its dumps (CS0/CS1, serial) belong in this repo.
2. Whether to replace network-fix.service with the VLAN drop-in (and who tells the other admins).
3. Who/what recovers a failed first SPI boot (console cable, remote hands, a switched PDU).
