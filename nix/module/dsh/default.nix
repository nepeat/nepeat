# DeepSeek Harness ("the fat whale") with the dsh-TUI terminal UI
# (https://github.com/ccch1mneyyy/dsh-TUI): one configuration for every machine.
#
#   dsh-tui / dst       dsh --profile dsh-tui; doctor/safe/version/help go to
#                       dsh-TUI's own launcher, update is refused (bump the pins)
#   dsh-tui-incognito   the same without OpenViking; sessions go to a temp
#                       directory that is removed on exit
#   dsh                 the upstream launcher with the provider keys exported
#
# Nix owns the files below. dsh-sync-config rewrites them on every dsh-tui
# launch, so edits made in the TUI or by hand don't last. A switch writes only
# the first line's: running sessions reload their profile when it changes, and
# its patch and package.json have to change together.
#   ~/.dsh/AGENTS.md, ~/.dsh/cordis.patch.yml (Orca's marked block is kept)
#   ~/.dsh/profiles/{dsh-tui,dsh-tui-incognito}/{package.json,cordis.patch.yml}
#   ~/.dsh/profiles/dsh-tui/pnpm-workspace.yaml, ~/.dsh-tui/settings.json
#
# dsh comes from llm-agents-dsh (a pinned llm-agents) and dsh-TUI's version from
# the dsh-tui-src input. dsh-TUI pins its dsh peers to exact releases, so
# evaluation warns when they don't match; update both together. The npm plugins
# still install into the profile through dsh plugin (pnpm), which is how dsh
# loads bundles; that runs at launch whenever the declared set changed.
{ pkgs, inputs, lib, isStandalone, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;
  # not llm-agents: held at the newest release dsh-TUI accepts (see flake.nix)
  dsh = inputs.llm-agents-dsh.packages.${system}.dsh;
  withProviderKeys = pkgs.callPackage ../../package/with-agent-provider-keys.nix { };
  wikiMcp = pkgs.callPackage ../../package/wiki-mcp.nix { };
  routes = import ./routes.nix { inherit lib; };
  json = name: value: pkgs.writeText name (builtins.toJSON value);
  # one block-style item per entry: Orca appends block YAML to the global patch
  patch = name: entries: pkgs.writeText name (lib.concatMapStrings (e: "- ${builtins.toJSON e}\n") entries);

  tuiPackage = "@deepseek-harness-tui/dsh-tui";
  tuiManifest = lib.importJSON "${inputs.dsh-tui-src}/package.json";
  tuiVersion = tuiManifest.version;
  tuiPeers = tuiManifest.peerDependencies."@deepseek-ai/dsh-agent" or "";
  tuiCompatible = lib.elem dsh.version (map lib.trim (lib.splitString "||" tuiPeers));
  memoryPlugin = "@openviking/dsh-memory-plugin";

  # The Claude Code subagent backend runs the CLI from the Agent SDK's platform
  # package. Stand in one whose claude is our Claude Code, and override the SDK
  # to the matching release (CLI 2.1.N ships in SDK 0.3.N): the pinned SDK's own
  # CLI is older (rejects claude-mythos-5-2 from ~/.claude/settings.json) and a
  # prebuilt binary NixOS can't run.
  claudeCode = inputs.llm-agents.packages.${system}.claude-code;
  agentSdkVersion = "0.3." + lib.last (lib.splitString "." claudeCode.version);
  node = pkgs.stdenv.hostPlatform.node;
  agentSdkPackage = "@anthropic-ai/claude-agent-sdk-${node.platform}-${node.arch}";
  agentSdkPlatform = pkgs.runCommand "claude-agent-sdk-${node.platform}-${node.arch}-nix-${agentSdkVersion}" { } ''
    mkdir -p $out
    ln -s ${claudeCode}/bin/claude $out/claude
    ln -s ${json "package.json" {
      name = agentSdkPackage;
      version = agentSdkVersion;
      os = [ node.platform ];
      cpu = [ node.arch ];
      description = "Claude Code from llm-agents (${claudeCode.version}) standing in for the bundled CLI";
    }} $out/package.json
  '';
  agentSdkPins = {
    "@anthropic-ai/claude-agent-sdk" = agentSdkVersion;
    ${agentSdkPackage} = "link:${agentSdkPlatform}";
  };

  # Our dsh-opencode-go fork: provider "DSH OpenCode Go", Responses over WebSocket.
  opencodeGo = pkgs.callPackage ../../package/dsh-opencode-go.nix { src = inputs.dsh-opencode-go-src; };

  # npm plugins. The @deepseek-ai ones pin their dsh peers exactly.
  dependencies = {
    ${tuiPackage} = tuiVersion;
    ${memoryPlugin} = "1.0.1"; # dsh peers >=0.1.7-rc.2 <1.0.0
    # Orca writes an orca-agent-hooks entry for this one into the global patch
    "@deepseek-ai/dsh-hooks-claude-code" = dsh.version;
    "@deepseek-ai/dsh-hook-protocol" = dsh.version; # its peer
    "@deepseek-ai/dsh-subagent-claude-code" = dsh.version;
    dsh-opencode-go = "file:${opencodeGo}/dsh-opencode-go.tgz";
    # also direct: pnpm won't materialise a link: override of an optional dependency
    ${agentSdkPackage} = agentSdkPins.${agentSdkPackage};
  };
  bundles = [
    "@deepseek-ai/dsh-base"
    tuiPackage
    memoryPlugin
    "@deepseek-ai/dsh-subagent-claude-code"
    "dsh-opencode-go"
  ];
  manifest = name: exclude: json "dsh-${name}-package.json" {
    name = "dsh-profile-${name}";
    private = true;
    dependencies = removeAttrs dependencies exclude;
    dsh.profile.bundles = lib.subtractLists exclude bundles;
  };
  # pnpm and the TUI updater edit individual YAML keys in place.
  workspace = pkgs.writeText "dsh-pnpm-workspace.yaml" ''
    packages:
      - "."
    nodeLinker: hoisted
    autoInstallPeers: false
    overrides:
    ${lib.concatStringsSep "\n" (lib.mapAttrsToList
      (name: version: "  ${builtins.toJSON name}: ${builtins.toJSON version}") agentSdkPins)}
    minimumReleaseAgeExclude:
    ${lib.concatStringsSep "\n" (map
      (name: "  - ${builtins.toJSON name}") (lib.attrNames agentSdkPins))}
  '';

  # Every profile: the shared Nexus Auto route.
  globalPatch = patch "dsh-global.patch.yml" [{
    insert = [{
      id = "llm-pi-ai-fireworks-nexus";
      name = "@deepseek-ai/dsh-llm-pi-ai/provider";
      config = routes.nexus;
    }];
  }];

  # Hosted and keyless: exa is web search/fetch, context7 library docs.
  mcpServers = {
    exa = "https://mcp.exa.ai/mcp";
    context7 = "https://mcp.context7.com/mcp";
  };
  profilePatch = [
    { id = "llm-pi-ai"; config.providers = routes.providers; }
    { id = "agent-default-model"; config = { provider = routes.nexus.provider; model = "auto"; }; }
    # Cross-provider subagents: recorded in each new top-level session.
    { id = "dsh-tui-subagent-model-selection-settings"; config = { enabled = true; allowedModels = routes.subagents; }; }
    # Shipped disabled: lets agents message/interrupt/wait on their subagents.
    { id = "tool-subagent-control"; disabled = false; }
    # Run these chat-completions models as Responses over WebSocket (delta
    # turns), falling back to chat completions. Each family passed a text and a
    # tool-call round trip on 2026-12-12 (scripts/probe-tools.ts in the fork).
    # Messages/Gemini models stay off until thinking/tool replay is tested.
    { id = "opencode-go"; config = {
        transport = "auto";
        websocketModels = [ "deepseek-*" "glm-*" "kimi-*" "mimo-*" "hy4*" "minimax-m3.1-*" "minimax-m4*" "step-*" "longcat-*" ];
      }; }
    { insert = lib.mapAttrsToList (name: url: {
        id = "mcp-${name}";
        name = "@deepseek-ai/dsh-mcp-client";
        config = { serverName = name; transport = "streamable-http"; inherit url; startupTimeoutMs = 15000; };
      }) mcpServers; }
    # Local plugins (./bundles) load from the store, without pnpm.
    { insert = [
        { id = "nexus-status"; name = "${./bundles/dsh-tui-nexus-status}/index.js"; }
        # Ark's rolling 5-hour quota answers 429 "It will reset at <time>"
        # (param=AccountQuotaExceeded), which dsh gives up on after five quick
        # retries. Wait for the reset (+1 min) and retry the step; a reset more
        # than 6 h out (weekly/monthly quota) still fails.
        { id = "quota-retry"; name = "${./bundles/dsh-quota-retry}/index.js";
          config.providers.volcengine-ark = {
            match = "AccountQuotaExceeded|usage quota";
            fallbackDelayMs = 30 * 60 * 1000;
            slackMs = 60 * 1000;
            maxDelayMs = 6 * 3600 * 1000;
          }; }
      ]; }
  ];
  tuiPatch = patch "dsh-tui.patch.yml" (profilePatch ++ [
    { insert = [
        { id = "ov-status"; name = "${./bundles/dsh-tui-ov-status}/index.js"; }
        # The shared wiki; see ../wiki.nix. Not in incognito.
        { id = "mcp-wiki"; name = "@deepseek-ai/dsh-mcp-client";
          config = {
            serverName = "wiki";
            transport = "stdio";
            command = "${wikiMcp}/bin/wiki-mcp";
            args = [ "dsh" ];
            startupTimeoutMs = 15000;
          }; }
      ]; }
  ]);
  incognitoPatch = patch "dsh-tui-incognito.patch.yml" (profilePatch ++ [
    { id = "session-projection-cache"; disabled = true; }
  ]);

  # Model and thinking are off because the nexus-status plugin shows them.
  tuiSettings = json "dsh-tui-settings.json" {
    version = 1;
    values = {
      lang = "en";
      minimal = false;
      companion.skin = "whaleGirl";
      thinkingFold = "full";
      toolBackground = "none";
      scrollGutter = "timeline";
      statusBar = {
        tokens = true;
        tps = true;
        gitBranch = true;
        mode = true;
        cacheScope = "both";
        cache = false;
        model = false;
        sessionTitle = false;
        thinking = false;
      };
    };
    imported = { from = "none"; at = 0; };
  };

  # Everything but package.json, which the launcher changes together with an install.
  syncConfig = pkgs.writeShellApplication {
    name = "dsh-sync-config";
    runtimeInputs = [ pkgs.coreutils pkgs.gnused pkgs.diffutils ];
    text = ''
      home="''${DSH_HOME:-$HOME/.dsh}"
      profiles="$home/profiles"

      # own <source> <file>: replace the file when it differs
      own() {
        if [ -L "$2" ] || ! cmp -s "$1" "$2"; then
          mkdir -p "$(dirname "$2")"
          tmp="$(mktemp "$2.XXXXXX")"
          cat "$1" > "$tmp"
          mv -f "$tmp" "$2"
        fi
      }

      # Orca keeps its hooks entry in a marked block of the global patch.
      global="$(mktemp)"
      trap 'rm -f "$global"' EXIT
      cat ${globalPatch} > "$global"
      if [ -f "$home/cordis.patch.yml" ]; then
        sed -n '/^# >>> orca-managed-dsh-hooks/,/^# <<< orca-managed-dsh-hooks/p' "$home/cordis.patch.yml" >> "$global"
      fi
      own "$global" "$home/cordis.patch.yml"
      [ "''${1:-}" != --global ] || exit 0

      own ${tuiPatch} "$profiles/dsh-tui/cordis.patch.yml"
      own ${workspace} "$profiles/dsh-tui/pnpm-workspace.yaml"
      own ${incognitoPatch} "$profiles/dsh-tui-incognito/cordis.patch.yml"
      own ${manifest "dsh-tui-incognito" [ memoryPlugin ]} "$profiles/dsh-tui-incognito/package.json"
      if [ -e "$profiles/dsh-tui-incognito/node_modules" ] && [ ! -L "$profiles/dsh-tui-incognito/node_modules" ]; then
        rm -rf "$profiles/dsh-tui-incognito/node_modules"
      fi
      ln -sfn ../dsh-tui/node_modules "$profiles/dsh-tui-incognito/node_modules"

      own ${tuiSettings} "$HOME/.dsh-tui/settings.json"
      # The first-run screen only asks for what is set above.
      [ -e "$HOME/.dsh-tui/onboarding.json" ] \
        || printf '{"completed":true,"version":1}\n' > "$HOME/.dsh-tui/onboarding.json"
    '';
  };

  dshWithKeys = pkgs.writeShellApplication {
    name = "dsh";
    text = ''
      # Package management and diagnostics need no provider keys.
      case "''${1:-}" in plugin) exec ${dsh}/bin/dsh "$@" ;; esac
      for argument in "$@"; do
        case "$argument" in
          --help|-h|--version|-V|--dump-config|--dump-config-schema|--dump-default-config)
            exec ${dsh}/bin/dsh "$@" ;;
        esac
      done
      exec ${withProviderKeys}/bin/with-agent-provider-keys ${dsh}/bin/dsh "$@"
    '';
  };

  tuiManifestFile = manifest "dsh-tui" [ ];
  mkTui = name: launch: pkgs.writeShellApplication {
    inherit name;
    # dsh plugin forwards to pnpm (dsh-TUI needs pnpm >= 10).
    runtimeInputs = [ dshWithKeys syncConfig pkgs.jq pkgs.pnpm pkgs.nodejs_24 pkgs.coreutils ];
    text = ''
      dir="''${DSH_HOME:-$HOME/.dsh}/profiles/dsh-tui"
      launcher="$dir/node_modules/${tuiPackage}/bin/dsh-tui.js"
      export DSH_TUI_UPDATE_ENGINE=0 DSH_TUI_UPDATE_LAUNCHER=0

      case "''${1:-}" in
        update)
          echo "${name}: managed by Nix; run 'just update-dsh' and switch instead" >&2
          exit 2 ;;
        doctor|safe|version|help|--version|-v|--help|-h)
          [ -f "$launcher" ] && exec node "$launcher" "$@" ;;
      esac

      dsh-sync-config

      # Install when package.json isn't the declared one, or the last install
      # of it didn't finish (no matching stamp).
      stamp="$dir/.nix-installed"
      want="${tuiManifestFile} ${workspace}"
      same() { [ "$(jq -S . "$1" 2>/dev/null)" = "$(jq -S . "$2")" ]; }
      if [ "$(cat "$stamp" 2>/dev/null)" != "$want" ] || ! same "$dir/package.json" ${tuiManifestFile} || [ ! -f "$launcher" ]; then
        echo "${name}: installing the declared plugins into the dsh-tui profile…" >&2
        rm -f "$stamp"
        [ ! -f "$dir/package.json" ] || cp "$dir/package.json" "$dir/package.json.previous"
        cat ${tuiManifestFile} > "$dir/package.json.new"
        mv -f "$dir/package.json.new" "$dir/package.json"
        if dsh plugin --profile dsh-tui install >&2; then
          printf '%s\n' "$want" > "$stamp"
        elif [ -f "$launcher" ]; then
          [ ! -f "$dir/package.json.previous" ] || cp "$dir/package.json.previous" "$dir/package.json"
          echo "${name}: install failed; starting with what is installed, retrying next launch" >&2
        else
          echo "${name}: install failed" >&2
          exit 1
        fi
      fi

      ${launch}
    '';
  };
  dshTui = mkTui "dsh-tui" ''exec dsh --profile dsh-tui "$@"'';
  dshTuiIncognito = mkTui "dsh-tui-incognito" ''
    DSH_TUI_SESSION_ROOT="$(mktemp -d "''${TMPDIR:-/tmp}/dsh-tui-incognito.XXXXXX")"
    export DSH_TUI_SESSION_ROOT
    trap 'rm -rf "$DSH_TUI_SESSION_ROOT"' EXIT
    dsh --profile dsh-tui-incognito "$@"
  '';

  # The warning sits on a value, not the attrset: standalone HM's pkgs comes
  # from config, so forcing it to learn the module's keys recurses.
  dshHomeConfig = {
    home.packages = lib.warnIf (!tuiCompatible)
      "module/dsh: dsh-TUI ${tuiVersion} does not list dsh ${dsh.version} as a peer; update dsh-tui-src and llm-agents-dsh together"
    [
      dshWithKeys
      dshTui
      dshTuiIncognito
      (pkgs.runCommand "dst" { } "mkdir -p $out/bin; ln -s ${dshTui}/bin/dsh-tui $out/bin/dst")
    ];

    # dsh's user-global instructions. Not Claude, so the cat-reasoning rules
    # apply, as for OMP.
    home.file.".dsh/AGENTS.md" = {
      force = true; # the Mac's older setup left a regular file here
      text = lib.concatMapStrings builtins.readFile [
        ../common/AGENTS.md
        ../common/reasoning-cat-soul.md
        ../common/feral-catgirl.md
        ../common/reasoning-cat-style.md
      ];
    };

    home.activation.dshConfig = {
      after = [ "writeBoundary" ];
      before = [ ];
      data = "run ${syncConfig}/bin/dsh-sync-config --global";
    };
  };
in
if isStandalone then {
  inherit (dshHomeConfig) home;
} else {
  home-manager.sharedModules = [ dshHomeConfig ];
}
