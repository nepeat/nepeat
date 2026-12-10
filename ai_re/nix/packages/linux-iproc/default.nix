# Mainline kernel for Broadcom iProc switch SoCs with the Cortex-A9 "ihost" (Helix4 BCM5634x;
# the mainline Hurricane 2 / Northstar Plus drivers fit it: same register map and GIC numbers,
# devices/delta-az3048up/nixos-port.md), plus board DTBs compiled apart from the kernel.
#   linuxIproc = import ./linux-iproc { inherit pkgs lib; boardConfig = { ... }; };
#   linuxIproc.kernelPackages, linuxIproc.dtbs { name; dts; }
# allnoconfig + explicit (the pattern of linux-qoriq-t2080 and linux-alpine "minimal"): what
# the SoC has, what the boards bind, and the NixOS/systemd contract (./nixos-contract.nix).
{ pkgs, lib, boardConfig ? { } }:
let
  kernel = pkgs.linux_latest.override {
    defconfig = "allnoconfig";
    enableCommonConfig = false;
    autoModules = false;
    preferBuiltin = true;
    ignoreConfigErrors = false;
    buildDTBs = false;
    features = { efiBootStub = false; };
    # One series, each patch with its scope in the header (generic vs board).
    kernelPatches = pkgs.linux_latest.kernelPatches ++ [{
      name = "hwmon-max6639-pwm-polarity-and-frequency-from-pwms"; # scope: generic
      patch = ./patches/0001-hwmon-max6639-pwm-polarity-and-frequency-from-pwms.patch;
    }];
    structuredExtraConfig = with lib.kernel; {
      # --- SoC: 2x Cortex-A9 with VFPv3-D32 (MVFR0 0x10110222 read at U-Boot on the 3048UP) ---
      MMU = yes; # ARM's allnoconfig is a no-MMU (v7-M) kernel
      ARCH_MULTI_V7 = yes;
      ARCH_BCM = yes;
      ARCH_BCM_HR2 = yes; # GIC, global timer, L2, iProc clocks: Helix4 has the same ihost
      ARCH_BCM_NSP = yes; # platsmp ("brcm,bcm-nsp-smp") and the A9 errata set
      SMP = yes;
      NR_CPUS = freeform "2";
      AEABI = yes;
      ARM_PATCH_PHYS_VIRT = yes; # RAM starts at 0x61000000
      AUTO_ZRELADDR = yes;
      KUSER_HELPERS = yes;
      # 32-bit only: glibc still calls the time32 futex (and friends) for untimed operations;
      # without them systemd aborts right after start ("futex facility returned an unexpected
      # error code", seen as udf after rt_sigprocmask, 2026-12-09).
      COMPAT_32BIT_TIME = yes;
      DEBUG_USER = yes; # user_debug= on the command line: says why a process got SIGILL/SIGSEGV
      SWP_EMULATE = yes;
      VFP = yes;
      # No NEON: the 3048UP's firmware hands over with CPACR.ASEDIS set (0x80f00000), so NEON
      # instructions trap although MVFR1 lists them, and glibc picks its NEON memcpy as soon
      # as the kernel advertises HWCAP_NEON (first boot, 2026-12-09: SIGILL in modprobe).
      HIGHMEM = yes; # 1 GiB: lowmem alone is 760 MiB
      HIGH_RES_TIMERS = yes;
      NO_HZ_IDLE = yes;
      COMPACTION = yes;
      CLK_BCM_HR2 = yes; # "brcm,hr2-armpll"
      SERIAL_8250 = yes;
      SERIAL_8250_CONSOLE = yes;
      SERIAL_OF_PLATFORM = yes;
      SERIAL_EARLYCON = yes;
      SERIAL_8250_NR_UARTS = freeform "2";
      SERIAL_8250_RUNTIME_UARTS = freeform "2";
      PINCTRL_IPROC_GPIO = yes;
      GPIO_CDEV = yes;
      I2C = yes;
      I2C_CHARDEV = yes;
      I2C_BCM_IPROC = yes;
      SPI = yes;
      SPI_MEM = yes;
      SPI_BCM_QSPI = yes;
      MTD = yes;
      MTD_SPI_NOR = yes;
      MTD_OF_PARTS = yes;
      MTD_BLOCK = yes;
      NETDEVICES = yes;
      ETHERNET = yes;
      NET_VENDOR_BROADCOM = yes;
      BGMAC_PLATFORM = yes; # management GMAC ("brcm,nsp-amac")
      MDIO_BCM_IPROC = yes;
      MDIO_BUS_MUX_MMIOREG = yes;
      BROADCOM_PHY = yes;
      USB_SUPPORT = yes;
      USB = yes;
      USB_EHCI_HCD = yes;
      USB_EHCI_HCD_PLATFORM = yes;
      USB_STORAGE = yes;
      SCSI = yes;
      BLK_DEV_SD = yes;
      HWMON = yes;
      MODULES = yes;
      MODULE_UNLOAD = yes;
    }
    // import ./nixos-contract.nix { inherit lib; }
    // lib.optionalAttrs (boardConfig ? RTC_CLASS) { RTC_HCTOSYS = lib.kernel.yes; RTC_SYSTOHC = lib.kernel.yes; }
    // boardConfig;
  };
  kp = pkgs.linuxPackagesFor kernel;
  dtsIncludes = pkgs.runCommand "iproc-dts-includes-${kernel.version}" { } ''
    mkdir -p $out
    tar -xf ${kernel.src} -C $out --strip-components=1 --wildcards \
      '*/arch/arm/boot/dts/broadcom/bcm-hr2.dtsi' \
      '*/arch/arm/boot/dts/broadcom/bcm-nsp.dtsi' \
      '*/include/dt-bindings/*'
  '';
in
{
  inherit kernel;
  kernelPackages = kp;
  # One board DTB in a `broadcom/` dir, the layout hardware.deviceTree expects.
  dtbs = { name, dts }:
    pkgs.runCommand "${name}-dtbs-${kernel.version}" {
      nativeBuildInputs = [ pkgs.buildPackages.dtc pkgs.buildPackages.stdenv.cc ];
    } ''
      mkdir -p $out/broadcom
      $CC -E -nostdinc -undef -D__DTS__ -x assembler-with-cpp \
        -I ${dtsIncludes}/arch/arm/boot/dts/broadcom \
        -I ${dtsIncludes}/include \
        ${dts} -o board.pp.dts
      dtc -I dts -O dtb -@ -o $out/broadcom/${name}.dtb board.pp.dts
    '';
}
