# Installable Debian kernel packages for the Edgecore DMC-12-48R-AS0, built
# from the same kernel derivation the NixOS host uses (packages/linux-alpine +
# modules/boards/dmc12). The layout follows upstream scripts/package/mkdebian
# and builddeb (bindeb-pkg):
#   linux-image-<KERNELRELEASE>   Image, modules, DTBs, System.map, config
#   linux-headers-<KERNELRELEASE> relocatable kbuild/extmod tree
#   linux-libc-dev                userspace UAPI headers
# The image package also carries the DMC-12 out-of-tree drivers (al_eth,
# dmc12_cpld_reset) under /lib/modules/<ver>/updates and loads them through
# modules-load.d. The headers package supports external C modules (GCC 14+,
# Debian trixie's default); external Rust modules need the kernel's Rust
# build artifacts and are not supported. linux-libc-dev is optional: it
# replaces the distribution's userspace kernel headers.
#
#   nix build 'git+file://<repo>?dir=ai_re#dmc12-kernel-debs'
#   sudo dpkg -i result/linux-image-*.deb result/linux-headers-*.deb
#   sudo dpkg -i result/linux-libc-dev_*.deb   # only if you want the UAPI headers
{ lib, pkgs, kernel, extraModules ? [ ], dtbs }:
let
  ver = kernel.modDirVersion;
  debVersion = "${ver}-1+dmc12";
  arch = "arm64";
  maintainer = "nepeat <nepeat@gmail.com>";
  muslCc = pkgs.pkgsCross.aarch64-multiplatform-musl.stdenv.cc;
  extraModulesStr = lib.concatStringsSep " " (map toString extraModules);
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "dmc12-kernel-debs";
  version = debVersion;

  dontUnpack = true;
  __structuredAttrs = true;

  nativeBuildInputs = with pkgs; [
    bash
    coreutils
    findutils
    gnused
    gnugrep
    gawk
    diffutils
    gnumake
    gcc
    gnutar
    xz
    gzip
    bzip2
    cpio
    perl
    python3
    file
    which
    rsync
    dpkg
    kmod
  ];

  buildPhase = ''
    set -euo pipefail
    export SOURCE_DATE_EPOCH="''${SOURCE_DATE_EPOCH:-1}"

    ver="${ver}"
    pkgver="${debVersion}"
    arch="${arch}"
    maintainer="${maintainer}"
    kout="${kernel}"
    kdev="${kernel.dev}"
    kmods="${kernel.modules}"
    kcfg="${kernel.configfile}"
    ksrc_tar="${kernel.src}"
    dtbdir="${dtbs}"
    muslcc="${muslCc}/bin/aarch64-unknown-linux-musl-gcc"

    work="$PWD"
    mkdir -p "$work/ksrc" "$work/stage-image" "$work/stage-headers" "$work/stage-libc" "$work/debs"
    tar -xf "$ksrc_tar" -C "$work/ksrc" --strip-components=1

    # --- common helpers ----------------------------------------------------
    make_changelog() {
      pkg="$1"
      cat <<EOF
$pkg ($pkgver) unstable; urgency=low

  * Custom Linux kernel $ver built for the Edgecore DMC-12-48R-AS0.

 -- $maintainer  $(date -u -R -d "@$SOURCE_DATE_EPOCH")
EOF
    }

    write_docs() {
      root="$1"
      pkg="$2"
      mkdir -p "$root/usr/share/doc/$pkg"
      install -m644 "$work/ksrc/scripts/package/debian/copyright" "$root/usr/share/doc/$pkg/copyright"
      make_changelog "$pkg" | gzip -9n > "$root/usr/share/doc/$pkg/changelog.Debian.gz"
    }

    write_control() {
      root="$1"
      name="$2"
      section="$3"
      priority="$4"
      depends="$5"
      extra="$6"
      desc="$7"
      mkdir -p "$root/DEBIAN"
      size=$(find "$root" -path "$root/DEBIAN" -prune -o -type f -printf '%s\n' \
        | awk '{ s += int(($1 + 1023) / 1024) } END { printf "%d\n", s }')
      {
        echo "Package: $name"
        echo "Version: $pkgver"
        echo "Architecture: $arch"
        echo "Maintainer: $maintainer"
        echo "Installed-Size: $size"
        echo "Section: $section"
        echo "Priority: $priority"
        if [ -n "$depends" ]; then echo "Depends: $depends"; fi
        if [ -n "$extra" ]; then printf '%s\n' "$extra"; fi
        echo "Description: $desc"
      } > "$root/DEBIAN/control"
    }

    write_maint_scripts() {
      root="$1"
      for hook in postinst postrm preinst prerm; do
        mkdir -p "$root/DEBIAN"
        sed \
          -e "s|@HOOK@|$hook|g" \
          -e "s|@VER@|$ver|g" \
          -e "s|@IMAGE@|/boot/vmlinuz-$ver|g" \
          "${./maint-script.in}" > "$root/DEBIAN/$hook"
        chmod 755 "$root/DEBIAN/$hook"
      done
    }

    build_deb() {
      root="$1"
      name="$2"
      find "$root" -type d -exec chmod u+rwx,go+rx {} +
      find "$root" -type f -exec chmod u+rw,go+r {} +
      (
        cd "$root"
        find . -path ./DEBIAN -prune -o -type f -printf '%P\0' \
          | LC_ALL=C sort -z | xargs -0 -r md5sum > DEBIAN/md5sums
      )
      dpkg-deb --root-owner-group -b "$root" "$work/debs/''${name}_''${pkgver}_''${arch}.deb"
    }

    # --- linux-image-<ver> -------------------------------------------------
    img="$work/stage-image"
    mkdir -p \
      "$img/boot" \
      "$img/lib/modules/$ver" \
      "$img/usr/lib/linux-image-$ver" \
      "$img/usr/share/doc/linux-image-$ver"

    install -m644 "$kout/Image" "$img/boot/vmlinuz-$ver"
    install -m644 "$kout/System.map" "$img/boot/System.map-$ver"
    install -m644 "$kcfg" "$img/boot/config-$ver"
    cp -a "$dtbdir/amazon" "$img/usr/lib/linux-image-$ver/"

    # Load the DMC-12 NIC and CPLD reset drivers at boot (the reset module has
    # no modalias, so depmod alone cannot autoload it).
    mkdir -p "$img/usr/lib/modules-load.d"
    cat > "$img/usr/lib/modules-load.d/dmc12.conf" <<'EOF'
al_eth
dmc12_cpld_reset
EOF

    # DMC-12 U-Boot standard boot reads the boot partition; copy the board DTB
    # there on kernel install so extlinux can reference /amazon/alpine-v2-dmc12.dtb.
    mkdir -p "$img/etc/kernel/postinst.d"
    cat > "$img/etc/kernel/postinst.d/zz-dmc12-dtb" <<'EOF'
#!/bin/sh
set -e
version="$1"
src="/usr/lib/linux-image-$version/amazon/alpine-v2-dmc12.dtb"
[ -f "$src" ] || exit 0
if [ -d /boot ]; then
  install -D -m644 "$src" "/boot/amazon/alpine-v2-dmc12.dtb"
fi
EOF
    chmod 755 "$img/etc/kernel/postinst.d/zz-dmc12-dtb"

    cp -a "$kmods/lib/modules/$ver/." "$img/lib/modules/$ver/"
    chmod -R u+w "$img/lib/modules/$ver"
    rm -f "$img/lib/modules/$ver/build" "$img/lib/modules/$ver/source"

    for m in ${extraModulesStr}; do
      if [ -d "$m/lib/modules/$ver" ]; then
        while IFS= read -r -d "" f; do
          mkdir -p "$img/lib/modules/$ver/$(dirname "$f")"
          cp -a "$m/lib/modules/$ver/$f" "$img/lib/modules/$ver/$f"
          echo "''${f#./}" >> "$img/lib/modules/$ver/modules.order"
        done < <(
          cd "$m/lib/modules/$ver"
          find . -type f \( -name '*.ko' -o -name '*.ko.gz' -o -name '*.ko.xz' -o -name '*.ko.zst' \) -print0 | sort -z
        )
      fi
    done
    chmod -R u+w "$img/lib/modules/$ver"
    for want in al_eth dmc12_cpld_reset; do
      if ! find "$img/lib/modules/$ver" -type f \( -name "$want.ko" -o -name "$want.ko.gz" -o -name "$want.ko.xz" -o -name "$want.ko.zst" \) -print -quit | grep -q .; then
        echo "error: expected DMC-12 module $want not found in staging" >&2
        exit 1
      fi
    done

    depmod -b "$img" -a -F "$img/boot/System.map-$ver" "$ver"

    write_docs "$img" "linux-image-$ver"
    cat > "$img/usr/share/doc/linux-image-$ver/README.Debian" <<EOF
DMC-12 Debian boot integration
==============================

This kernel is built for the Edgecore DMC-12-48R-AS0 (Annapurna Alpine V2,
arm64). The standard layout boots from the SPI U-Boot's standard boot, which
reads /extlinux/extlinux.conf on the bootable sda1 ext4 /boot partition.

The linux-image package installs:
  /boot/vmlinuz-$ver
  /boot/System.map-$ver
  /boot/config-$ver
  /usr/lib/linux-image-$ver/amazon/alpine-v2-dmc12.dtb
  /lib/modules/$ver/  (in-tree modules, updates/al_eth.ko,
                       updates/dmc12_cpld_reset.ko)
  /usr/lib/modules-load.d/dmc12.conf  (loads al_eth and dmc12_cpld_reset)

On install, /etc/kernel/postinst.d/zz-dmc12-dtb copies the board DTB to
/boot/amazon/alpine-v2-dmc12.dtb. initramfs-tools (if installed) generates
/boot/initrd.img-$ver via its kernel hook.

An example /boot/extlinux/extlinux.conf entry:

  label dmc12-debian
    menu label Debian GNU/Linux $ver
    kernel /vmlinuz-$ver
    initrd /initrd.img-$ver
    fdt /amazon/alpine-v2-dmc12.dtb
    append root=/dev/disk/by-label/DMC12ROOT ro console=ttyS0,115200 earlycon=uart,mmio32,0xfd883000 pci=realloc usbcore.autosuspend=-1

Use the real root device/label of the Debian installation. Debian's
flash-kernel does not know this board; configure extlinux by hand (or with
your installer).

The headers package builds external C modules on Debian trixie (GCC 14+);
the kernel configuration uses GCC 16 feature assumptions, so older compilers
(bookworm's GCC 12) are not supported. External Rust modules are not
supported by this headers package.
EOF
    write_maint_scripts "$img"
    write_control "$img" "linux-image-$ver" "kernel" "optional" \
      "kmod" "Recommends: initramfs-tools | linux-initramfs-tool" \
      "Linux kernel $ver for the Edgecore DMC-12-48R-AS0
 This package contains the Linux $ver kernel image, modules (including the
 DMC-12 al_eth and dmc12_cpld_reset drivers), the DMC-12 device tree blob,
 System.map and the kernel configuration. Built from the NixOS DMC-12
 kernel configuration for an arm64 Debian system."
    build_deb "$img" "linux-image-$ver"

    # --- linux-headers-<ver> ----------------------------------------------
    # A relocatable kbuild tree following scripts/package/install-extmod-build:
    # the trimmed source headers and scripts from kernel.dev, generated files
    # from the kernel build tree, and static arm64 fixdep/modpost so external
    # modules build on the DMC-12 without writing into /usr/src.
    hroot="$work/stage-headers"
    h="$hroot/usr/src/linux-headers-$ver"
    s="$kdev/lib/modules/$ver/source"
    b="$kdev/lib/modules/$ver/build"
    mkdir -p "$h/arch/arm64" "$h/include/config" "$h/scripts"

    cp -a "$s/Makefile" "$h/Makefile"
    (
      cd "$s/arch/arm64"
      {
        find . -maxdepth 1 -name 'Makefile*' -print0
        find . \( -name Kbuild.platforms -o -name Platform \) -print0
      }
    ) | tar -C "$s/arch/arm64" --null -T - -cf - | tar -xf - -C "$h/arch/arm64"
    cp -a "$s/arch/arm64/include" "$h/arch/arm64/include"

    (
      cd "$s"
      find include \( -name config -o -name generated \) -prune -o \( -type f -o -type l \) -print0
    ) | tar -C "$s" --null -T - -cf - | tar -xf - -C "$h"

    (
      cd "$s"
      find scripts \( -name atomic -o -name dtc -o -name kconfig -o -name package \) -prune -o \
        ! -name unifdef -a ! -name mk_elfconfig -a \( -type f -o -type l \) -print0
    ) | tar -C "$s" --null -T - -cf - | tar -xf - -C "$h"

    chmod -R u+w "$h"

    cp -a "$b/Module.symvers" "$h/Module.symvers"
    cp -a "$b/include/config/auto.conf" "$b/include/config/kernel.release" "$h/include/config/"
    cp -a "$b/include/generated" "$h/include/generated"
    cp -a "$b/arch/arm64/include/generated" "$h/arch/arm64/include/generated"
    (
      cd "$b/scripts"
      find . -type f ! -name '*.o' ! -name '.*.cmd' | while IFS= read -r f; do
        if head -c4 "$f" | grep -q $'\x7fELF'; then continue; fi
        mkdir -p "$h/scripts/$(dirname "$f")"
        cp -a "$f" "$h/scripts/$f"
      done
    )
    cp -a "$work/ksrc/rust" "$h/rust"
    cp -a "$kcfg" "$h/.config"

    find "$h" -xtype l -delete
    grep -rIlZ '^#!/nix/store' "$h" | xargs -0 -r sed -i \
      -e 's|^#!/nix/store/[^ ]*-bash-[^/]*/bin/sh|#!/bin/sh|' \
      -e 's|^#!/nix/store/[^ ]*-bash-[^/]*/bin/bash|#!/bin/bash|' \
      -e 's|^#!/nix/store/[^ ]*-perl-[^/]*/bin/perl|#!/usr/bin/perl|' \
      -e 's|^#!/nix/store/[^ ]*-python3-minimal-[^/]*/bin/python3|#!/usr/bin/python3|' \
      -e 's|^#!/nix/store/[^ ]*-gawk-[^/]*/bin/gawk|#!/usr/bin/awk|' \
      -e 's|^#!/nix/store/[^ ]*-gawk-[^/]*/bin/awk|#!/usr/bin/awk|' \
      -e 's|^#!/nix/store/[^ ]*-gnused-[^/]*/bin/sed|#!/usr/bin/sed|' \
      -e 's|^#!/nix/store/[^ ]*-coreutils-[^/]*/bin/env -S /nix/store/[^ ]*-gawk-[^/]*/bin/gawk|#!/usr/bin/awk|'
    if grep -rIl '^#!/nix/store' "$h"; then
      echo "error: Nix store shebangs remain in the headers tree" >&2
      exit 1
    fi

    mkdir -p "$h/scripts/basic" "$h/scripts/mod"
    "$muslcc" -static -O2 -Wall -I"$h/scripts/include" \
      -o "$h/scripts/basic/fixdep" "$h/scripts/basic/fixdep.c"
    "$muslcc" -static -O2 -Wall \
      -I"$h/scripts/include" -I"$h/scripts/mod" -I"$h/include" -I"$h/arch/arm64/include" \
      -o "$h/scripts/mod/modpost" \
      "$h/scripts/mod/modpost.c" "$h/scripts/mod/file2alias.c" \
      "$h/scripts/mod/sumversion.c" "$h/scripts/mod/symsearch.c"

    # Keep .config older than the generated config headers so make does not
    # try to re-run syncconfig for an external module build.
    find "$h" -exec touch -h -d @2 {} +
    touch -h -d @1 "$h/.config"
    touch -h -d @2 "$h/include/config/auto.conf" "$h/include/config/kernel.release" \
      "$h/include/generated/autoconf.h" "$h/include/generated/rustc_cfg"

    mkdir -p "$hroot/lib/modules/$ver"
    ln -s "/usr/src/linux-headers-$ver" "$hroot/lib/modules/$ver/build"
    write_docs "$hroot" "linux-headers-$ver"
    write_control "$hroot" "linux-headers-$ver" "kernel" "optional" \
      "linux-image-$ver (= $pkgver)" "Suggests: gcc-14 | gcc" \
      "Linux kernel headers for $ver on arm64
 This package provides the kernel headers and kbuild tree for $ver on arm64,
 with static arm64 fixdep and modpost so external C modules can be built on
 the DMC-12 with GCC 14+ (Debian trixie). External Rust modules are not
 supported."
    # Nix can deduplicate symlinks into the same inode. dpkg cannot unpack a
    # tar hard link whose target is another symlink in the package.
    independentHeaders="$work/stage-headers-independent"
    mkdir -p "$independentHeaders"
    cp -a --no-preserve=links "$hroot/." "$independentHeaders/"
    build_deb "$independentHeaders" "linux-headers-$ver"

    # --- linux-libc-dev ----------------------------------------------------
    lroot="$work/stage-libc"
    make -C "$work/ksrc" ARCH=arm64 headers_install INSTALL_HDR_PATH="$lroot/usr"
    mkdir -p "$lroot/usr/include/aarch64-linux-gnu"
    mv "$lroot/usr/include/asm" "$lroot/usr/include/aarch64-linux-gnu/asm"
    write_docs "$lroot" "linux-libc-dev"
    write_control "$lroot" "linux-libc-dev" "devel" "optional" "" \
      "Provides: linux-kernel-headers
Multi-Arch: same" \
      "Linux support headers for userspace development
 This package provides the userspace headers from the Linux $ver kernel."
    build_deb "$lroot" "linux-libc-dev"
  '';

  installPhase = ''
    mkdir -p "$out"
    cp -v debs/*.deb "$out/"
  '';

  meta = {
    description = "Installable Debian kernel packages (linux-image, linux-headers, linux-libc-dev) for the Edgecore DMC-12";
    license = lib.licenses.gpl2Only;
    platforms = [ "x86_64-linux" "aarch64-linux" ];
  };
}
