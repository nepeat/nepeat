{ config, pkgs, lib, isStandalone, ... }:
let
  # `pushover` sends one notification; every script can call it.
  pushover = pkgs.writeShellApplication {
    name = "pushover";
    runtimeInputs = with pkgs; [ coreutils curl jq ];
    text = builtins.readFile ./pushover/pushover.sh;
  };

  # `setup-pushover-config` stores the keys in Vault and/or writes ~/.config/pushover/env.
  setupPushoverConfig = pkgs.writeShellApplication {
    name = "setup-pushover-config";
    runtimeInputs = with pkgs; [
      coreutils
      curl
      jq
      pushover
      (openbao.override { withUi = false; })
    ];
    text = builtins.readFile ./pushover/setup-pushover-config.sh;
  };

  pushoverHomeConfig = {
    home.packages = [ pushover setupPushoverConfig ];
  };
in
if isStandalone then {
  # standalone home-manager
  home = pushoverHomeConfig.home;
} else {
  # nix-darwin or NixOS, where the home-manager module is loaded
  config.home-manager.sharedModules = [ pushoverHomeConfig ];
}
