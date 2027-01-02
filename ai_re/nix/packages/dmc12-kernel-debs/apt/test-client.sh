#!/usr/bin/env bash
set -euo pipefail
[[ -f /run/.containerenv || -f /.dockerenv ]]
test "$(dpkg --print-architecture)" = arm64
export DEBIAN_FRONTEND=noninteractive
mkdir /tmp/apt-test
cd /tmp/apt-test
mkdir lists
opts=(-o Dir::Etc::sourceparts=- -o Dir::Etc::sourcelist="$PWD/owo.sources"
      -o Dir::State::lists="$PWD/lists" -o APT::Update::Error-Mode=any)

update() {
    local repo=$1
    cp "$repo/owo.sources" owo.sources
    if [[ $repo != /public ]]; then
        sed -i "s|https://apt.owo.me/|file:$repo/|" owo.sources
    fi
    apt-get "${opts[@]}" update
    cmp "$repo/dists/trixie/InRelease" lists/*_dists_trixie_InRelease
}

if [[ -d /public ]]; then
    update /public
    mapfile -t packages < <(grep '^Package: ' /public/dists/trixie/main/binary-arm64/Packages | cut -d' ' -f2)
    apt-get "${opts[@]}" download "${packages[@]}"
    test "$(find . -maxdepth 1 -name '*.deb' | wc -l)" -eq 5
    for file in /public/pool/main/*/*/*.deb; do
        cmp "$file" "$(basename "$file")"
        sha256sum "$(basename "$file")"
    done
    echo APT_PUBLIC_PASSED
    exit 0
fi

release() {
    dpkg-deb -f "$1"/pool/main/l/linux-image-[0-9]*/*.deb Package | cut -d- -f3-
}
old=$(release /old)
new=$(release /new)
test "$old" != "$new"
opts+=(-o APT::Sandbox::User=root)
menu=/boot/dmc12/extlinux.conf
printf "MODULES=list\nCOMPRESS=gzip\n" >/etc/initramfs-tools/conf.d/test
echo dummy >>/etc/initramfs-tools/modules
update /old
apt-get "${opts[@]}" -y --no-remove install dmc12-trial-boot
install -m644 /usr/lib/dmc12-trial-boot/boot.scr /boot/boot.scr
echo ROOT_SPEC=/dev/sda1 >>/etc/default/dmc12-trial-boot
apt-get "${opts[@]}" -y --no-remove install linux-image-dmc12 linux-headers-dmc12
grep -Fx "DEFAULT $old" "$menu"
expected=$new
if [[ $1 == pinned ]]; then
    echo "DEFAULT_KERNEL=$old" >>/etc/default/dmc12-trial-boot
    dmc12-trial-boot update
    expected=$old
fi
sha256sum "/boot/vmlinuz-$old" "/boot/initrd.img-$old" /boot/boot.scr \
    "/usr/lib/linux-image-$old/amazon/alpine-v2-dmc12.dtb" > old.sha256
update /new
apt-get "${opts[@]}" -y --no-remove --with-new-pkgs upgrade
sha256sum -c old.sha256
grep -Fx "DEFAULT $expected" "$menu"
grep -Fx "LABEL $old" "$menu"
grep -Fx "LABEL $new" "$menu"
test -s "/boot/initrd.img-$new"
test -d "/lib/modules/$new/build"
echo "APT_FALLBACK_PASSED $1"
