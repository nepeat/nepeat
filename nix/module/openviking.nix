{ config, pkgs, lib, inputs, isStandalone, ... }:
let
  openviking = inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.openviking;
  setupOpenvikingConfig = pkgs.writeShellApplication {
    name = "setup-openviking-config";
    runtimeInputs = with pkgs; [
      coreutils
      curl
      jq
      (openbao.override { withUi = false; })
    ];
    text = builtins.readFile ./openviking/setup-openviking-config.sh;
  };

  openvikingHomeConfig = {
    home.packages = [
      setupOpenvikingConfig
      (if !isStandalone && config.programs.openviking.cliOnly then openviking.ovCli else openviking)
    ];
  };
in
if isStandalone then {
  # This branch is for standalone home-manager
  home = openvikingHomeConfig.home;
} else {
  # This branch is for nix-darwin or NixOS where the home-manager module is loaded
  options.programs.openviking.cliOnly = lib.mkEnableOption "install only the Rust OpenViking client";
  config.home-manager.sharedModules = [ openvikingHomeConfig ];
}
