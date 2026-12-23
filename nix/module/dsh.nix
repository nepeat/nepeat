# DeepSeek Harness ("the fat whale") with the dsh-TUI terminal UI
# (https://github.com/ccch1mneyyy/dsh-TUI).
#
#   dsh-tui / dst     dsh --profile dsh-tui; doctor/safe/version/help go to
#                     dsh-TUI's own launcher, `update` is refused (bump the pins)
#   dsh               the upstream launcher (dsh web, other profiles)
#
# dsh itself comes from llm-agents-dsh (a pinned llm-agents); dsh-TUI and the
# plugins install into the mutable profile ~/.dsh/profiles/dsh-tui through `dsh plugin` (pnpm), which
# is how dsh loads bundles. Each launch adds what is missing or re-pins what
# drifted, then seeds the profile's user patch:
#   - OpenCode Go (catalog route opencode-go), default model DeepSeek V4 Pro;
#     the key comes from agent-provider-key, or /provider inside the TUI
#   - Volcengine Ark as a Nix-owned volcengine-ark route, OpenRouter as a
#     catalog route with its key (managedRoutes)
#   - dsh-opencode-go (our fork, Responses over WebSocket) as provider
#     "DSH OpenCode Go"; DeepSeek models try WebSocket first (mcpPatch)
#   - MCP servers exa (web search) and context7 (docs), via --patch (mcpPatch)
#   - @openviking/dsh-memory-plugin: recall, capture and the OpenViking MCP
#     tools against ~/.openviking/ovcli.conf (setup-openviking-config)
#   - @deepseek-ai/dsh-hooks-claude-code at dsh's own version: Orca writes an
#     orca-agent-hooks entry for it into the global ~/.dsh/cordis.patch.yml,
#     and every profile then has to be able to import it
#   - dsh-tui-ov-status (../package/dsh-tui-ov-status): the shared statusline's
#     OpenViking segment as dsh-TUI footer fields
#   - dsh-quota-retry (../package/dsh-quota-retry): waits out a provider's
#     usage quota and retries the step; on for volcengine-ark (mcpPatch)
# applies tuiSettings (skin, status bar, display) to ~/.dsh-tui/settings.json,
# and marks its first-run onboarding done (~/.dsh-tui/onboarding.json).
#
# dsh-TUI's version comes from the dsh-tui-src flake input. It pins its dsh
# peers to exact releases, so evaluation warns when llm-agents-dsh's dsh
# isn't in the list; update both inputs together.
{ pkgs, inputs, lib, isStandalone, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;
  # not llm-agents: held at the newest release dsh-TUI accepts (see flake.nix)
  dsh = inputs.llm-agents-dsh.packages.${system}.dsh;
  providerKey = pkgs.callPackage ../package/agent-provider-key.nix { };

  profile = "dsh-tui";
  tuiPackage = "@deepseek-harness-tui/dsh-tui";
  tuiManifest = builtins.fromJSON (builtins.readFile "${inputs.dsh-tui-src}/package.json");
  tuiVersion = tuiManifest.version;
  tuiPeers = tuiManifest.peerDependencies."@deepseek-ai/dsh-agent" or "";
  tuiCompatible = lib.elem dsh.version (map lib.trim (lib.splitString "||" tuiPeers));
  hooksPackage = "@deepseek-ai/dsh-hooks-claude-code";
  hooksVersion = dsh.version; # peers pin dsh exactly
  # its peer, which neither dsh's own tree nor dsh-TUI provides
  hookProtocol = "@deepseek-ai/dsh-hook-protocol";
  # Official Claude Code subagent backend (Claude Agent SDK): a profile bundle
  # adding the global subagent_claude_code tool; versioned with dsh.
  claudeCodeSubagent = "@deepseek-ai/dsh-subagent-claude-code";
  # The Agent SDK runs the CLI from its platform package. Override that package
  # with one whose `claude` is our Claude Code (llm-agents), and the SDK with
  # the matching release (CLI 2.1.N ships in SDK 0.3.N): the pinned SDK's own
  # CLI is older (rejects claude-mythos-5-2 from ~/.claude/settings.json) and a
  # prebuilt binary NixOS can't run.
  claudeCode = inputs.llm-agents.packages.${system}.claude-code;
  claudeCodeVersion = claudeCode.version;
  agentSdkVersion = "0.3." + lib.last (lib.splitString "." claudeCodeVersion);
  agentSdkPlatform = pkgs.runCommand "claude-agent-sdk-linux-x64-nix-${agentSdkVersion}" { } ''
    mkdir -p $out
    ln -s ${claudeCode}/bin/claude $out/claude
    cat > $out/package.json <<EOF
    {"name": "@anthropic-ai/claude-agent-sdk-linux-x64", "version": "${agentSdkVersion}", "os": ["linux"], "cpu": ["x64"],
     "description": "Claude Code from nixpkgs/llm-agents (${claudeCodeVersion}) standing in for the bundled CLI"}
    EOF
  '';
  agentSdkPins = [
    "@anthropic-ai/claude-agent-sdk=${agentSdkVersion}"
    "@anthropic-ai/claude-agent-sdk-linux-x64=link:${agentSdkPlatform}"
  ];
  pinOverrides = pkgs.writeShellApplication {
    name = "dsh-pin-overrides";
    text = ''
      exec ${pkgs.python3.withPackages (ps: [ ps.ruamel-yaml ])}/bin/python3 ${./dsh/pin-overrides.py} "$@"
    '';
  };
  memoryPlugin = "@openviking/dsh-memory-plugin";
  memoryVersion = "1.0.1"; # dsh peers >=0.1.7-rc.2 <1.0.0
  ovStatus = ../package/dsh-tui-ov-status;
  quotaRetry = ../package/dsh-quota-retry;
  # Our dsh-opencode-go fork (flake input dsh-opencode-go-src): the OpenCode Go
  # provider "DSH OpenCode Go" with Responses over WebSocket.
  opencodeGo = pkgs.callPackage ../package/dsh-opencode-go.nix { src = inputs.dsh-opencode-go-src; };
  opencodeGoTarball = "${opencodeGo}/dsh-opencode-go.tgz";

  # dsh-TUI's /settings values (~/.dsh-tui/settings.json .values), applied
  # on every launch. Companion skin: the whale girl (on the DeepSeek brand
  # she also takes the splash art).
  tuiSettings = {
    lang = "en";
    minimal = false;
    companion.skin = "whaleGirl";
    thinkingFold = "full";
    toolBackground = "none";
    scrollGutter = "timeline";
    statusBar = {
      tokens = true;
      cacheScope = "both";
      tps = true;
      gitBranch = true;
      sessionTitle = true;
      mode = true;
      cache = false;
    };
  };

  # Volcengine Ark (coding plan), the same endpoint and key helper as OMP.
  # Not in dsh's pi-ai catalog, so it's a hand-declared route with explicit
  # models; context windows come from OMP's snapshot (just update-ark-context),
  # thinking levels from dsh/ark-reasoning.json (Ark's DeepSeek-style
  # thinking.type + reasoning_effort). Models the coding plan rejects are left
  # out; a model new to the snapshot shows up without levels until added there.
  arkReasoning = builtins.fromJSON (builtins.readFile ./dsh/ark-reasoning.json);
  arkModels = removeAttrs (builtins.fromJSON (builtins.readFile ./omp/ark-context.json)) arkReasoning.unavailable;
  # OpenCode Go model lists (just update-opencode-go-models): pi-ai's bundled
  # opencode-go route can't take uncatalogued models (its catalog mixes
  # protocols), so gateway models newer than the catalog (glm-5.4, …) get the
  # companion chat-completions route opencode-go-new.
  opencodeGoModels = builtins.fromJSON (builtins.readFile ./dsh/opencode-go-models.json);
  # OpenRouter model lists (just update-openrouter-models): like opencode-go,
  # its catalog route can't take models newer than dsh's bundled catalog, so
  # those (amazon/ergo-1.0, …) get the companion route openrouter-new.
  openrouterLists = builtins.fromJSON (builtins.readFile ./dsh/openrouter-models.json);
  openrouterModels = openrouterLists.models;
  managedRoutes = {
    # OpenRouter: a catalog route (dsh's bundled pi-ai supplies endpoints,
    # protocols and models); only the key reference is ours.
    openrouter = { apiKeyEnv = "OPENROUTER_API_KEY"; };
    # null (dropped from the profile) while the bundled catalog covers everything
    openrouter-new = if openrouterLists.extra == [ ] then null else {
      displayName = "OpenRouter (new models)";
      apiKeyEnv = "OPENROUTER_API_KEY";
      api = "openai-completions";
      baseURL = "https://openrouter.ai/api/v1";
      # as pi-ai's catalog sets them for OpenRouter chat models
      compat = { thinkingFormat = "openrouter"; supportsDeveloperRole = false; supportsStrictMode = true; };
      models = openrouterLists.extra;
    };
    opencode-go-new = if opencodeGoModels.extra == [ ] then null else {
      displayName = "OpenCode Go (new models)";
      apiKeyEnv = "OPENCODE_API_KEY";
      api = "openai-completions";
      baseURL = "https://opencode.ai/inference/go/openai/v1";
      # as pi-ai's catalog sets them for the opencode-go chat models
      compat = { supportsStore = false; supportsDeveloperRole = false; supportsStrictMode = true; maxTokensField = "max_tokens"; };
      models = opencodeGoModels.extra;
    };
    volcengine-ark = {
      displayName = "Volcengine Ark";
      apiKeyEnv = "ARK_API_KEY";
      api = "openai-completions";
      baseURL = "https://ark.cn-beijing.volces.com/api/coding/v3";
      compat = { thinkingFormat = "deepseek"; supportsReasoningEffort = true; };
      models = lib.mapAttrsToList
        (id: m: { inherit id; } // m
          // lib.optionalAttrs (arkReasoning.models ? ${id}) { inherit (arkReasoning.models.${id}) reasoningEfforts; })
        arkModels;
    };
  };
  managedRoutesFile = pkgs.writeText "dsh-managed-routes.json" (builtins.toJSON managedRoutes);

  # MCP servers, handed to dsh as a read-only --patch overlay (store file),
  # so they never touch the mutable profile. Both hosted and keyless:
  #   exa       web search/fetch; dsh's own web_search needs a DeepSeek
  #             key we don't have, so this is the working search
  #   context7  library/API docs lookup, the most-used MCP server
  mcpServers = {
    exa = "https://mcp.exa.ai/mcp";
    context7 = "https://mcp.context7.com/mcp";
  };
  # Routes a subagent may be started on (the spawn tool's provider/model
  # fields; dsh-tui's standard preset already exposes them). dsh only allows
  # the parent's own route unless this policy lists more.
  subagentRoutes =
    map (model: { provider = "opencode-go"; inherit model; }) opencodeGoModels.catalog
    ++ map (m: { provider = "opencode-go-new"; model = m.id; }) opencodeGoModels.extra
    ++ map (model: { provider = "dsh-opencode-go"; inherit model; }) opencodeGoModels.live
    ++ map (model: { provider = "volcengine-ark"; inherit model; }) (builtins.attrNames arkModels)
    ++ map (model: { provider = "openrouter"; inherit model; }) openrouterModels
    ++ map (m: { provider = "openrouter-new"; model = m.id; }) openrouterLists.extra;

  mcpPatch = pkgs.writeText "dsh-tui-mcp.yml" (builtins.toJSON [
  # Cross-provider subagents: record the route list in each new top-level session.
  { id = "dsh-tui-subagent-model-selection-settings"; config = { enabled = true; allowedModels = subagentRoutes; }; }
  # Shipped disabled: lets agents message/interrupt/wait on their subagents.
  { id = "tool-subagent-control"; disabled = false; }
  # dsh-quota-retry: the Ark coding plan's rolling 5-hour quota answers 429
  # "You have exceeded the 5-hour usage quota. It will reset at <time>"
  # (param=AccountQuotaExceeded), which dsh files as RATE_LIMIT and gives up on
  # after five quick retries. Wait for the stated reset (+1 min), then retry
  # the step; a reset more than 6 h out (weekly/monthly quota) still fails.
  { id = "quota-retry"; config.providers.volcengine-ark = {
      match = "AccountQuotaExceeded|usage quota";
      fallbackDelayMs = 30 * 60 * 1000;
      slackMs = 60 * 1000;
      maxDelayMs = 6 * 3600 * 1000;
    }; }
  # dsh-opencode-go: run these chat-completions models as Responses over
  # WebSocket (delta turns); a model or gateway that refuses falls back to chat
  # completions. Each family passed a text and a tool-call round trip over WS
  # on 2026-12-12 (scripts/probe-tools.ts in the fork). Messages/Gemini models
  # also answer text over WS but stay off until thinking/tool replay is tested.
  { id = "opencode-go"; config = {
      transport = "auto";
      websocketModels = [ "deepseek-*" "glm-*" "kimi-*" "mimo-*" "hy4*" "minimax-m3.1-*" "minimax-m4*" "step-*" "longcat-*" ];
    }; }
  {
    insert = lib.mapAttrsToList (name: url: {
      id = "mcp-${name}";
      name = "@deepseek-ai/dsh-mcp-client";
      config = {
        serverName = name;
        transport = "streamable-http";
        inherit url;
        startupTimeoutMs = 15000;
      };
    }) mcpServers;
  }
  ]);

  provider = "opencode-go";
  defaultModel = "deepseek-v4-pro";

  seedProfile = pkgs.writeShellApplication {
    name = "dsh-seed-profile";
    text = ''
      exec ${pkgs.python3.withPackages (ps: [ ps.ruamel-yaml ])}/bin/python3 ${./dsh/seed-profile.py} "$@"
    '';
  };

  dshTui = pkgs.writeShellApplication {
    name = "dsh-tui";
    # dsh plugin forwards to pnpm (dsh-TUI needs pnpm >= 10).
    runtimeInputs = [ dsh providerKey seedProfile pinOverrides pkgs.jq pkgs.pnpm pkgs.nodejs_24 pkgs.coreutils ];
    text = ''
      dir="''${DSH_HOME:-$HOME/.dsh}/profiles/${profile}"
      launcher="$dir/node_modules/${tuiPackage}/bin/dsh-tui.js"

      case "''${1:-}" in
        update)
          echo "dsh-tui: nix-managed; nix flake update dsh-tui-src instead" >&2
          exit 2 ;;
        doctor|safe|version|help|--version|-v|--help|-h)
          [ -f "$launcher" ] && exec node "$launcher" "$@" ;;
      esac

      # dependency spec in the profile's package.json, or empty
      have() { jq -r --arg p "$1" '.dependencies[$p] // empty' "$dir/package.json" 2>/dev/null || true; }
      pin() {
        if [ "$(have "$1")" != "$2" ]; then
          echo "dsh-tui: adding $1 ($2) to the ${profile} profile…" >&2
          dsh plugin --profile ${profile} add "$3" >&2
        fi
      }
      pin ${tuiPackage} ${tuiVersion} ${tuiPackage}@${tuiVersion}
      pin ${memoryPlugin} ${memoryVersion} ${memoryPlugin}@${memoryVersion} \
        || echo "dsh-tui: could not add ${memoryPlugin}; no OpenViking context" >&2
      pin ${hookProtocol} ${hooksVersion} ${hookProtocol}@${hooksVersion} || true
      pin ${claudeCodeSubagent} ${hooksVersion} ${claudeCodeSubagent}@${hooksVersion} \
        || echo "dsh-tui: could not add ${claudeCodeSubagent}; no Claude Code subagents" >&2
      # The SDK resolves its CLI as @anthropic-ai/claude-agent-sdk-linux-x64/claude;
      # pnpm won't materialise a link: override of an optional dependency, so
      # the stand-in is also a direct (hoisted) dependency of the profile.
      case "$(have @anthropic-ai/claude-agent-sdk-linux-x64)" in
        *${agentSdkPlatform}) ;;
        *) dsh plugin --profile ${profile} add ${agentSdkPlatform} >&2 \
             || echo "dsh-tui: could not link our Claude Code into the Agent SDK" >&2 ;;
      esac
      if [ "$(dsh-pin-overrides "$dir/pnpm-workspace.yaml" ${lib.escapeShellArgs agentSdkPins})" = changed ]; then
        echo "dsh-tui: pinning the Claude Agent SDK to ${agentSdkVersion} with our Claude Code ${claudeCodeVersion}…" >&2
        dsh plugin --profile ${profile} install >&2 \
          || echo "dsh-tui: could not apply the Claude Agent SDK pin" >&2
      fi
      pin ${hooksPackage} ${hooksVersion} ${hooksPackage}@${hooksVersion} \
        || echo "dsh-tui: could not add ${hooksPackage}; Orca's hooks entry will fail to load" >&2
      case "$(have dsh-opencode-go)" in
        *${opencodeGoTarball}) ;;
        *) echo "dsh-tui: adding dsh-opencode-go (fork, ${opencodeGo.version}) to the ${profile} profile…" >&2
           dsh plugin --profile ${profile} add ${opencodeGoTarball} >&2 \
             || echo "dsh-tui: could not add dsh-opencode-go" >&2 ;;
      esac
      case "$(have dsh-tui-ov-status)" in
        *${ovStatus}) ;;
        *) dsh plugin --profile ${profile} add ${ovStatus} >&2 \
             || echo "dsh-tui: could not add the OpenViking footer fields" >&2 ;;
      esac
      case "$(have dsh-quota-retry)" in
        *${quotaRetry}) ;;
        *) dsh plugin --profile ${profile} add ${quotaRetry} >&2 \
             || echo "dsh-tui: could not add dsh-quota-retry; quota rejections end the turn" >&2 ;;
      esac

      dsh-seed-profile "$dir/cordis.patch.yml" ${provider} OPENCODE_API_KEY ${defaultModel} ${managedRoutesFile}

      # dsh-TUI display settings from tuiSettings below, deep-merged into
      # ~/.dsh-tui/settings.json on every launch: nix wins for the keys it
      # sets, anything else /settings writes is kept.
      settings="$HOME/.dsh-tui/settings.json"
      mkdir -p "$HOME/.dsh-tui"
      if ! jq -e 'type == "object"' "$settings" > /dev/null 2>&1; then
        jq -n --argjson at "$(date +%s%3N)" \
          '{version: 1, values: {}, imported: {from: "none", at: $at}}' > "$settings"
      fi
      tmp="$(mktemp "$settings.XXXXXX")"
      if jq --argjson nix ${lib.escapeShellArg (builtins.toJSON tuiSettings)} \
        '.values = ((.values // {}) * $nix)' "$settings" > "$tmp"; then
        mv "$tmp" "$settings"
      else
        rm -f "$tmp"
      fi

      # The provider, model and skin are seeded above, so skip dsh-TUI's
      # first-run onboarding screen. Only writes when it isn't already done;
      # a newer onboarding version upstream still shows once.
      onboarding="$HOME/.dsh-tui/onboarding.json"
      if ! jq -e '.completed == true' "$onboarding" > /dev/null 2>&1; then
        mkdir -p "$HOME/.dsh-tui"
        jq -n '{completed: true, version: 1}' > "$onboarding"
      fi

      # A key saved with /provider outranks the environment, so a missing one
      # only warns.
      if [ -z "''${OPENCODE_API_KEY:-}" ]; then
        if OPENCODE_API_KEY="$(agent-provider-key opencode 2>/dev/null)"; then
          export OPENCODE_API_KEY
        else
          unset OPENCODE_API_KEY
          echo "dsh-tui: no OpenCode Go key from agent-provider-key (OpenBao logged in?); use /provider or a saved key" >&2
        fi
      fi

      if [ -z "''${OPENROUTER_API_KEY:-}" ]; then
        if OPENROUTER_API_KEY="$(agent-provider-key openrouter 2>/dev/null)"; then
          export OPENROUTER_API_KEY
        else
          unset OPENROUTER_API_KEY
          echo "dsh-tui: no OpenRouter key from agent-provider-key; the openrouter route will fail" >&2
        fi
      fi

      if [ -z "''${ARK_API_KEY:-}" ]; then
        if ARK_API_KEY="$(agent-provider-key volcengine-ark 2>/dev/null)"; then
          export ARK_API_KEY
        else
          unset ARK_API_KEY
          echo "dsh-tui: no Volcengine Ark key from agent-provider-key; the volcengine-ark route will fail" >&2
        fi
      fi

      # DeepSeek's own key: only for dsh's built-in web_search (DeepSeek
      # native search); without it dsh withholds that tool.
      if [ -z "''${DEEPSEEK_API_KEY:-}" ]; then
        if DEEPSEEK_API_KEY="$(agent-provider-key deepseek 2>/dev/null)"; then
          export DEEPSEEK_API_KEY
        else
          unset DEEPSEEK_API_KEY
          echo "dsh-tui: no DeepSeek key from agent-provider-key; built-in web_search stays off (Exa MCP still works)" >&2
        fi
      fi

      exec dsh --profile ${profile} --patch ${mcpPatch} "$@"
    '';
  };

  # The warning sits on a value, not the attrset: standalone HM's pkgs comes
  # from config, so forcing it to learn the module's keys recurses.
  dshHomeConfig = {
    home.packages = lib.warnIf (!tuiCompatible)
      "dsh.nix: dsh-TUI ${tuiVersion} does not list dsh ${dsh.version} as a peer; update dsh-tui-src and llm-agents-dsh together"
    [
      dsh
      dshTui
      (pkgs.runCommand "dst" { } "mkdir -p $out/bin; ln -s ${dshTui}/bin/dsh-tui $out/bin/dst")
    ];

    # dsh's user-global instructions. Not Claude, so the cat-reasoning rules
    # apply, as for OMP.
    home.file.".dsh/AGENTS.md".text = lib.concatMapStrings builtins.readFile [
      ./common/AGENTS.md
      ./common/reasoning-cat-soul.md
      ./common/feral-catgirl.md
      ./common/reasoning-cat-style.md
    ];
  };
in
if isStandalone then {
  inherit (dshHomeConfig) home;
} else {
  home-manager.sharedModules = [ dshHomeConfig ];
}
