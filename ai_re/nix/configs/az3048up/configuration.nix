# Delta 3048UP ("AZ3048UP"): one image for every unit, no identity baked in.
# Hardware is modules/boards/az3048up, the base is profiles/appliance.nix,
# root keys and the management network are ../lab-access.nix.
{ config, lib, pkgs, ... }:
{
  imports = [ ../lab-access.nix ../../modules/profiles/appliance.nix ../../modules/boards/az3048up ];
  system.stateVersion = "26.11";
  networking.hostName = lib.mkDefault "az3048up";
  # eth0 (bgmac, the front "management" RJ45) takes DHCP: ../lab-access.nix.
}
