{
  nixpkgs ? <nixpkgs>,
  appUrl,
  sshKey,
}:
let
  host = { modulesPath, ... }: {
    imports = [
      (modulesPath + "/profiles/minimal.nix")
      ./module.nix
    ];
    system.stateVersion = "26.11";
    system.disableInstallerTools = true;
    nixpkgs.hostPlatform = "x86_64-linux";
    nix.channel.enable = false;
    nix.settings.max-jobs = 0;
    networking.hostName = "label-station";
    networking.useNetworkd = true;
    networking.useDHCP = true;
    services.timesyncd.enable = true;
    services.openssh = {
      enable = true;
      openFirewall = true;
      settings = {
        PasswordAuthentication = false;
        KbdInteractiveAuthentication = false;
        PermitRootLogin = "prohibit-password";
      };
    };
    users.users.root.openssh.authorizedKeys.keys = [ sshKey ];
    boot = {
      loader = {
        systemd-boot.enable = true;
        systemd-boot.configurationLimit = 2;
        efi.canTouchEfiVariables = false;
      };
      initrd.availableKernelModules = [
        "xhci_pci"
        "ehci_pci"
        "ahci"
        "nvme"
        "uas"
        "usb_storage"
        "sd_mod"
        "mmc_block"
        "sdhci_pci"
        "sdhci_acpi"
      ];
      kernelParams = [ "panic=10" ];
      tmp.useTmpfs = true;
    };
    fileSystems = {
      "/" = {
        device = "/dev/disk/by-label/BINV-ROOT";
        fsType = "ext4";
        options = [ "noatime" ];
      };
      "/boot" = {
        device = "/dev/disk/by-label/BINV-BOOT";
        fsType = "vfat";
        options = [ "umask=0077" ];
      };
    };
    services.journald.settings.Journal = {
      Storage = "volatile";
      RuntimeMaxUse = "16M";
    };
    services.binventory-printer = {
      enable = true;
      inherit appUrl;
      printerNetworks = [ ];
      usbBindings = {
        tape = {
          kind = "signmaker";
          vid = "face";
          pid = "0101";
        };
        labels = {
          kind = "zebra";
          vid = "face";
          pid = "0102";
          dpi = 203;
        };
      };
    };
  };
in
(import (nixpkgs + "/nixos") {
  system = "x86_64-linux";
  configuration = host;
}).system
