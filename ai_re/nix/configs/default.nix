# Complete systems built from ../modules, plus the images derived from them.
#   import ./configs { inherit nixpkgs; }  ->  { nixosConfigurations, packages }
# nixpkgs: a nixpkgs flake/input (needs .lib.nixosSystem and to be importable).
# rust: { nixosModules.fand, .consoled } from the monorepo's rust/ (the root
# flake passes it); null: the AS7760/AS7772 keep the older fan monitor and have
# no SAI (theirs is rust/sai, outside path:./nix: their systems do not evaluate
# there, as the DMC-12's; nixtargets KNOWN_BROKEN).
{ nixpkgs, buildSystem ? "x86_64-linux", rust ? null }:
let
  native = import nixpkgs { system = buildSystem; };
  mkHost = platform: modules: nixpkgs.lib.nixosSystem {
    specialArgs.aiReRust = rust;
    modules = modules ++ [ { nixpkgs.buildPlatform = buildSystem; nixpkgs.hostPlatform = platform; } ];
  };

  # --- Accton AS7760-32X ---------------------------------------------------
  as7760Platform = import ./as7760/platform.nix;
  # The SAI of the AS7760 and AS7772: the Rust one in the monorepo's rust/sai
  # (modules/switch/openbcm.nix hardware.openbcm.rustSai; since 2026-11-23,
  # rust/sai/README.md gates G5 / G6). Reachable from the root git flake only.
  saiRust = nixpkgs.lib.optional (rust != null) { hardware.openbcm.rustSai = ../../../rust/sai/nix; };
  # Installed system on the SD card (nixpkgs sd-image layout; deploy in place).
  as7760 = mkHost as7760Platform ([ ./as7760/configuration.nix ../modules/boards/as7760/sd-install.nix ] ++ saiRust);
  # Same system, root in RAM (squashfs store in the initramfs) for TFTP boots.
  as7760Netboot = mkHost as7760Platform ([
    ./as7760/configuration.nix ../modules/profiles/netboot-root.nix ../modules/boards/as7760/sd-persist.nix
  ] ++ saiRust);
  # --- Accton AS7772-32X (AS7760 derivative, same platform) -----------------
  # Installed on the M.2 SATA SSD: the AS7760 image layout, booted by upstream
  # U-Boot's standard boot (extlinux on p1).
  as7772 = mkHost as7760Platform ([
    ./as7772/configuration.nix ../modules/boards/as7760/sd-install.nix ../modules/boards/as7772/ssd-image.nix
  ] ++ saiRust);
  img = ../packages/as7760-images;
  kernel = as7760.config.boot.kernelPackages.kernel;
  # By name, not position: the SDK kmods are in this list too (builtins.head
  # picked them once they sorted first; found by "just test", 2026-11-22).
  fanDriver = nixpkgs.lib.findFirst (p: nixpkgs.lib.hasPrefix "as7760-fan" p.name)
    (throw "as7760: no as7760-fan module in boot.extraModulePackages") as7760.config.boot.extraModulePackages;
  openbcm = import ../packages/openbcm { pkgs = as7760.pkgs; };
  kernelImage = import ../packages/linux-qoriq-t2080/uimage.nix { pkgs = native; targetPkgs = as7760.pkgs; inherit kernel; };
  netboot = import (img + "/netboot-files.nix") { pkgs = native; config = as7760Netboot.config; inherit kernelImage; };

  # --- Edgecore DMC-12-48R-AS0 (Alpine V2) ---------------------------------
  # Installed on the SSD: a full, rebuildable Nix system (nixos-rebuild --target-host).
  dmc12Modules = [ ./dmc12/configuration.nix ../modules/profiles/rebuildable.nix ../modules/boards/dmc12/disk.nix ];
  dmc12 = mkHost "aarch64-linux" dmc12Modules;
  # Same, booted by the chainloaded upstream U-Boot (raw sda1, extlinux on sda2).
  dmc12Chainload = mkHost "aarch64-linux" (dmc12Modules ++ [ { hardware.dmc12.bootLoader = "chainload"; } ]);
  # Same system, root in RAM, for TFTP boots and as the reimaging environment. Not rebuildable:
  # its store is never registered, so a nix GC there would delete the running system.
  dmc12Netboot = mkHost "aarch64-linux" [
    ./dmc12/configuration.nix ../modules/profiles/netboot-root.nix { boot.loader.grub.enable = false; }
  ];
  dmc12NetbootFiles = import ../packages/dmc12-images/netboot-files.nix { pkgs = native; config = dmc12Netboot.config; };
  # Installable Debian packages for the same kernel (linux-image, linux-headers,
  # linux-libc-dev), for installing a Debian system on a DMC-12.
  # Debian hosts get the "host" kernel variant (firewall/VPN/VLAN, USB console
  # cables, kexec, AppArmor/audit) instead of the console appliance's minimal.
  dmc12Debian = mkHost "aarch64-linux" (dmc12Modules ++ [ { hardware.alpineV2.kernelVariant = "host"; } ]);
  dmc12KernelDebs = import ../packages/dmc12-kernel-debs {
    inherit (nixpkgs) lib;
    pkgs = native;
    kernel = dmc12Debian.config.boot.kernelPackages.kernel;
    extraModules = dmc12Debian.config.boot.extraModulePackages;
    dtbs = dmc12Debian.config.system.build.alpineDtbs;
  };

  # --- Edgecore AS5114-48X (Armada 7040) -----------------------------------
  # Installed on the SATA SSD (sd-image layout), booted by the factory U-Boot's sysboot.
  as5114 = mkHost "aarch64-linux" [ ./as5114/configuration.nix ];

  # --- Delta/DNI 3048UP "AZ3048UP" (Helix4, armv7l) ------------------------
  # Root in RAM over TFTP from the factory U-Boot; nothing on the box is written.
  az3048upNetboot = mkHost "armv7l-linux" [
    ./az3048up/configuration.nix ../modules/profiles/netboot-root.nix
    { boot.loader.grub.enable = false; boot.consoleLogLevel = 7; boot.kernelParams = [ "user_debug=31" ]; } # bring-up: verbose
  ];
  az3048upNetbootFiles = import ../packages/az3048up-images/netboot-files.nix { pkgs = native; config = az3048upNetboot.config; };
in {
  # az3048up: its only system so far is the RAM-root one (nothing is installed on the box).
  nixosConfigurations = { inherit as7760 as7772 dmc12 as5114; as7760-netboot = as7760Netboot; dmc12-netboot = dmc12Netboot; az3048up = az3048upNetboot; };
  packages = {
    as5114-system = as5114.config.system.build.toplevel;
    as5114-sd-image = as5114.config.system.build.sdImage;
    dmc12-system = dmc12.config.system.build.toplevel;
    dmc12-kernel = dmc12.config.boot.kernelPackages.kernel;
    dmc12-kernel-debs = dmc12KernelDebs;
    dmc12-kernel-host = dmc12Debian.config.boot.kernelPackages.kernel;
    dmc12-dtbs = dmc12.config.system.build.alpineDtbs;
    dmc12-disk-image = dmc12.config.system.build.diskImage;
    dmc12-disk-image-chainload = dmc12Chainload.config.system.build.diskImage;
    dmc12-netboot = dmc12NetbootFiles;
    az3048up-kernel = az3048upNetboot.config.boot.kernelPackages.kernel;
    az3048up-dtbs = az3048upNetboot.config.system.build.iprocDtbs;
    az3048up-netboot = az3048upNetbootFiles;
    as7772-system = as7772.config.system.build.toplevel;
    as7772-sd-image = as7772.config.system.build.sdImage;
    as7760-system = as7760.config.system.build.toplevel;
    as7760-kernel = kernel;
    as7760-kernel-config = kernel.configfile;
    as7760-kernel-image = kernelImage;
    as7760-fan-driver = fanDriver;
    # Broadcom OpenBCM SDK for this board's kernel/userspace (see packages/openbcm).
    as7760-openbcm-kmods = openbcm.kmodsFor kernel;
    as7760-bcm-user = openbcm.bcm-user { };
    # Installed system image (first install; later: nixos-rebuild in place).
    as7760-sd-image = as7760.config.system.build.sdImage;
    as7760-boot-files = import (img + "/boot-files.nix") { pkgs = native; targetPkgs = as7760.pkgs; config = as7760.config; inherit kernelImage; };
    as7760-netboot = netboot;
    # RAM-root alternative: SD as a read-only boot medium (sd-persist.nix).
    as7760-sd-image-ram = import (img + "/sd-image-ram.nix") { pkgs = native; bundle = netboot; };
    as7760-ram-probe = import (img + "/ram-probe.nix") { pkgs = native; targetPkgs = as7760.pkgs; inherit kernelImage kernel fanDriver; };
    # Budget on the real transitive runtime closure; separate so a failure is inspectable.
    as7760-size-check = native.runCommand "as7760-runtime-size-check" {
      nativeBuildInputs = [ native.python3 ];
      closure = native.closureInfo { rootPaths = [ as7760.config.system.build.toplevel ]; };
    } ''
      python3 ${img + "/check-size.py"} "$closure/store-paths" "$out"
    '';
  };
}
