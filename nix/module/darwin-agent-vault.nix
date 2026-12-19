{ config, lib, pkgs, ... }:

let
  vault = pkgs.callPackage ../package/vault { };
  agentVault = pkgs.callPackage ../package/agent-vault { inherit (config.home) homeDirectory; };
in
{
  home.packages = [ agentVault.agent agentVault.enroll agentVault.providerKey agentVault.withProviderKeys ];
  home.sessionVariables = {
    VAULT_ADDR = vault.address;
    VAULT_CACERT = "${vault.caBundle}";
  };

  launchd.enable = true;
  launchd.agents.agent-vault = {
    enable = true;
    config = {
      ProgramArguments = [ (lib.getExe agentVault.agent) ];
      RunAtLoad = true;
      KeepAlive = true;
      ThrottleInterval = 15;
    };
  };
}
