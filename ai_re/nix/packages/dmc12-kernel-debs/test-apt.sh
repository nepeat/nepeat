#!/usr/bin/env bash
set -euo pipefail
# Simulate an arm64 upgrade against local packages with a disposable APT
# database. Run as an unprivileged user on Debian with dpkg-dev installed.
base=$(realpath "${1:?pass the dmc12-kernel-debs output directory}")
release=$(dpkg-deb -f "$base"/linux-image-[0-9]*.deb Package)
release=${release#linux-image-}
tmp=$(mktemp -d /tmp/dmc12-apt.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
mkdir -p lists/partial cache/archives/partial repo
find -H "$base" -name '*.deb' -exec cp {} repo/ \;
if compgen -G 'repo/linux-libc-dev_*.deb' >/dev/null; then
  echo "kernel output would publish linux-libc-dev" >&2
  exit 1
fi
# Noble's linux-base has no linux-run-hooks. Requiring a newer release would
# leave both metapackages held back when the headers track the image.
for spec in kmod:34 linux-base:4.5ubuntu9 initramfs-tools:0.148.4 dmc12-trial-boot:1.0.1 \
    linux-libc-dev:6.12.122-1 linux-image-0.1.0:0.1.0-1+dmc12 linux-headers-0.1.0:0.1.0-1+dmc12 \
    linux-image-dmc12:0.1.0-1+dmc12 linux-headers-dmc12:0.1.0-1+dmc12; do
  printf 'Package: %s\nStatus: install ok installed\nArchitecture: arm64\nVersion: %s\nDescription: test\nMaintainer: Test <test@example.invalid>\n\n' "${spec%:*}" "${spec#*:}" >>status
done
echo "deb [arch=arm64] file:$tmp/repo ./" > sources.list
cat >apt.conf <<EOF
APT::Architecture "arm64";
APT::Architectures { "arm64"; };
Dir::Etc::main "-";
Dir::Etc::parts "$tmp/lists/partial";
Dir::Etc::sourcelist "$tmp/sources.list";
Dir::Etc::sourceparts "-";
Dir::State "$tmp";
Dir::State::status "$tmp/status";
Dir::Cache "$tmp/cache";
Dir::Log "$tmp";
EOF
export APT_CONFIG="$tmp/apt.conf"
idx="$tmp/lists/${tmp//\//_}_repo_._Packages"
# Use APT's local flat-file index name. No system sources or downloads.
(cd repo; dpkg-scanpackages . /dev/null) > "$idx"
apt-cache policy linux-image-dmc12
apt -s upgrade 2>&1 | tee plan
for p in linux-image-dmc12 linux-headers-dmc12 linux-image-$release linux-headers-$release; do
  grep -Fq "Inst $p " plan
done
if grep -E '^(Remv|Inst linux-libc-dev)' plan; then exit 1; fi
echo APT_UPGRADE_PASSED
