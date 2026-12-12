{ config, lib, ... }:

let
  unlockKey = lib.findFirst
    (lib.hasSuffix " erin-laptop")
    (throw "The erin-laptop SSH key is required for initrd unlock.")
    config.users.users.erin.openssh.authorizedKeys.keys;
in
{
  zramSwap = {
    enable = true;
    memoryMax = 8 * 1024 * 1024 * 1024;
  };

  boot = {
    kernelParams = [
      "console=tty0"
      "pcie_port_pm=off"
      "pcie_aspm.policy=performance"
    ];

    kernelModules = [
      "kvm-intel"
    ];

    kernel.sysctl = {
      "vm.swappiness" = 80;
    };

    supportedFilesystems = [
      "btrfs"
    ];

    initrd = {
      availableKernelModules = [
        "nvme"
        "xhci_pci"
        "ahci"
        "usbhid"
        "uas"
        "igc"
      ];
      kernelModules = [
        "dm-snapshot"
      ];

      network.ssh = {
        enable = true;
        port = 2222;
        hostKeys = [ "/persist/etc/secrets/initrd/ssh_host_ed25519_key" ];
        authorizedKeys = [ unlockKey ];
        authorizedKeyFiles = [ ];
        extraConfig = ''
          AddressFamily inet
          AllowUsers root
          PermitRootLogin prohibit-password
          AuthenticationMethods publickey
          DisableForwarding yes
          ForceCommand /bin/systemd-tty-ask-password-agent --watch
        '';
      };

      systemd = {
        extraBin.systemd-tty-ask-password-agent =
          "${config.boot.initrd.systemd.package}/bin/systemd-tty-ask-password-agent";
        network = {
          enable = true;
          networks."10-eno1" = {
            matchConfig.Name = "eno1";
            address = [ "10.60.2.208/24" ];
            routes = [ { Gateway = "10.60.2.1"; } ];
            networkConfig = {
              IPv6AcceptRA = false;
              LinkLocalAddressing = "no";
            };
            linkConfig.RequiredForOnline = "no";
          };
        };
      };
    };

    loader = {
      systemd-boot.enable = true;
      efi.canTouchEfiVariables = true;
    };
  };
}
