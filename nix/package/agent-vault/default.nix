{ lib, writeText, writeShellApplication, openbao, coreutils, jq, homeDirectory }:

let
  directory = "${homeDirectory}/.local/state/agent-vault";
  address = "https://10.3.2.24:8200";
  caBundle = writeText "agent-vault-ca.pem" (
    builtins.readFile ./sea1-vault-0.pem + builtins.readFile ./sea420-vault-0.pem
  );
  role = "nepeat-darwin-personal-agents";
  providers = {
    opencode = { path = "opencode"; variable = "OPENCODE_API_KEY"; };
    openrouter = { path = "openrouter"; variable = "OPENROUTER_API_KEY"; };
    volcengine-ark = { path = "volcengine_ark"; variable = "ARK_API_KEY"; };
    deepseek = { path = "deepseek"; variable = "DEEPSEEK_API_KEY"; };
    fireworks = { path = "fireworks"; variable = "FIREWORKS_API_KEY"; };
  };
  vaultEnvironment = ''
    export VAULT_ADDR="''${AGENT_VAULT_ADDR:-${address}}"
    export VAULT_CACERT="''${VAULT_CACERT:-${caBundle}}"
    # bao reads BAO_* first, and the login environment sets those
    export BAO_ADDR="$VAULT_ADDR" BAO_CACERT="$VAULT_CACERT"
    export VAULT_CLIENT_TIMEOUT=5s VAULT_MAX_RETRIES=0
  '';
  policy = writeText "${role}.hcl" (lib.concatMapStringsSep "\n" (entry: ''
    path "secret/data/infra/ai/${entry.path}" {
      capabilities = ["read"]
    }
  '') (lib.attrValues providers));
  agentConfig = writeText "darwin-agent-vault.json" (builtins.toJSON {
    vault = { inherit address; ca_cert = "${caBundle}"; };
    auto_auth.method = [{
      type = "approle";
      config = {
        role_id_file_path = "${directory}/role-id";
        secret_id_file_path = "${directory}/secret-id";
        remove_secret_id_file_after_reading = false;
      };
    }];
    template_config.static_secret_render_interval = "5m";
    template = lib.mapAttrsToList (name: entry: {
      contents = ''{{ with secret "secret/data/infra/ai/${entry.path}" }}{{ .Data.data.key }}{{ end }}'';
      destination = "${directory}/keys/${name}";
      perms = "0600";
      backup = false;
      error_on_missing_key = true;
    }) providers;
  });

  providerKey = writeShellApplication {
    name = "agent-provider-key";
    runtimeInputs = [ openbao ];
    text = ''
      case "''${1:-}" in
        ${lib.concatStringsSep "\n" (lib.mapAttrsToList (name: entry: ''
          ${name})
            key="''${${entry.variable}:-}"
            path=${lib.escapeShellArg entry.path}
            ;;
        '') providers)}
        *)
          echo "usage: agent-provider-key {opencode|openrouter|volcengine-ark|deepseek|fireworks}" >&2
          exit 2
          ;;
      esac

      if [ -z "$key" ]; then
        case "$1" in
          opencode) key="''${OPENCODE_GO_KEY:-}" ;;
          openrouter) key="''${OPENROUTER_KEY:-}" ;;
        esac
      fi
      rendered=${lib.escapeShellArg directory}/keys/"$1"
      if [ -z "$key" ] && [ -s "$rendered" ]; then
        key=$(<"$rendered")
      fi
      if [ -n "$key" ]; then
        printf '%s\n' "$key"
      else
        ${vaultEnvironment}
        bao kv get -mount=secret -field=key "infra/ai/$path"
      fi
    '';
  };
in
{
  inherit address caBundle providerKey;

  agent = writeShellApplication {
    name = "darwin-agent-vault";
    runtimeInputs = [ openbao coreutils ];
    text = ''
      umask 077
      mkdir -p ${lib.escapeShellArg directory}/keys
      chmod 700 ${lib.escapeShellArg directory} ${lib.escapeShellArg directory}/keys
      unset VAULT_ADDR VAULT_TOKEN VAULT_CACERT VAULT_CAPATH VAULT_SKIP_VERIFY
      unset BAO_ADDR BAO_TOKEN BAO_CACERT BAO_CAPATH BAO_SKIP_VERIFY
      exec bao agent -config=${agentConfig}
    '';
  };

  enroll = writeShellApplication {
    name = "agent-vault-enroll";
    runtimeInputs = [ openbao coreutils jq ];
    text = ''
      umask 077
      directory=${lib.escapeShellArg directory}
      mkdir -p "$directory"
      chmod 700 "$directory"
      if [ -e "$directory/secret-id" ] || [ -e "$directory/role-id" ]; then
        echo "Machine enrollment files already exist in $directory." >&2
        exit 1
      fi

      ${vaultEnvironment}
      role=${lib.escapeShellArg role}
      roles=$(bao list -format=json auth/approle/role)
      if ! jq -e --arg role "$role" 'index($role) != null' <<<"$roles" >/dev/null; then
        bao policy write "$role" ${policy} >/dev/null
        bao write "auth/approle/role/$role" \
          token_policies="$role" token_ttl=1h token_max_ttl=24h \
          secret_id_num_uses=0 >/dev/null
      fi

      staging=$(mktemp -d "$directory/.enroll.XXXXXX")
      trap 'rm -f -- "$staging/role-id" "$staging/secret-id"; rmdir -- "$staging"' EXIT
      bao read -field=role_id "auth/approle/role/$role/role-id" > "$staging/role-id"
      bao write -f -field=secret_id "auth/approle/role/$role/secret-id" > "$staging/secret-id"
      mv "$staging/role-id" "$directory/role-id"
      mv "$staging/secret-id" "$directory/secret-id"
      printf 'Enrolled %s.\n' "$role"
    '';
  };

  withProviderKeys = writeShellApplication {
    name = "with-agent-provider-keys";
    runtimeInputs = [ providerKey ];
    text = ''
      ${lib.concatStringsSep "\n" (lib.mapAttrsToList (name: entry: ''
        if [ -z "''${${entry.variable}:-}" ] && key=$(agent-provider-key ${name} 2>/dev/null); then
          export ${entry.variable}="$key"
        fi
      '') providers)}
      unset key
      exec "$@"
    '';
  };
}
