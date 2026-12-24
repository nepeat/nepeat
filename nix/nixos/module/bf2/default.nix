# NVIDIA BlueField-2 DPU hardware profile (8x Cortex-A72, ConnectX-6 Dx, eMMC),
# written for a Dell 0JNDCM. The card boots real UEFI with ACPI, so there is no
# device tree here.
#
# Console and management over PCIe both come from the RShim TmFifo: hvc0 is
# what the host's RShim console shows, tmfifo_net0 is the point-to-point link
# to the host. Both need the mlxbf-tmfifo driver, which nixpkgs does not build.
{
  lib,
  pkgs,
  ...
}:

let
  netNames = ''
    SUBSYSTEM=="net", ACTION=="add", KERNELS=="MLNXBF01:00", NAME="tmfifo_net0"
    SUBSYSTEM=="net", ACTION=="add", KERNELS=="MLNXBF17:00", NAME="oob_net0"
    SUBSYSTEM=="net", ACTION=="add", KERNELS=="0000:03:00.0", ATTR{phys_port_name}=="p0", NAME="p0"
    SUBSYSTEM=="net", ACTION=="add", KERNELS=="0000:03:00.1", ATTR{phys_port_name}=="p1", NAME="p1"
  '';
in
{
  imports = [
    ./kernel-trim.nix
    ./tools.nix
  ];

  # Plain priority: base.nix sets an mkDefault x86_64-linux.
  nixpkgs.hostPlatform = "aarch64-linux";

  # nixpkgs' aarch64 kernels leave MELLANOX_PLATFORM off (checked on 7.3.9 and
  # 6.18.70), which hides every BlueField SoC driver below. The rest of the
  # board (mlx5, mlxbf-gige, both eMMC drivers, pl011, virtio console/net) is
  # already enabled. This means a kernel build instead of a cache hit.
  boot.kernelPackages = pkgs.linuxPackages_latest;
  boot.kernelPatches = [
    {
      name = "bluefield2-platform";
      patch = null;
      structuredExtraConfig = with lib.kernel; {
        MELLANOX_PLATFORM = yes;
        MLXBF_TMFIFO = yes; # hvc0 and tmfifo_net0; built in so an early panic shows
        MLXBF_BOOTCTL = module; # RShim log, os_up, boot partition control
        MLXBF_PMC = module;
        I2C_MLXBF = module;
        GPIO_MLXBF2 = module; # also the OOB PHY's interrupt: mlxbf_gige defers without it
        POWER_MLXBF = module; # reset and low-power requests, needs GPIO_MLXBF2
        EDAC_BLUEFIELD = module;
        NET_TC_SKB_EXT = yes; # MLX5_CLS_ACT, tc offload on the ConnectX, depends on it
      };
    }
  ];

  # The eMMC controller is the DesignWare one (PRP0001:00 on this card), not
  # BlueField-3's sdhci-of-dwcmshc.
  boot.initrd.kernelModules = [
    "dw_mmc-bluefield"
    "mmc_block"
  ];
  boot.kernelModules = [
    "gpio-mlxbf2"
    "mlxbf-bootctl"
    "mlxbf-gige"
    "pwr-mlxbf"
  ];

  # The last console= becomes /dev/console.
  boot.kernelParams = [
    "earlycon=pl011,0x01000000"
    "console=ttyAMA0"
    "console=hvc0"
    "iommu.passthrough=1"
  ];

  # Same names as NVIDIA's image. Also in stage 1, where tmfifo_net0 appears.
  boot.initrd.services.udev.rules = netNames;
  services.udev.extraRules = netNames;

  # The ConnectX runs from its own flash and nothing else here loads firmware;
  # base.nix would pull in all of linux-firmware and x86 microcode.
  hardware.enableRedistributableFirmware = lib.mkForce false;
  hardware.cpu.intel.updateMicrocode = lib.mkForce false;
  hardware.cpu.amd.updateMicrocode = lib.mkForce false;

  # Off until the boot path is proven on hardware: a misbehaving watchdog
  # would look like a reset loop.
  systemd.settings.Manager = {
    RuntimeWatchdogSec = lib.mkForce "off";
    ShutdownWatchdogSec = lib.mkForce "off";
  };

  # The milestones NVIDIA's bfup writes, so host-side RShim tools can tell that
  # the OS is up.
  systemd.services.bluefield-up = {
    description = "Report boot completion to the BlueField RShim log";
    wantedBy = [ "multi-user.target" ];
    after = [
      "systemd-modules-load.service"
      "sshd.service"
    ];
    unitConfig.ConditionPathExists = "/sys/devices/platform/MLNXBF04:00/rsh_log";
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    script = ''
      cd /sys/devices/platform/MLNXBF04:00
      echo "Linux up" > rsh_log
      echo "DPU is ready" > rsh_log
      echo 1 > os_up
    '';
  };
}
