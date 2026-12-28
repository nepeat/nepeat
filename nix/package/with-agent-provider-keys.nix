# Runs a command with every model provider key it can resolve in the
# environment. A missing key only warns: a key saved in the tool still works.
{ lib, callPackage, writeShellApplication }:

writeShellApplication {
  name = "with-agent-provider-keys";
  runtimeInputs = [ (callPackage ./agent-provider-key.nix { }) ];
  text = ''
    ${lib.concatStrings (lib.mapAttrsToList (name: p: ''
      if [ -z "''${${p.variable}:-}" ]; then
        if key=$(agent-provider-key ${name} 2>/dev/null) && [ -n "$key" ]; then
          export ${p.variable}="$key"
        else
          echo "with-agent-provider-keys: no ${name} key; check Vault connectivity and OpenBao login" >&2
        fi
      fi
    '') (import ./agent-providers.nix))}
    unset key
    exec "$@"
  '';
}
