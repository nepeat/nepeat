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
The trial helper is a separate prerequisite. A standard extlinux configuration
can take precedence over the script. Check the actual boot path on serial
before enrolling a new host.

Publish the versioned image and headers **and** both metapackages to a signed
APT repository configured on the host. Keep `linux-libc-dev` out of that feed
to avoid replacing Debian's userspace headers. This build does not publish
packages or change APT sources.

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
