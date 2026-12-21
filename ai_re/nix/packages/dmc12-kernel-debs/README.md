# Debian kernel upgrades on the DMC-12

Build from the repository root on x86_64-linux or aarch64-linux with
`nix build ./ai_re#dmc12-kernel-debs`. The output includes versioned image
and headers packages and two metapackages under `tracking/`. The optional
`linux-libc-dev` lives in a separate output. To obtain it explicitly, use
`nix build './ai_re#dmc12-kernel-debs^uapi' -o result-uapi`.
On Debian with dpkg-dev installed, run
`bash ai_re/nix/packages/dmc12-kernel-debs/test-apt.sh result` to simulate
an upgrade with a temporary package index and dpkg database.

## Checking Debian module coverage

The host uses the [Debian arm64 baseline](../linux-alpine/debian-arm64.nix)
for Linux 7.3.9-1 (sid, the same upstream version as the Nix kernel).
This uses the Debian config and two Binder patches at build time only.
The board stays on trixie. No sid APT source belongs on the board.

When bumping kernels, use authenticated Debian indexes to refresh the
version, ABI, URLs and hashes of `linux-base-<ABI>` and the matching
`linux` source packaging tarball. Check the two Binder patches against
`debian/patches/series`. Compare `modules.order` to the files in
`linux-modules-<ABI>` after removing compression suffixes.

[check-modules.py](check-modules.py) runs during packaging. It requires
every Debian modular config option to be enabled and checks the staged
files and built-ins against Debian's manifests. Drivers may move between
modules and built-ins. It also checks that every entry in the new
`modules.order` is packaged. Board-specific drivers are checked separately.
For a manual audit, run it with the extracted Debian ABI directory, the
candidate's `/boot/config-<release>` and its `/lib/modules/<release>`.

The DMC-12 keeps SATA, ext4, the serial console, CP210x ports and SP805
watchdog built in. Loading `mtdblock` at boot preserves the flash block
devices while allowing Debian's alternative `mtdblock_ro` to be built.
Use one block driver at a time. Unlike Debian, the host optimizes for size,
omits debug info and BTF, uses a board-specific LSM order and ships
uncompressed modules inside a compressed deb. BTF-dependent tracing and
BPF features such as sched_ext are outside this module comparison.
Firmware, external hardware and service configuration need separate tests.

APT authenticates the archive. This build's individual modules have no
embedded signatures. Loading them taints the kernel and enforcing module
signatures would prevent the board drivers from loading. A future module
signing setup needs a kernel-trusted certificate and signatures on the
final in-tree and external modules. Keep the archive signing key separate.

### Boot smoke test

On a Linux builder with kmod, cpio and qemu-system-aarch64, use an
unprivileged scratch directory. On Debian with arm64 indexes available,
prepare trixie userland for the test as follows.

```sh
apt-get download busybox-static:arm64/trixie iptables:arm64/trixie \
  ufw/trixie libc6:arm64/trixie libxtables12:arm64/trixie \
  libmnl0:arm64/trixie libnftnl11:arm64/trixie
for deb in ./*.deb; do dpkg-deb -x "$deb" guest; done
bash "$repo/ai_re/nix/packages/dmc12-kernel-debs/test-boot.sh" \
  "$repo/result" guest/usr/bin/busybox guest
```

Set `repo` to the absolute Git root containing the build result. The
[VM test](test-boot.sh) boots the packaged image on a Cortex-A57 with
no external network, checks active LSMs, IPv6 loopback and module loads,
then applies trixie's UFW before6 rules with a default drop input policy.
Omitting the last argument skips the UFW portion. Confirm both
`UFW6_PASSED` and `DMC12_VM_PASSED` for a release. The VM does not emulate
Alpine PCIe, the 48 ports, CPLD reset or the hardware watchdog.

## Tracking new releases

This is for a provisioned Debian host with `dmc12-trial-boot` 1.0.1 or newer,
`/boot/boot.scr` on the root filesystem, and SPI U-Boot booting that script.
The signed archive includes the trial helper. A standard extlinux configuration
can take precedence over the script. Check the actual boot path on serial
before enrolling a new host.

The [trixie arm64 source](https://apt.owo.me/owo.sources) embeds its archive
key under `Signed-By`. Its OpenPGP fingerprint is
`D07FF380DA63A64F3D2A7DDDE65DAC3AC0958F9C`. On a provisioned board,
verify the download against this trusted checkout before installing it.

```sh
(
  set -eu
  tmp=$(mktemp)
  trap 'unlink "$tmp"' EXIT
  curl -fsS https://apt.owo.me/owo.sources -o "$tmp"
  echo "7f2c0b0b97ed13cabf80cfa37979602033222be9b9b357caa2a9ddce1ba63d4e  $tmp" | sha256sum -c -
  sudo install -m 0644 "$tmp" /etc/apt/sources.list.d/owo.sources
  sudo apt update
  apt -s install linux-image-dmc12 linux-headers-dmc12
)
```

Publish the versioned image and headers, both metapackages and the matching
trial helper together. Keep `linux-libc-dev` out of the feed to preserve
Debian's userspace headers. The Nix build alone does not publish packages.

Install `linux-image-dmc12` once, plus `linux-headers-dmc12` if needed.
`apt update` refreshes the index. `apt upgrade` can then install a new
versioned kernel through the metapackage. Check the proposed changes with
`apt -s upgrade`. Keep the known-good image installed and mark it manual
before an autoremove, for example `apt-mark manual linux-image-7.3.9`.

For an offline installation, copy the default output to the board, change
into the copy and run `apt -s install ./*.deb ./tracking/*.deb`. Verify that
the previous image stays installed and that the new image has a distinct
release name. Install with `sudo apt install ./*.deb ./tracking/*.deb`.
Future releases still need a repository or a fresh local copy.

## Boot selection

The kernel hooks regenerate `/boot/dmc12/extlinux.conf`. With
`DEFAULT_KERNEL=` and `MATCH='*'` in `/etc/default/dmc12-trial-boot`, the
helper selects the newest release that passes its image, initrd and board
DTB checks. A configured pin takes precedence. Inspect the menu after an
upgrade and before rebooting.

```sh
grep -E '^(DEFAULT|LABEL|  (LINUX|INITRD|FDT)) ' /boot/dmc12/extlinux.conf
```

The normal boot path does **not** arm the one-shot watchdog. An older menu
entry offers manual recovery over serial at 115200 8N1. If remote recovery
matters, pin the known-good release before upgrading and plan a supervised
trial. A new revision of the same kernel release replaces its files in place.
Only distinct kernel releases can have separate entries.
