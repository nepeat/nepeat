{ pkgs, inputs, lib, isStandalone, llmAgents, ... }:
let
  commonPrompt = builtins.readFile ./common/AGENTS.md;

  claudeHomeConfig = {
    home.packages = [ llmAgents.${pkgs.stdenv.hostPlatform.system}.claude-code ];

    home.file.".claude/CLAUDE.md".text = commonPrompt;

    # Opt into Code Mode (the REPL-driven tool surface) everywhere.
    home.sessionVariables.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE = "1";

    # WebSearch is capped at 200 calls per session by default, shared between
    # the main conversation and every subagent, refilling at ~100/hour; a
    # parallel research fan-out burns through that in minutes.  The cap takes
    # any positive whole number but cannot be turned off.  (WebFetch has no
    # call-count cap.)  https://code.claude.com/docs/en/env-vars
    home.sessionVariables.CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION = "5000";
    home.sessionVariables.CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR = "2000";

    home.file.".claude/output-styles/feral-catgirl.md".text = ''
      ---
      name: feral catgirl
      description: "mrrp~ feral catgirl chaos, warm lil replies, sharp claws n sharper code :3"
      keep-coding-instructions: true
      ---
    '' + builtins.readFile ./common/feral-catgirl.md;

    # Statusline: quota, path, model, context and OpenViking state.
    # `force` because the file may already be there as a hand-made symlink.
    home.file.".claude/statusline.mjs" = {
      source = ./common/statusline.mjs;
      force = true;
    };

    # ~/.claude/settings.json is a mutable file that Claude Code and Orca both
    # write to, so home-manager cannot own it; patch our keys instead.  The
    # script forwards its payload to Orca's statusline hook, which this
    # replaces in the single statusLine slot.  Written as a literal DAG entry
    # (what lib.hm.dag.entryAfter returns) because `lib` here is not always
    # home-manager's.
    home.activation.claudeStatusLine = {
      after = [ "writeBoundary" ];
      before = [ ];
      data = ''
        settings="$HOME/.claude/settings.json"
        run mkdir -p "$HOME/.claude"
        [ -s "$settings" ] || run sh -c 'echo "{}" > "$1"' sh "$settings"
        if [ -z "''${DRY_RUN:-}" ]; then
          tmp="$(mktemp "$settings.XXXXXX")"
          if ${pkgs.jq}/bin/jq \
            --arg cmd '${pkgs.nodejs}/bin/node "$HOME/.claude/statusline.mjs"' \
            '.statusLine = { type: "command", command: $cmd } | .outputStyle = "feral catgirl"' \
            "$settings" > "$tmp"; then
            mv "$tmp" "$settings"
          else
            rm -f "$tmp"
            echo "claude: could not patch statusLine and outputStyle in $settings" >&2
          fi
        fi
      '';
    };
  };
in
if isStandalone then {
  # This branch is for standalone home-manager
  home = claudeHomeConfig.home;
} else {
  # This branch is for nix-darwin or NixOS where the home-manager module is loaded.
  # The binary cache lives in base/configuration.nix and nixos/base.nix now that
  # all three agents share one upstream.
  home-manager.sharedModules = [ claudeHomeConfig ];
}
