{ pkgs, config }:
# Volatile full-NixOS bundle for the 3048UP's factory U-Boot (2012.10): one FIT over TFTP,
# bootm from RAM, nothing written to the NOR or the USB disk, no saveenv.
# Layout: the FIT is staged at 0x70000000 (the vendor's loadaddr); bootm copies the zImage to
# 0x61008000 (the vendor kernels' address; the zImage finds RAM from the DT), leaves the
# ramdisk in place (the unit's env has initrd_high=0xffffffff) and relocates the DTB itself.
# No hash nodes: this U-Boot runs with caches off and a CRC of the ramdisk would take minutes.
let
  kernel = config.boot.kernelPackages.kernel;
  dtb = "${config.hardware.deviceTree.package}/${config.hardware.deviceTree.name}";
  its = pkgs.writeText "az3048up-netboot.its" ''
    /dts-v1/;
    / {
      description = "NixOS netboot for the DNI 3048UP";
      #address-cells = <1>;
      images {
        kernel {
          description = "Linux ${kernel.version}";
          data = /incbin/("zImage");
          type = "kernel";
          arch = "arm";
          os = "linux";
          compression = "none";
          load = <0x61008000>;
          entry = <0x61008000>;
        };
        initramfs {
          description = "NixOS stage 1 + squashfs store";
          data = /incbin/("initrd");
          type = "ramdisk";
          arch = "arm";
          os = "linux";
          compression = "none";
          load = <0x00000000>;
          entry = <0x00000000>;
        };
        dtb {
          description = "bcm56340-dni-3048up";
          data = /incbin/("board.dtb");
          type = "flat_dt";
          arch = "arm";
          compression = "none";
        };
      };
      configurations {
        default = "az3048up";
        az3048up { kernel = "kernel"; ramdisk = "initramfs"; fdt = "dtb"; };
      };
    };
  '';
in
pkgs.runCommand "az3048up-netboot-files" {
  nativeBuildInputs = [ pkgs.ubootTools pkgs.dtc pkgs.coreutils ];
} ''
  set -euo pipefail
  mkdir -p $out
  export SOURCE_DATE_EPOCH=1
  cp ${kernel}/zImage zImage
  cp ${config.system.build.netbootRamdisk}/initrd initrd
  cp ${dtb} board.dtb
  cp ${its} netboot.its
  mkimage -f netboot.its $out/nixos.itb > /dev/null
  itb=$(stat -c %s $out/nixos.itb)
  # Staged at 0x70000000: must end below the kernel's lowmem limit (0x61000000 + 760 MiB) and
  # well below U-Boot's relocation (0x9ee00000), since the ramdisk is used in place.
  [ $(( 0x70000000 + itb )) -lt $(( 0x8f000000 )) ] || { echo "FIT ($itb bytes) at 0x70000000 passes 0x8f000000"; exit 1; }
  echo -n "init=${config.system.build.toplevel}/init ${pkgs.lib.concatStringsSep " " config.boot.kernelParams}" > $out/bootargs.txt
  # The long part (bootargs) lives in a TFTP'd U-Boot script, not on the console.
  {
    echo 'tftpboot 0x70000000 ''${azdir}/nixos.itb || exit'
    echo "setenv bootargs '$(cat $out/bootargs.txt)'"
    echo 'bootm 0x70000000'
  } > $out/boot.cmd
  mkimage -A arm -O linux -T script -C none -n "3048UP NixOS netboot" -d $out/boot.cmd $out/boot.scr > /dev/null
  # Typed at the u-boot> prompt, one per line; <SERVER> and <DIR> are filled in by the
  # device's netboot script. The last line boots. No saveenv anywhere.
  {
    echo "setenv autoload no"
    echo "dhcp"
    echo "setenv serverip <SERVER>"
    echo "setenv azdir <DIR>"
    echo "tftpboot 0x62000000 <DIR>/boot.scr"
    echo "source 0x62000000"
  } > $out/uboot-commands.txt
  cp board.dtb $out/bcm56340-dni-3048up.dtb
  (cd $out && sha256sum nixos.itb boot.scr > SHA256SUMS)
  echo ${config.system.build.toplevel} > $out/toplevel
''
