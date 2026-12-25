# dmc12-trial-boot: a Debian package (arm64) with the boot config and one-shot trial boots for
# Debian on the Edgecore DMC-12 under our SPI U-Boot; the Debian port of
# modules/profiles/trial-boot (same request sector format and boot.scr, + a default sysboot because
# standard boot only scans partition 1 and the env can't be set from Debian's read-only SPI).
#   nix build 'git+file://<repo>?dir=ai_re#dmc12-trial-boot-deb'
# Usage and protocol: ./dmc12-trial-boot (header), devices/dmc-12-48r-as0/debian.md.
{ pkgs, lib ? pkgs.lib }:
let
  version = "1.0.1";
  bp = pkgs.buildPackages;
  alpine = import ../uboot/alpine-v2 { pkgs = bp; uboots = import ../uboot { pkgs = bp; }; };
  bus = "4"; # CPLD at i2c 4/0x68 (U-Boot's DT aliases = Linux's numbering), as boards/dmc12/trial-boot.nix
  ticks = s: let t = (s * 1000 + 1033) / 1034; in if t > 255 then 255 else t;
  hex = n: "0x" + lib.toLower (lib.toHexString n);
  bootScr = import ../../modules/profiles/trial-boot/boot-script.nix {
    inherit lib; pkgs = bp; lba = 2047;
    defaultConfPath = "/boot/dmc12/extlinux.conf";
    loader = {
      # as boards/dmc12/trial-boot.nix, plus 0x2a = 0 so the count reloads even when Linux
      # (kexec-uboot) armed it already (writing 0x29 alone does not restart a running count)
      ubootArm = [ "i2c dev ${bus}" "i2c mw 0x68 0x29 ${hex (ticks 240)}" "i2c mw 0x68 0x28 1"
                   "i2c mw 0x68 0x2a 0" "i2c read 0x68 0x28 1 \${tb_chk}" "itest.b *\${tb_chk} == 1" ];
      ubootDisarm = [ "i2c dev ${bus}" "i2c mw 0x68 0x28 0" ];
      ubootDisarmOnDefault = true;
      confPartition = "\${distro_bootpart}";
      confPath = "/boot/dmc12/trial.conf";
    };
  };
  chainload = alpine.dmc12-chainload;
in
bp.stdenvNoCC.mkDerivation {
  pname = "dmc12-trial-boot-deb";
  inherit version;
  dontUnpack = true;
  nativeBuildInputs = [ bp.dpkg ];
  buildPhase = ''
    r=$PWD/root
    install -Dm755 ${./dmc12-trial-boot} $r/usr/sbin/dmc12-trial-boot
    install -Dm644 ${./dmc12-trial-boot-verify.service} $r/lib/systemd/system/dmc12-trial-boot-verify.service
    install -Dm755 ${./zz-dmc12-trial-boot} $r/etc/kernel/postinst.d/zz-dmc12-trial-boot
    install -Dm755 ${./zz-dmc12-trial-boot} $r/etc/kernel/postrm.d/zz-dmc12-trial-boot
    install -Dm644 ${./dmc12-trial-boot.default} $r/etc/default/dmc12-trial-boot
    install -Dm644 ${bootScr}/boot.scr $r/usr/lib/dmc12-trial-boot/boot.scr
    install -Dm644 ${bootScr}/boot.cmd $r/usr/lib/dmc12-trial-boot/boot.cmd
    install -Dm644 ${chainload}/u-boot.bin $r/usr/lib/dmc12-trial-boot/u-boot-chainload.bin
    grep -q '^VERSION=${version}$' $r/usr/sbin/dmc12-trial-boot
    mkdir -p $r/DEBIAN
    cat > $r/DEBIAN/control <<EOF
    Package: dmc12-trial-boot
    Version: ${version}
    Architecture: arm64
    Maintainer: ai_re <noreply@localhost>
    Section: admin
    Priority: optional
    Depends: i2c-tools, kexec-tools, util-linux, iputils-ping, iproute2, systemd
    Installed-Size: $(find $r -type f -printf '%s\n' | awk '{s += int(($1 + 1023) / 1024)} END {print s}')
    Description: boot config and one-shot trial boots for Debian on the Edgecore DMC-12
     Writes the default extlinux config read by /boot/boot.scr under the board's upstream U-Boot,
     stages one-shot trial kernels (request sector + CPLD watchdog, auto-revert on failure),
     kexec trials, and a kexec rehearsal of the U-Boot boot path.
    EOF
    sed -i 's/^    //' $r/DEBIAN/control
    echo /etc/default/dmc12-trial-boot > $r/DEBIAN/conffiles
    cat > $r/DEBIAN/postinst <<'EOF'
    #!/bin/sh
    set -e
    if [ "$1" = configure ]; then
      systemctl daemon-reload || true
      systemctl enable dmc12-trial-boot-verify.service || true
      # refresh boot.scr and the default config once set up; first time: dmc12-trial-boot setup
      if [ -f /boot/boot.scr ]; then dmc12-trial-boot setup || true; fi
    fi
    EOF
    cat > $r/DEBIAN/prerm <<'EOF'
    #!/bin/sh
    set -e
    [ "$1" = remove ] && systemctl disable dmc12-trial-boot-verify.service || true
    EOF
    sed -i 's/^    //' $r/DEBIAN/postinst $r/DEBIAN/prerm
    chmod 755 $r/DEBIAN/postinst $r/DEBIAN/prerm
    (cd $r && find . -path ./DEBIAN -prune -o -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 md5sum > DEBIAN/md5sums)
    SOURCE_DATE_EPOCH=1 dpkg-deb --root-owner-group -Zxz -b $r dmc12-trial-boot_${version}_arm64.deb
  '';
  installPhase = ''
    mkdir -p $out
    cp dmc12-trial-boot_${version}_arm64.deb $out/
    cp ${bootScr}/boot.cmd $out/boot.cmd
  '';
  meta.description = "Debian package dmc12-trial-boot ${version} for the Edgecore DMC-12";
}
