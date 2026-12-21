#!/bin/bash
# dmc12-kernel-install.sh: install DMC-12 kernel debs (linux-image, -headers, dtb/firmware extras)
# on a Debian arm64 DMC-12 and set up /boot/dmc12/extlinux.conf for our SPI U-Boot's standard
# boot. Does NOT reboot, does NOT touch SPI. See ../debian.md.
#
#   sudo ./dmc12-kernel-install.sh [--check] [--with-libc-dev] [--hold] [--default] DEB|DIR...
#
#   --check          verify the debs (contents, kernel config vs this box's needs) and stop
#   --with-libc-dev  also install linux-libc-dev (default: skipped, Debian's stays)
#   --hold           apt-mark hold the installed kernel packages
#   --default        pin DEFAULT_KERNEL to this release in /etc/default/dmc12-trial-boot
#                    (default: the newest DMC-12 kernel is the default entry)
# Also installs dmc12-trial-boot_*.deb (given, or next to this script) and runs its setup.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
CHECK=0 LIBC=0 HOLD=0 PIN=0 debs=()
for a in "$@"; do
  case "$a" in
    --check) CHECK=1 ;; --with-libc-dev) LIBC=1 ;; --hold) HOLD=1 ;; --default) PIN=1 ;;
    -h|--help) sed -n 2,14p "$0"; exit 0 ;;
    *) if [ -d "$a" ]; then for f in "$a"/*.deb; do [ -e "$f" ] && debs+=("$(realpath "$f")"); done
       else debs+=("$(realpath "$a")"); fi ;;
  esac
done
die() { echo "dmc12-kernel-install: $*" >&2; exit 1; }
warn() { echo "dmc12-kernel-install: WARNING: $*" >&2; }
[ ${#debs[@]} -gt 0 ] || die "no .deb given"
[ "$(id -u)" = 0 ] || [ "$CHECK" = 1 ] || die "run as root"

# ---- the box ----------------------------------------------------------------------------
[ "$(dpkg --print-architecture)" = arm64 ] || die "not arm64"
model=$(tr -d '\0' < /proc/device-tree/model 2>/dev/null || true)
case "$model" in *DMC-12*) ;; *) die "device tree model '$model' is not a DMC-12" ;; esac
[ "$(findmnt -no TARGET -T /boot)" = / ] || warn "/boot is a separate mount; dmc12-trial-boot assumes it is on / (U-Boot reads partition 1)"
[ "$(findmnt -no FSTYPE /)" = ext4 ] || die "/ is not ext4 (U-Boot reads /boot from it)"
avail=$(df --output=avail -k /boot | tail -1)
[ "$avail" -gt 400000 ] || die "less than 400 MB free on /boot"

# ---- the debs ---------------------------------------------------------------------------
image= rel= install=()
for d in "${debs[@]}"; do
  pkg=$(dpkg-deb -f "$d" Package) arch=$(dpkg-deb -f "$d" Architecture)
  case "$arch" in arm64|all) ;; *) die "$d: Architecture $arch" ;; esac
  case "$pkg" in
    linux-libc-dev*) [ "$LIBC" = 1 ] || { echo "skip $pkg (use --with-libc-dev)"; continue; } ;;
    linux-image-*-dbg*|linux-image-*dbg) echo "skip $pkg (debug symbols)"; continue ;;
    dmc12-trial-boot*) ;;
    linux-image-*) [ -z "$image" ] || die "two linux-image debs: $image and $d"; image=$d ;;
  esac
  install+=("$d")
done
[ -n "$image" ] || die "no linux-image-* deb"
list=$(dpkg-deb -c "$image" | awk '{print $NF}' | sed 's|^\./|/|')
rel=$(echo "$list" | sed -n 's|^/boot/vmlinuz-||p' | head -1)
[ -n "$rel" ] || die "$image has no /boot/vmlinuz-*"
echo "kernel release: $rel   ($(basename "$image"))"
case "$(uname -r)" in "$rel") warn "this release is already running" ;; esac
grep -Fxq "/boot/config-$rel" <<< "$list" || die "$image has no /boot/config-$rel"
dtb_in=$(printf '%s\n' "$list" | grep -E '/amazon/alpine-v2-dmc12\.dtb$' || true)
if [ -z "$dtb_in" ]; then
  for d in "${install[@]}"; do
    dtb_in=$(dpkg-deb -c "$d" | awk '{print $NF}' | grep -E '/amazon/alpine-v2-dmc12\.dtb$' || true)
    [ -n "$dtb_in" ] && break
  done
fi
[ -n "$dtb_in" ] || die "no amazon/alpine-v2-dmc12.dtb in any deb (the mainline kernel can't boot on the vendor DT)"
echo "dtb: $dtb_in"

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
dpkg-deb --fsys-tarfile "$image" | tar -x -C "$work" --wildcards "./boot/config-$rel" "./boot/vmlinuz-$rel" \
  "./lib/modules/$rel/modules.builtin" "./usr/lib/modules/$rel/modules.builtin" 2>/dev/null || true
cfg="$work/boot/config-$rel"
[ -f "$cfg" ] || die "could not extract config-$rel"
# kernel format: raw Image or Image.gz (booti); EFI zboot can't be booted by booti
kimg="$work/boot/vmlinuz-$rel"
m2=$(od -An -tx1 -N2 "$kimg" | tr -d ' '); arm=$(od -An -tx1 -j56 -N4 "$kimg" | tr -d ' ')
if [ "$m2" = 1f8b ]; then echo "kernel: Image.gz ($(du -h "$kimg" | cut -f1))"
elif [ "$arm" = 41524d64 ]; then echo "kernel: Image ($(du -h "$kimg" | cut -f1))"
else die "vmlinuz-$rel is neither Image nor Image.gz (EFI zboot? set CONFIG_EFI_ZBOOT=n)"; fi
builtin=$(cat "$work"/lib/modules/"$rel"/modules.builtin "$work"/usr/lib/modules/"$rel"/modules.builtin 2>/dev/null || true)

# Requirements from this box's real use (debian.md, "What the kernel must have").
# level: need = refuse; want = warn.  y = built in only; ym = built in or module.
fail=0
req() {  # level  y|ym  SYMBOL  why
  v=$(sed -n "s/^CONFIG_$3=\(.*\)/\1/p" "$cfg")
  case "$2:$v" in y:y|ym:y|ym:m) return 0 ;; esac
  if [ "$1" = need ]; then echo "  MISSING CONFIG_$3=${v:-n} (need $2): $4"; fail=1
  else echo "  warn    CONFIG_$3=${v:-n}: $4"; fi
}
echo "kernel config check:"
req need ym MODULES          "Debian userspace + al_eth module"
req need y  ARCH_ALPINE      "SoC support"
req need y  SERIAL_OF_PLATFORM "console ttyS0 (8250 from the DT)"
req want ym SATA_AHCI        "root disk via PCI AHCI (0000:00:08.0 today)"
req need ym EXT4_FS          "root fs"
req need ym BLK_DEV_SD       "sda"
req need ym VLAN_8021Q       "enp0s1.10/.11/.12 carry every address of this router"
req need ym TUN              "tailscale0"
req need ym NF_TABLES        "iptables-nft (ufw, tailscale, fail2ban)"
req need ym NFT_COMPAT       "iptables-nft xt matches"
req need ym NETFILTER_XT_MATCH_CONNTRACK "ufw rules"
req need ym NETFILTER_XT_MATCH_ADDRTYPE  "ufw rules"
req need ym NETFILTER_XT_MATCH_LIMIT     "ufw rules (missing on 4.19 -> ufw.service failed)"
req need ym NETFILTER_XT_MARK            "tailscale ts-forward MARK (missing on 4.19)"
req need ym NF_CONNTRACK     "stateful firewall + forwarding"
req need ym IP_NF_IPTABLES   "iptables ipv4 tables"
req need ym IP6_NF_IPTABLES  "ip6tables (ufw6)"
req need ym IPV6             "v6 forwarding is on"
req need ym USB_EHCI_PCI     "Pericom EHCI -> the 48 console ports"
req need ym USB_OHCI_HCD_PCI "Pericom OHCI"
req need ym USB_SERIAL_CP210X "the CP2108 console ports (/dev/ttyUSB*)"
req need ym I2C_DESIGNWARE_PLATFORM "fancontrol (CPLD fan PWM over i2c-4)"
req need ym I2C_MUX_PCA954x  "i2c-4 behind the pca9548"
req need ym I2C_CHARDEV      "fancontrol uses /dev/i2c-* (smbus)"
req want ym SENSORS_LM75     "lm75/tmp75 temperatures for fancontrol"
req want ym ARM_SP805_WATCHDOG "reboot path (PSCI v0.1 has no SYSTEM_RESET)"
req want ym RTC_DRV_DS1307   "ds1339 RTC"
req want ym MTD_SPI_NOR      "/dev/mtd0 (spi-upgrade-linux.py, env tools)"
req want ym SPI_DESIGNWARE   "SPI NOR + TPM"
req want ym IPV6_SIT         "sit0 exists today"
req want ym BLK_DEV_NBD      "nbd devices exist today"
req want ym MD               "md personalities are loaded today"
req want ym KEXEC            "dmc12-trial-boot kexec from this kernel to a later one"
if grep -q al_eth <<< "$builtin" || grep -qE "/lib/modules/$rel/.*/al_eth(_rs)?\.ko" <<< "$list"; then
  echo "  al_eth: present"
elif printf '%s\n' "${install[@]}" | grep -q 'al-eth'; then
  echo "  al_eth: from a separate deb (check it is for $rel)"
else
  echo "  MISSING al_eth: not built in, no al_eth.ko in the image, no al-eth deb (no network = box lost)"; fail=1
fi
grep -qE '^CONFIG_(SATA_AHCI|SATA_AHCI_PLATFORM)=[ym]' "$cfg" || { echo "  MISSING any AHCI driver: no root disk"; fail=1; }
[ "$fail" = 0 ] || die "kernel is missing things this box needs (above); not installing"
[ "$CHECK" = 1 ] && { echo "check passed: $rel"; exit 0; }

# ---- install -----------------------------------------------------------------------------
# kexec-tools must never take over reboots (it would kexec past the firmware on every reboot).
echo 'kexec-tools kexec-tools/load_kexec boolean false' | debconf-set-selections
tb=$(ls "${debs[@]}" 2>/dev/null | grep -m1 '/dmc12-trial-boot_' || true)
[ -n "$tb" ] || for d in "$here"/dmc12-trial-boot_*.deb; do [ -e "$d" ] && tb=$d; done
[ -n "$tb" ] || die "no dmc12-trial-boot_*.deb (nix build ...#dmc12-trial-boot-deb)"
case " ${install[*]} " in *" $tb "*) ;; *) install+=("$tb") ;; esac
[ "$PIN" = 1 ] && pin_after=1 || pin_after=0
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${install[@]}"
grep -q '^LOAD_KEXEC=false' /etc/default/kexec 2>/dev/null || sed -i 's/^LOAD_KEXEC=.*/LOAD_KEXEC=false/' /etc/default/kexec 2>/dev/null || true
[ -f "/boot/initrd.img-$rel" ] || update-initramfs -c -k "$rel"
[ "$pin_after" = 1 ] && sed -i "s|^DEFAULT_KERNEL=.*|DEFAULT_KERNEL=$rel|" /etc/default/dmc12-trial-boot
dmc12-trial-boot setup
pk=()
for d in "${install[@]}"; do pk+=("$(dpkg-deb -f "$d" Package)"); done
[ "$HOLD" = 1 ] && apt-mark hold "${pk[@]}"

# ---- verify -----------------------------------------------------------------------------
echo "verify:"
for f in "/boot/vmlinuz-$rel" "/boot/initrd.img-$rel" "/usr/lib/linux-image-$rel/amazon/alpine-v2-dmc12.dtb" /boot/boot.scr /boot/dmc12/extlinux.conf; do
  [ -s "$f" ] || die "missing $f"; echo "  ok   $f"
done
grep -q "LINUX /boot/vmlinuz-$rel" /boot/dmc12/extlinux.conf || die "/boot/dmc12/extlinux.conf has no entry for $rel"
for m in ext4 sd_mod ahci; do
  sym=$(case $m in ext4) echo EXT4_FS ;; sd_mod) echo BLK_DEV_SD ;; ahci) echo SATA_AHCI ;; esac)
  if grep -q "^CONFIG_$sym=m" "$cfg"; then
    lsinitramfs "/boot/initrd.img-$rel" | grep -q "/$m.ko" || warn "$m is a module but not in the initrd: root may not mount"
  fi
done
echo "  default entry: $(sed -n 's/^DEFAULT //p' /boot/dmc12/extlinux.conf)"
echo "installed ${pk[*]}"
echo "Nothing boots this until our U-Boot is in SPI (spi-upgrade-linux.py) or a kexec trial: dmc12-trial-boot kexec $rel"
