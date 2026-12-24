# NVIDIA's DOCA-OFED kernel modules (package/doca/ofed) for the running
# kernel, instead of the kernel's own mlx5 and RDMA drivers. Off by default
# and independent of programs.doca, which works with either.
#
# The BlueField platform drivers (console, tmfifo_net0, oob_net0, eMMC) stay
# the kernel's own.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.hardware.docaOfed;
  ofed = pkgs.callPackage ../../package/doca/ofed { inherit (config.boot) kernelPackages; };

  components = {
    mlx5 = ofed.mlnx-ofed-kernel;
    mst = ofed.kernel-mft;
  };
in
{
  options.hardware.docaOfed = {
    enable = lib.mkEnableOption "NVIDIA's DOCA-OFED kernel modules";

    components = lib.mkOption {
      type = lib.types.listOf (lib.types.enum (lib.attrNames components));
      default = lib.attrNames components;
      example = [ "mst" ];
      description = ''
        Modules to install: `mlx5` (the mlx5 and RDMA drivers, replacing every
        in-tree module that belongs to or depends on them) and `mst` (mst_pci
        and mst_pciconf, which only `mst start` loads).
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    boot.extraModulePackages = map (name: components.${name}) cfg.components;

    system.modulesTree = lib.mkIf (lib.elem "mlx5" cfg.components) (
      lib.mkForce ([ ofed.kernel-modules ] ++ config.boot.extraModulePackages)
    );
  };
}
