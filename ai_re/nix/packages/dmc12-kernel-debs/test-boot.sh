#!/usr/bin/env bash
# Exercise an extracted arm64 image in a network-isolated Cortex-A57 VM.
# Requires qemu-system-aarch64, a static arm64 BusyBox, kmod and cpio.
set -euo pipefail
base=$(realpath "${1:?pass the dmc12-kernel-debs output directory}")
busybox=$(realpath "${2:?pass a static arm64 BusyBox executable}")
firewall=
if [[ -n ${3:-} ]]; then firewall=$(realpath "$3"); fi
probe=
if [[ -n ${4:-} ]]; then probe=$(realpath "$4"); fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
dpkg-deb -x "$base"/linux-image-[0-9]*.deb image
release=$(basename image/lib/modules/*)
mkdir -p initrd/{bin,dev,proc,sys}
install -m755 "$busybox" initrd/bin/busybox
cat > initrd/init <<'INIT'
#!/bin/busybox sh
set -eu
export PATH=/bin
/bin/busybox --install -s /bin
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t securityfs securityfs /sys/kernel/security
cat /sys/kernel/security/lsm
echo
for name in landlock lockdown yama apparmor bpf; do
    grep -Eq "(^|,)$name(,|$)" /sys/kernel/security/lsm
done
ip link set lo up
ping6 -c 1 -W 5 ::1
INIT
# Let host kmod resolve dependencies from the package. Include only the
# requested modules in the initramfs and exercise their actual init routines.
modules=(xt_hl ip6t_rt xt_conntrack xt_tcpudp nft_ct nft_compat nft_masq nft_fib_inet ip_set_hash_net
         wireguard vxlan bridge veth dummy tun sch_cake usbserial cp210x ftdi_sio
         dm_crypt btrfs xfs cifs nfs ipmi_devintf binder_linux mtdblock)
for name in "${modules[@]}"; do
    modprobe -C /dev/null -d "$tmp/image" -S "$release" --show-depends "$name"
done > dependencies
while read -r action path _; do
    [[ "$action" == insmod ]] || continue
    file=${path#"$tmp/image/"}
    [[ "$file" == lib/modules/"$release"/* ]] || exit 1
    [[ -e "initrd/$file" ]] && continue
    install -Dm644 "$path" "initrd/$file"
    module=$(modinfo -F name "$path")
    printf 'echo loading %s\ninsmod /%s\ntest -d /sys/module/%s\n' \
        "$module" "$file" "$module" >>initrd/init
done < dependencies
if [[ -n $probe ]]; then
    test "$(modinfo -F name "$probe")" = dmc12_probe
    install -m644 "$probe" initrd/dmc12_probe.ko
    cat >>initrd/init <<'INIT'
insmod /dmc12_probe.ko
test -d /sys/module/dmc12_probe
rmmod dmc12_probe
test ! -d /sys/module/dmc12_probe
echo DKMS_LOAD_PASSED
INIT
fi
# Optional unpacked trixie userspace. Only copy the firewall tools,
# shared libraries and packaged rules used by the guest.
if [[ -n $firewall ]]; then
    libs=usr/lib/aarch64-linux-gnu
    mkdir -p initrd/usr/sbin "initrd/$libs" initrd/run
    cp -a "$firewall"/usr/sbin/{ip6tables-nft,ip6tables-nft-restore,xtables-nft-multi} initrd/usr/sbin/
    cp -a "$firewall"/"$libs"/{xtables,ld-linux-aarch64.so.1,libc.so.6,libxtables.so.*,libmnl.so.*,libnftnl.so.*} "initrd/$libs/"
    ln -s ../usr/lib/aarch64-linux-gnu initrd/lib/aarch64-linux-gnu
    ln -s aarch64-linux-gnu/ld-linux-aarch64.so.1 initrd/lib/ld-linux-aarch64.so.1
    cp "$firewall/usr/share/ufw/before6.rules" initrd/before6.rules
    cat >>initrd/init <<'INIT'
export PATH=/usr/sbin:/bin
ip6tables-nft -N ufw6-logging-deny
ip6tables-nft-restore --noflush < /before6.rules
ip6tables-nft -A INPUT -j ufw6-before-input
ip6tables-nft -P INPUT DROP
ip6tables-nft -S ufw6-before-input
ping6 -c 3 -W 5 ::1
echo UFW6_PASSED
INIT
fi
cat >>initrd/init <<'INIT'
lsmod
ip link add test0 type dummy
ip link set test0 up
echo DMC12_VM_PASSED
poweroff -f
INIT
chmod +x initrd/init
(cd initrd && find . -print0 | cpio --null --quiet -o -H newc --owner=0:0) | gzip -1 > initrd.gz
timeout 180 qemu-system-aarch64 -machine virt -cpu cortex-a57 -m 1024 -smp 2 \
    -nic none -nographic -no-reboot -monitor none \
    -kernel "image/boot/vmlinuz-$release" -initrd initrd.gz \
    -append 'console=ttyAMA0 panic=1 oops=panic' </dev/null | tee boot.log
if [[ -n $firewall ]]; then grep -q '^UFW6_PASSED' boot.log; fi
if [[ -n $probe ]]; then grep -q '^DKMS_LOAD_PASSED' boot.log; fi
grep -q '^DMC12_VM_PASSED' boot.log
