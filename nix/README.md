# nix/
my nix files for my machines.

i have no idea what i'm doing.

## coming from my current or past company?
looking at this nix base repo after seeing my internal nix flake? turn your head away, this is honestly a trash fire. it "works" for me but it's probably not a fit for your configuration given how things move.

## deploying

Run from this `nix/` directory. Use an explicit `path:` flake reference
so Nix snapshots this directory. An implicit `.` inside this Git checkout
snapshots the whole Git worktree before selecting the flake subdirectory.

```
just switch "$machine"
```

The main nixpkgs input follows `nixpkgs-unstable`, the rolling channel that
publishes after Hydra builds. `just update` refreshes the lock to the latest
promoted revision. The official cache is configured for upstream packages.
Local overrides and packages built directly from upstream sources may still
need to compile.

## machines
- personal

## credits
- this gist for a quick and dirty base https://gist.github.com/jmatsushita/5c50ef14b4b96cb24ae5268dab613050

## Vault provider keys on the personal Mac

The personal nix-darwin configuration installs `agent-provider-key` and an
OpenBao launch agent. The helper checks the provider's environment variable,
the login agent's rendered key, then the user's Vault login. For commands
that expect environment variables, use `with-agent-provider-keys <command>`.

After switching the system, run `agent-vault-enroll` once as the Mac user
with an authenticated Vault admin session. It creates the laptop's own
AppRole when absent and writes the role and SecretID under
`~/.local/state/agent-vault`. The agent authenticates at login and refreshes
the five provider keys there. It exposes no local Vault listener. The keys
and AppRole files are owner-readable and live outside the Nix store.

Fireworks uses the KV v2 path `secret/infra/ai/fireworks`, field `key`.
The existing `nixos-core` policy already permits reads under `infra/`.

## Updating DeepSeek Harness on the personal Mac

`just update` attempts the same update as `just update-dsh` before switching
the system. It delegates to the TUI's updater, which picks an engine version
supported by the TUI's declared peers. The engine lives in a dedicated npm
prefix at `~/.local/share/dsh-runtime/engine`. The TUI stays in its DSH
profile. The [local launchers](module/dsh) load those installs and keep their
Vault and profile settings when either package updates.

`just switch personal` installs the shared [Nexus Auto provider](module/dsh/cordis.patch.yml)
and its reasoning effort levels as `~/.dsh/cordis.patch.yml`. Edit the
repository file for provider-wide changes. Per-profile defaults still belong
in `~/.dsh/profiles/<profile>/cordis.patch.yml`. The managed file references
`FIREWORKS_API_KEY` by name, and the Vault helper supplies its value at runtime.
