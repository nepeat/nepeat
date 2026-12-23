# Prints one model provider's API key, resolved at request time and never
# while evaluating or building Nix: an env file or the environment first, then
# the key the Mac's agent-vault rendered, then Vault/OpenBao. Shared by the OMP
# and DSH modules on every machine; the providers are in agent-providers.nix.
{ lib, callPackage, writeShellApplication, openbao }:

let
  vault = callPackage ./vault { };
  providers = import ./agent-providers.nix;
  # "{A:-{B:-}}"
  fromEnvironment = p: lib.foldr (v: rest: "\${${v}:-${rest}}") "" ([ p.variable ] ++ p.aliases or [ ]);
in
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
      ${lib.concatStrings (lib.mapAttrsToList (name: p: ''
        ${name}) key="${fromEnvironment p}"; secret=infra/ai/${p.path} ;;
      '') providers)}
      *) echo 'usage: agent-provider-key {${lib.concatStringsSep "|" (lib.attrNames providers)}}' >&2; exit 2 ;;
    esac

    rendered="$HOME/.local/state/agent-vault/keys/$1"
    if [ -z "$key" ] && [ -s "$rendered" ]; then
      key=$(<"$rendered")
    fi

    if [ -n "$key" ]; then
      printf '%s\n' "$key"
    else
      # OMP gives command-backed keys ten seconds; fail within that window.
      # The address and pinned certs come from package/vault; AGENT_VAULT_ADDR /
      # OMP_VAULT_ADDR still override the address.
      export VAULT_ADDR="''${AGENT_VAULT_ADDR:-''${OMP_VAULT_ADDR:-${vault.address}}}"
      export VAULT_CACERT="''${VAULT_CACERT:-${vault.caBundle}}"
      # bao reads BAO_* first, and the login environment sets those
      export BAO_ADDR="$VAULT_ADDR" BAO_CACERT="$VAULT_CACERT"
      export VAULT_CLIENT_TIMEOUT=5s VAULT_MAX_RETRIES=0
      bao kv get -mount=secret -field=key "$secret"
    fi
  '';
}
