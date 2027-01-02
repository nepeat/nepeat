#!/usr/bin/env bash
# Run as root inside a disposable arm64 trixie container. This installs the
# image before the headers so the image hook cannot mask a missing header hook.
set -euo pipefail
[[ ${container:-} == systemd-nspawn || -e /run/systemd/container || -e /.dockerenv || -e /run/.containerenv ]] || {
    echo "Run only inside a disposable test container" >&2
    exit 1
}
base=$(realpath "${1:?pass the dmc12-kernel-debs output directory}")
release=$(dpkg-deb -f "$base"/linux-image-[0-9]*.deb Package)
release=${release#linux-image-}
test "$(dpkg --print-architecture)" = arm64
test -x /etc/kernel/header_postinst.d/dkms
test ! -e "/lib/modules/$release/build"
src=/usr/src/dmc12_probe-1.0
mkdir "$src"
cat > "$src/dkms.conf" <<'EOF'
PACKAGE_NAME="dmc12_probe"
PACKAGE_VERSION="1.0"
BUILT_MODULE_NAME[0]="dmc12_probe"
DEST_MODULE_LOCATION[0]="/updates/dkms"
AUTOINSTALL="yes"
EOF
echo 'obj-m := dmc12_probe.o' > "$src/Makefile"
cat > "$src/dmc12_probe.c" <<'EOF'
#include <linux/module.h>
static int __init probe_start(void) { return 0; }
static void __exit probe_stop(void) {}
module_init(probe_start);
module_exit(probe_stop);
MODULE_LICENSE("GPL");
MODULE_VERSION("1.0");
EOF
dkms add "$src"
dpkg -i "$base"/linux-image-[0-9]*.deb
test ! -e "/lib/modules/$release/build"
dpkg -i "$base"/linux-headers-[0-9]*.deb

check_probe() {
    local probe
    dkms status -m dmc12_probe -v 1.0 -k "$release" | grep -F ': installed'
    probe=$(modinfo -k "$release" -n dmc12_probe)
    test "$(modinfo -F vermagic "$probe" | cut -d' ' -f1)" = "$release"
    echo "$1 $probe"
}

check_probe DKMS_AUTOINSTALL_PASSED
# DKMS 3.0 forgets the registration if prerm removes its only build.
dpkg -i "$base"/linux-image-[0-9]*.deb "$base"/linux-headers-[0-9]*.deb
check_probe DKMS_PASSED
