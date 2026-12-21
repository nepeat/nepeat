{ config, pkgs, lib, isStandalone, ... }:
let
  vault = pkgs.callPackage ../package/vault { };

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
    # pin the cluster address and certs like agent-provider-key does, so a stale
    # VAULT_ADDR/BAO_ADDR in the login environment can't send it to the old proxy
    text = ''
      export VAULT_ADDR="''${PUSHOVER_VAULT_ADDR:-${vault.address}}"
      export BAO_ADDR="$VAULT_ADDR"
      export VAULT_CACERT="${vault.caBundle}" BAO_CACERT="${vault.caBundle}"
      export VAULT_CLIENT_TIMEOUT=10s
    '' + builtins.readFile ./pushover/setup-pushover-config.sh;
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
