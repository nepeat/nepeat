# The wiki's MCP server as a command: `wiki-mcp <agent>`. The agent names are the
# fields of secret/infra/wiki; argocd/sea1/wiki/setup.py creates them.
{ callPackage, writeShellApplication, python3, openbao }:

let
  vault = callPackage ./vault { };
in
writeShellApplication {
  name = "wiki-mcp";
  runtimeInputs = [ openbao python3 ];
  text = ''
    # The same address and pinned certificates as agent-provider-key.
    export BAO_ADDR="''${AGENT_VAULT_ADDR:-${vault.address}}" BAO_CACERT="''${VAULT_CACERT:-${vault.caBundle}}"
    export VAULT_CLIENT_TIMEOUT=5s VAULT_MAX_RETRIES=0
    exec python3 ${./wiki-mcp.py} "$@"
  '';
}
