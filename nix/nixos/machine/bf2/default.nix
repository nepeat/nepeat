# bf2 -- BlueField-2 DPU (Dell 0JNDCM), NixOS installed on the eMMC.
#
# Not installed on hardware yet. Boot the RAM image first (ram.nix), then, from
# inside it, install this system (README.md). That ERASES the eMMC, NVIDIA's Ubuntu included;
# pushing NVIDIA's bf-bundle BFB brings Ubuntu back. ATF/UEFI live in the eMMC's
# separate boot partitions and are not touched.
#
# UEFI Secure Boot has to be off: neither systemd-boot nor the kernel is signed.
{ ... }:

{
  imports = [ ./common.nix ];

  boot.loader.systemd-boot = {
    enable = true;
    configurationLimit = 5;
  };

  disko.devices.disk.emmc = {
    type = "disk";
    device = "/dev/mmcblk0";
    content = {
      type = "gpt";
      partitions = {
        ESP = {
          size = "1G";
          type = "EF00";
          content = {
            type = "filesystem";
            format = "vfat";
            mountpoint = "/boot";
            mountOptions = [ "umask=0077" ];
          };
        };
        root = {
          size = "100%";
          content = {
            type = "filesystem";
            format = "ext4";
            mountpoint = "/";
            mountOptions = [ "noatime" ];
          };
        };
      };
    };
  };
}
