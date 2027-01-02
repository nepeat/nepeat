#!/usr/bin/env bash
set -euo pipefail
version=${1:?pass a kernel version, e.g. 7.3.11}
revision=$version-${2:-1}
[[ $version =~ ^7\.3\.[0-9]+$ && $revision =~ -[0-9]+$ ]]
abi=$version+deb14-arm64
mkdir "reference-$revision"
cd "reference-$revision"
url=https://raw.githubusercontent.com/NixOS/nixpkgs/nixos-unstable/pkgs/os-specific/linux/kernel/kernels-org.json
kernel=$(curl -fsSL "$url" | jq -er --arg v "$version" '."7.3" | select(.version==$v) | .hash')
upstream=https://cdn.kernel.org/pub/linux/kernel/v7.x
sha=$(curl -fsSL "$upstream/sha256sums.asc" | awk -v name="linux-$version.tar.xz" '$2 == name {print $1}')
test "$(nix hash convert --hash-algo sha256 --to sri "$sha")" = "$kernel"
nix store prefetch-file "$upstream/linux-$version.tar.xz" --expected-hash "$kernel"
podman run --rm --arch amd64 -v "$PWD:/work" -w /work docker.io/library/debian:trixie-slim \
    bash -euc '
    rm /etc/apt/sources.list.d/debian.sources
    printf "%s\n" "deb [arch=arm64] http://deb.debian.org/debian sid main" \
        "deb-src http://deb.debian.org/debian sid main" >/etc/apt/sources.list
    dpkg --add-architecture arm64
    apt-get -o APT::Update::Error-Mode=any update
    grep "^Date:" /var/lib/apt/lists/*sid_InRelease
    apt-get download "linux-base-$1:arm64=$2" "linux-modules-$1:arm64=$2"
    apt-get source --download-only --diff-only "linux=$2"
    ' bash "$abi" "$revision"
base="linux-base-${abi}_${revision}_arm64.deb"
packaging="linux_${revision}.debian.tar.xz"
for file in "$base" "$packaging"; do
    snapshot=https://snapshot.debian.org/file/$(sha1sum "$file" | cut -d' ' -f1)
    curl -fsSL "$snapshot" | cmp - "$file"
    echo "$file $snapshot $(nix hash file "$file")"
done
tar -xOf "$packaging" debian/patches/series | grep -i binder > binder
printf '%s\n' debian/export-symbols-needed-by-binder.patch \
    debian/android-enable-building-binder-as-module.patch | diff -u - binder
dpkg-deb -x "$base" base
dpkg-deb -x "linux-modules-${abi}_${revision}_arm64.deb" modules
sort "base/usr/lib/modules/$abi/modules.order" > expected
(cd "modules/usr/lib/modules/$abi"; find kernel -name '*.ko*' | sed -E 's/\.ko(\..+)?$/.ko/' | sort) > actual
diff -u expected actual
wc -l actual
