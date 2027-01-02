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
- m4_air: also removes Apple Intelligence and its models, see [module/no-apple-ai](module/no-apple-ai/default.nix)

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

## The shared wiki

[module/wiki.nix](module/wiki.nix) adds the [wiki](../argocd/sea1/wiki/README.md)
as the MCP server `wiki` to Claude Code, Codex, OpenCode, OMP and Antigravity.
DSH has it in its own module. Every agent starts `wiki-mcp <agent>`, which
uses your OpenBao login to mint a named, one-hour identity token for each call.
If issuance fails, run `bao login`. Writes require the first line `{{tag>ai}}`.

Hermes is not managed here. In `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  wiki:
    command: wiki-mcp
    args: [hermes]
```

## DeepSeek Harness

[module/dsh](module/dsh) is one configuration for the Mac, sea420-desktop and
the standalone home profiles: the same engine (`llm-agents-dsh`), dsh-TUI,
plugins, model routes, MCP servers and settings. The header of
[default.nix](module/dsh/default.nix) lists the commands and the files it owns.

Nix wins over local changes. Every `dsh-tui` launch rewrites the profile
(`package.json`, `cordis.patch.yml`, `pnpm-workspace.yaml`) and
`~/.dsh-tui/settings.json`, and reinstalls the npm plugins when the declared set
changed. Settings or plugins added inside the TUI are gone on the next launch;
add them to the module instead. In `~/.dsh/cordis.patch.yml`, Orca's marked
hooks block is kept.

Update dsh-TUI with `just update-dsh` and switch. dsh itself is pinned by
revision in `flake.nix`, because dsh-TUI only accepts exact dsh releases.

`dsh-tui-incognito` is the same without the OpenViking plugin and its status
field. Each launch gets a temporary `DSH_TUI_SESSION_ROOT` that is removed on
exit, so no transcripts are kept in `~/.dsh/sessions`. The shared `~/.dsh-tui`
is not ephemeral: prompt history, session-list metadata, `last-run.json` and
usage/effect ledgers persist after an incognito launch.
