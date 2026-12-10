# Broadcom Helix4 (BCM5634x switch SoC, 2x Cortex-A9 iProc): mainline kernel from
# packages/linux-iproc, a board DTB compiled apart from the kernel, serial console.
# Boards set the DTS. Stock armv7l NixOS userspace (vfpv3-d16; NEON is not offered, see the kernel).
{ config, lib, pkgs, ... }:
let
  cfg = config.hardware.iprocHelix4;
  linuxIproc = import ../../packages/linux-iproc { inherit pkgs lib; boardConfig = cfg.kernelConfig; };
in
{
  options.hardware.iprocHelix4 = {
    dtbName = lib.mkOption {
      type = lib.types.str;
      example = "bcm56340-dni-3048up";
      description = "Board DTB name (without .dtb); built from `dts`.";
    };
    dts = lib.mkOption {
      type = lib.types.path;
      description = "Board .dts; may #include \"bcm-hr2.dtsi\" and dt-bindings.";
    };
    kernelConfig = lib.mkOption {
      type = lib.types.attrsOf lib.types.anything;
      default = { };
      example = lib.literalExpression "with lib.kernel; { SENSORS_LM75 = yes; }";
      description = "Board drivers on top of the minimal iProc kernel (structuredExtraConfig).";
    };
    console = lib.mkOption {
      type = lib.types.str;
      default = "ttyS0,115200";
    };
  };

  config = {
    boot.kernelPackages = linuxIproc.kernelPackages;
    # Boot-critical drivers are built in; the minimal kernel has no device mapper.
    boot.initrd.availableKernelModules = lib.mkForce [ ];
    boot.initrd.includeDefaultModules = false;
    boot.initrd.compressor = "zstd"; # the kernel unpacks it, not U-Boot
    boot.kernelParams = [
      "console=${cfg.console}"
      "earlycon=uart8250,mmio,0x18000300" # ChipcommonA UART0, byte registers
    ];
    hardware.deviceTree = {
      enable = true;
      name = "broadcom/${cfg.dtbName}.dtb";
      dtbSource = linuxIproc.dtbs { name = cfg.dtbName; inherit (cfg) dts; };
    };
    system.build.iprocDtbs = config.hardware.deviceTree.dtbSource;
  };
}
