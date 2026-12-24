# What the installed system (default.nix) and the RAM image (ram.nix) share.
{ lib, ... }:

{
  system.stateVersion = "26.11";

  imports = [ ../../module/bf2 ];

  hardware.bluefield2.trimKernel = true;

  # oob_net0 (the RJ45) is the management port; tmfifo_net0 is the fallback that
  # needs no cable. Neither holds up boot.
  #
  # The SFP28 uplinks are only brought up for LLDP: in DPU mode the host's ports
  # carry no traffic until switchdev and a bridge are set up here. The third
  # function (03:00.3) stays unmanaged and must never be put in switchdev mode.
  #
  # LLDP is networkd's, limited to the physical ports. LLDP=true keeps every
  # neighbor; the default drops those that are not routers. base.nix's lldpd
  # would talk on every interface, the host link included.
  services.lldpd.enable = lib.mkForce false;
  networking.useDHCP = false;
  networking.useNetworkd = true;
  systemd.network = {
    enable = true;
    wait-online.enable = false;
    networks."10-tmfifo" = {
      matchConfig.Name = "tmfifo_net0";
      address = [ "192.168.100.2/30" ];
      networkConfig.LinkLocalAddressing = "no";
    };
    networks."10-oob" = {
      matchConfig.Name = "oob_net0";
      networkConfig = {
        DHCP = "yes";
        IPv6AcceptRA = true;
        LLDP = true;
        EmitLLDP = true;
      };
      # The same lease for the RAM image and the installed system.
      dhcpV4Config.ClientIdentifier = "mac";
    };
    networks."20-uplinks" = {
      matchConfig.Name = "p0 p1";
      networkConfig = {
        LinkLocalAddressing = "no";
        IPv6AcceptRA = false;
        LLDP = true;
        EmitLLDP = true;
      };
    };
  };

  # The console is only reachable from the PCIe host or the board's UART;
  # every network login is SSH-key-only.
  services.getty.autologinUser = "root";

  # Nothing on this card wants these from the shared base.
  nix.remoteBuilders.enable = false;
  programs.nix-index.enable = lib.mkForce false;
  programs.nix-index-database.comma.enable = lib.mkForce false;
  programs.direnv.enable = lib.mkForce false;
  documentation.enable = false;
  services.journald.settings.Journal.SystemMaxUse = lib.mkForce "200M";
  # Both would put source trees in the closure.
  environment.sessionVariables.FLAKE = lib.mkForce null;
  nixpkgs.flake.source = lib.mkForce null;

  # Same root keys as cs8210 and tn48m.
  users.users.root.openssh.authorizedKeys.keys = [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMVk9i7FG7dc9r4ixwAJT7uPLH3UuqbwIgeZ7Ytmnpvv"
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBdCw3FOLZYLg9E9VSbJYhFFFOFYOS+F0Fzi7PZPW+tv"
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII1xDf7IxdQU/hIvDYL6VCzfV14ZbfyLxJnIYFsBHqxI"
    "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBI6/FNMHDsQ/b6I2vjOeTyyQh02kdSDKRR2FQHGe72DLwypxHO7QTYnhVs9q5GRsFRC0Dj8zwBg+ve/9Ny3I2b0="
    "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQCkEDEKqOyMe6QHZ9stWPbm+lE+NKoEer6BRW8LmEAZ7ekxjY+OiBmh0sBLMBbeOMannm7fvQ27bShZCnglDaW9k5Rf2d7vdmRBbvGkNjvg6nbFJT6M64yi8jxPt2FixDhrkcDlFUbKCZMGEJ6z5vSHm5pqDnRXdse3KPQ+Ul8h5pSfM31Nubto4onhhu0xfFuLorxUFD1/opvLs9y/geqQQ8T+zu5Ms05MfVvGD1S+Uo+EieOnhore7KdcfhG4Fi0AkwpfVVB91DS6SVSQJSbVIKLo366PVEl9JdAn59ZvaEOxq70yW36YOIRAFAm1ANLYj3jhbxf68ds7+RjgOqXH"
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA60KDLPhZaDPbstXgHVK4RnZq3dSzfbVzfVBheWOMb+ root@sea420-desktop"
  ];
}
