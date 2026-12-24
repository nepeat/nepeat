# NVIDIA DOCA userspace for a BlueField-2 (package/doca). Off by default.
#
# This only puts commands and libraries on the system. It starts no service,
# loads no kernel module and changes no NIC setting, but some MFT commands
# (mlxconfig, flint, mlxfwmanager, mlxfwreset) can when someone runs them.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.programs.doca;
  doca = pkgs.callPackage ../../package/doca { };

  components = {
    tools = [ doca.tools ];
    flow = [
      doca.sdk
      doca.dpdk-bridge
      doca.flow-tune
    ];
    mft = [ doca.mft ];
  };
in
{
  options.programs.doca = {
    enable = lib.mkEnableOption "NVIDIA DOCA userspace for BlueField-2 (unfree)";

    components = lib.mkOption {
      type = lib.types.listOf (lib.types.enum (lib.attrNames components));
      default = lib.attrNames components;
      example = [ "tools" ];
      description = ''
        Parts to install: `tools` (doca_caps, doca_bench,
        doca_comm_channel_admin, doca_socket_relay), `flow` (the DOCA
        libraries including DOCA Flow, the DPDK bridge and doca_flow_tune) and
        `mft` (NVIDIA's closed firmware tools).
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = pkgs.stdenv.hostPlatform.system == "aarch64-linux";
        message = "programs.doca packages the BlueField Arm (aarch64-linux) build of DOCA only.";
      }
    ];

    environment.systemPackages = lib.concatMap (name: components.${name}) cfg.components;
  };
}
