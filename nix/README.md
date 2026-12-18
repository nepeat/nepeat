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

On Darwin, `just switch` updates the system profile and runs `activate` from
the closure it already built, so the flake is not evaluated a second time as
root.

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

`just switch personal` owns the DSH configuration and local host plugins:

- `~/.dsh/cordis.patch.yml` comes from [module/dsh/cordis.patch.yml](module/dsh/cordis.patch.yml)
  (the shared Nexus Auto provider and reasoning effort levels).
- `~/.dsh/profiles/dsh-tui/cordis.patch.yml` comes from
  [module/dsh/profile/cordis.patch.yml](module/dsh/profile/cordis.patch.yml)
  plus the local plugin rows generated from [module/dsh/bundles](module/dsh/bundles).
- `~/.dsh-tui/settings.json` comes from the declarative `tuiSettings` in
  [module/dsh/default.nix](module/dsh/default.nix).
- `~/.dsh/AGENTS.md` comes from [module/common/AGENTS.md](module/common/AGENTS.md)
  (the user-global soul/agent instructions for both DSH profiles).

The activation script clobbers those live files on every switch, removes the
old local plugin bundle entries from the profile, and deletes their local
`~/.dsh/bundles` copies. Edit the repository files; runtime changes to the
managed files are overwritten on the next rebuild. The provider patch references
`FIREWORKS_API_KEY` by name, and the Vault helper supplies its value at runtime.
Third-party profile plugins remain in the profile's `package.json` and are
updated by the DSH/TUI tooling.

`dsh-tui-incognito` is the same TUI profile without the OpenViking bundle and
its status field. Each launch gets a fresh temporary `DSH_TUI_SESSION_ROOT`
that the launcher removes on exit, so no DSH session transcripts are kept in
`~/.dsh/sessions`. The shared `~/.dsh-tui` data dir is not ephemeral, though:
prompt history, session-list metadata, `last-run.json`, and usage/effect
ledgers still persist after an incognito launch.
