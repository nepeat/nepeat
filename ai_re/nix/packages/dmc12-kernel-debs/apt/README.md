# Publishing the DMC-12 kernel

Run one publisher at a time, as an unprivileged user, in `nix develop`
from `ai_re`. Use a Linux x86-64 host with rootless Podman, arm64 binfmt,
cpio, GnuPG (`gpg`, `gpgv`, `gpgconf`), jq and OpenBao. No step connects to
a board. On an unpinned host an APT upgrade can change the next boot default.
Do not install, reboot or change the archive key as part of a release.
Before a separate supervised board upgrade, the operator should pin the
verified release in `/etc/default/dmc12-trial-boot`, run `dmc12-trial-boot update`
and check `DEFAULT` and both labels in the menu. Restoring the feed cannot
undo a changed boot default.

## Build and dry run

The host kernel uses the existing nixpkgs 7.3 builder, overriding only the
host source, version and module directory. Check kernel.org and the stable
changelogs since the previous release. Require the same 7.3.x in nixpkgs
and Debian sid for arm64. For example:

```sh
set -euo pipefail
p=$PWD/nix/packages/dmc12-kernel-debs
a=$p/apt
work=$(mktemp -d)
store=${XDG_STATE_HOME:-$HOME/.local/state}/dmc12-apt
old=$store/7.3.9-dmc12.3-3+dmc12
new=$store/7.3.11-dmc12.1-1+dmc12
(cd "$work"; bash "$a/reference.sh" 7.3.11 1)
```

`reference.sh` checks the upstream tarball against nixpkgs and kernel.org,
downloads the exact Debian revision through signed indexes, checks the
snapshot fallbacks, Binder series and complete module inventory. Update
`linux-alpine/debian-arm64.nix` with its version, revision, ABI, source hash
and both Debian hash pairs. Change `hostSuffix` in `linux-alpine/default.nix`
and the package revision in `dmc12-kernel-debs/default.nix`. Use a distinct
kernel release, not just a higher Debian revision. Leave the shared locks
alone. Check the other variants' derivation paths before and after.

```sh
nix build .#dmc12-kernel-debs -o "$work/out"
just slow-test -k dmc12
bash "$a/check.sh" prepare
bash "$a/check.sh" kernel "$work/out"
python3 "$a/release.py" snapshot "$old"
python3 "$a/release.py" stage "$new" "$work/out" "$old"/pool/main/d/dmc12-trial-boot/*.deb
```

Use fresh directories. Keep both snapshots outside the checkout; if the
previous release is already saved, `verify` it and use `check.sh public`
instead of replacing it. The dry run ends here: no OpenBao calls, signature
or writes to R2. The package build runs `check-modules.py`. Require the APT
simulation, image-first DKMS install and reinstall on arm64 Bookworm, Trixie
and Noble, and each probe's Cortex-A57 QEMU load/unload with trixie UFW.
Test initrds use an explicit module list, not the board's storage layout.

## Sign, verify and publish

Require review and a valid OpenBao login. KV v2 mount `secret` must allow
reading `infra/apt/apt.owo.me`, `infra/cloudflare-api` and
`infra/cloudflare-r2`. Do not log the records or use shell tracing. Signing
uses a private temporary GnuPG home in `/dev/shm`. The key and
`owo.sources` are never published by this script.

```sh
python3 "$a/release.py" sign "$new"
python3 "$a/release.py" verify "$new"
bash "$a/check.sh" upgrade "$old" "$new"
python3 "$a/release.py" publish "$new" --from "$old"
bash "$a/check.sh" public "$new"
```

Stop before upload unless both automatic and pinned upgrades report `APT_FALLBACK_PASSED`
and every check passed. `publish` checks the live signed index against the
backup, uploads and reads back the immutable pool and by-hash objects,
then the mutable indexes, Release, Release.gpg and finally InRelease.
`public` uses a fresh trixie arm64 APT cache and compares the signed index
and all five downloaded debs byte for byte. Require `APT_PUBLIC_PASSED`.
Never publish `linux-libc-dev`. Keep old pool and by-hash objects.

## Roll back the feed

If publication is interrupted, or the public check fails, stop other
publishers. Verify both directories. Restore only from the saved signed
release, not by rebuilding or re-signing it:

```sh
python3 "$a/release.py" rollback "$old" --from "$new"
bash "$a/check.sh" public "$old"
```

Rollback accepts either known InRelease at the origin, so it also repairs a
partial upload. It does not remove packages or downgrade installed clients.
An unexpected third InRelease means stop and reconcile, not overwrite.

Clients that already cached a newer Release date can ignore an older
signed index. To withdraw a completed publication for those clients,
use the previous verified debs with a fresh date **instead of** replaying
the original signatures. Keep the original snapshot:

```sh
mkdir -p "$work/back/tracking"
cp "$old"/pool/main/l/linux-*-dmc12/*.deb "$work/back/tracking/"
cp "$old"/pool/main/l/linux-{image,headers}-[0-9]*/*.deb "$work/back/"
back=$store/withdraw-$(date -u +%Y%m%dT%H%M%SZ)
python3 "$a/release.py" stage "$back" "$work/back" "$old"/pool/main/d/dmc12-trial-boot/*.deb
cmp "$old/dists/trixie/main/binary-arm64/Packages" "$back/dists/trixie/main/binary-arm64/Packages"
python3 "$a/release.py" sign "$back"
python3 "$a/release.py" rollback "$back" --from "$new"
bash "$a/check.sh" public "$back"
```
