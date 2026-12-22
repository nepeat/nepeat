# Vault Agent with AppRole auth. Follows the generalprogramming megarepo
# (nix/modules/vault-agent.nix); only the defaults for the address and the
# pinned certificates differ, and come from package/vault here.
#
# The agent authenticates with role_id/secret_id files from
# vaultAgent.credentialsDir (seeded by `just vault-provision` / `just vault-rekey`),
# keeps a token sink in /run/vault-agent, and exposes a local caching
# proxy so services can talk to Vault without their own token.
#
# credentialsDir lives under /var/lib, which the impermanence module
# bind-mounts from /persist by default, so the AppRole pair survives
# reboots on impermanent machines too. Rendered templates should target
# /run so secrets never touch persistent disk.

{
  lib,
  pkgs,
  config,
  ...
}:

let
  cfg = config.vaultAgent;
  vault = pkgs.callPackage ../../package/vault { };
in
{
  options.vaultAgent = {
    enable = lib.mkEnableOption "Vault Agent with AppRole auth";

    address = lib.mkOption {
      type = lib.types.str;
      default = vault.address;
      defaultText = lib.literalMD "the address in `package/vault`";
      description = "Address of the Vault server.";
    };

    caCertFile = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = vault.caBundle;
      defaultText = lib.literalMD "the Vault nodes' pinned certificates";
      description = "CA bundle the agent verifies Vault against (null: system trust store).";
    };

    credentialsDir = lib.mkOption {
      type = lib.types.str;
      default = "/var/lib/vault-agent";
      description = "Directory holding the AppRole role_id/secret_id files.";
    };

    listenerAddress = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1:8100";
      description = "Address of the local caching proxy listener.";
    };

    templates = lib.mkOption {
      type = lib.types.attrsOf (
        lib.types.submodule {
          options = {
            contents = lib.mkOption {
              type = lib.types.str;
              description = "consul-template contents rendering the secret.";
            };
            destination = lib.mkOption {
              type = lib.types.str;
              description = "Path the rendered secret is written to.";
            };
            perms = lib.mkOption {
              type = lib.types.str;
              default = "0600";
              description = "File mode of the rendered secret.";
            };
            command = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              description = "Command to run after the template is rendered.";
            };
          };
        }
      );
      default = { };
      description = "Secrets to render to disk, keyed by a friendly name.";
    };
  };

  config = lib.mkIf cfg.enable {
    services.vault-agent.instances.node.settings = {
      vault = {
        address = cfg.address;
      }
      // lib.optionalAttrs (cfg.caCertFile != null) { ca_cert = toString cfg.caCertFile; };

      auto_auth = {
        method = [
          {
            type = "approle";
            config = {
              role_id_file_path = "${cfg.credentialsDir}/approle_id";
              secret_id_file_path = "${cfg.credentialsDir}/approle_secret";
              remove_secret_id_file_after_reading = false;
            };
          }
        ];

        sink = [
          {
            type = "file";
            config.path = "/run/vault-agent/token";
          }
        ];
      };

      cache.use_auto_auth_token = true;

      listener = [
        {
          type = "tcp";
          address = cfg.listenerAddress;
          tls_disable = true;
        }
      ];

      template = lib.mapAttrsToList (
        _: t:
        {
          inherit (t) contents destination perms;
        }
        // lib.optionalAttrs (t.command != null) { command = t.command; }
      ) cfg.templates;
    };

    systemd.tmpfiles.rules = [
      "d ${cfg.credentialsDir} 0700 root root"
    ];

    # Don't flap while the network (or Vault itself) is still coming up.
    systemd.services.vault-agent-node = {
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      startLimitIntervalSec = lib.mkForce 0;
      serviceConfig.RestartSec = "5s";
    };
  };
}
