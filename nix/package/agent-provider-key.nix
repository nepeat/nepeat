# Prints one model provider's API key, resolved at request time and never
# while evaluating or building Nix: an env file or the environment first, then
# Vault/OpenBao. Shared by the OMP and DSH modules.
{ writeShellApplication, openbao }:

writeShellApplication {
  name = "agent-provider-key";
  runtimeInputs = [ openbao ];
  text = ''
    for envFile in /run/secrets/opencode.env /run/secrets/ark.env; do
      if [ -r "$envFile" ]; then
        set -a
        # shellcheck disable=SC1090
        . "$envFile"
        set +a
      fi
    done

    case "''${1:-}" in
      opencode)
        key="''${OPENCODE_API_KEY:-''${OPENCODE_GO_KEY:-}}"
        secret=infra/ai/opencode
        ;;
      openrouter)
        key="''${OPENROUTER_API_KEY:-''${OPENROUTER_KEY:-}}"
        secret=infra/ai/openrouter
        ;;
      volcengine-ark)
        key="''${ARK_API_KEY:-}"
        secret=infra/ai/volcengine_ark
        ;;
      deepseek)
        key="''${DEEPSEEK_API_KEY:-}"
        secret=infra/ai/deepseek
        ;;
      *) echo 'usage: agent-provider-key {opencode|openrouter|volcengine-ark|deepseek}' >&2; exit 2 ;;
    esac

    if [ -n "$key" ]; then
      printf '%s\n' "$key"
    else
      # OMP gives command-backed keys ten seconds; fail within that window.
      # Match nixos/module/vault-agent.nix; the shell's VAULT_ADDR still
      # points at an old proxy. Keep this override local to the key lookup.
      export VAULT_ADDR="''${AGENT_VAULT_ADDR:-''${OMP_VAULT_ADDR:-http://10.65.67.27:8201}}"
      export VAULT_CLIENT_TIMEOUT=5s VAULT_MAX_RETRIES=0
      bao kv get -mount=secret -field=key "$secret"
    fi
  '';
}
