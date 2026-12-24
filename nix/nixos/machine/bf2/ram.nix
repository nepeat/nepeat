# bf2-ram -- the bf2 system running entirely from RAM, for bring-up and as the
# installer. It mounts nothing from the eMMC and installs no boot loader.
#
#   nix build .#nixosConfigurations.bf2-ram.config.system.build.bfb
#
# The result is pushed to the card over RShim. UEFI Secure Boot has to be off:
# UEFI loads the kernel itself and ours is unsigned.
{
  config,
  pkgs,
  modulesPath,
  ...
}:

{
  imports = [
    ./common.nix
    (modulesPath + "/installer/netboot/netboot.nix")
  ];

  # The pinned netboot.nix leaves out "symlinks", and callPackage then fills it
  # with the package of that name. Fixed upstream; drop at the next nixpkgs bump.
  nixpkgs.overlays = [
    (_: prev: {
      makeInitrdNG = args: prev.makeInitrdNG ({ symlinks = { }; } // args);
    })
  ];

  boot.loader.systemd-boot.enable = false;
  boot.loader.efi.canTouchEfiVariables = false;

  # A shell on the console if stage 1 fails; there is nothing to protect here.
  boot.initrd.systemd.emergencyAccess = true;

  system.build.bfb = pkgs.callPackage ../../module/bf2/bfb.nix {
    name = "nixos-bf2-ram";
    kernelImage = "${config.system.build.kernel}/${config.system.boot.loader.kernelFile}";
    initrd = "${config.system.build.netbootRamdisk}/initrd";
    cmdline = "init=${config.system.build.toplevel}/init ${toString config.boot.kernelParams}";
  };
}
