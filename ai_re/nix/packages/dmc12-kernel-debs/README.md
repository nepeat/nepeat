# Debian kernel upgrades on the DMC-12

Build from the repository root on x86_64-linux or aarch64-linux with
`nix build ./ai_re#dmc12-kernel-debs`. The output includes versioned image
and headers packages and two metapackages under `tracking/`. The optional
`linux-libc-dev` lives in a separate output. To obtain it explicitly, use
`nix build './ai_re#dmc12-kernel-debs^uapi' -o result-uapi`.
On Debian with dpkg-dev installed, run
`bash ai_re/nix/packages/dmc12-kernel-debs/test-apt.sh result` to simulate
an upgrade with a temporary package index and dpkg database.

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
