{ pkgs, inputs, isStandalone, ... }:
let
  examples = "${inputs.openviking-src}/examples";
  node = "${pkgs.nodejs_22}/bin/node";
  openvikingPlugin = pkgs.runCommand "antigravity-openviking-memory" {
    nativeBuildInputs = [ pkgs.jq ];
  } ''
    upstream="${examples}/agent-hook-plugin"
    host="$upstream/hosts/antigravity"
    runtime="$out/lib/antigravity"
    shared="$out/lib/memory-plugin-shared/lib"
    mkdir -p "$runtime" "$shared"
    cp -r "$upstream"/{hosts,scripts,servers,plugin.json} "$runtime/"
    cp -r "${examples}/memory-plugin-shared/lib/." "$shared/"
    cp -r "$upstream/skills" "$out/"
    chmod -R u+w "$out/skills"

    version=$(jq -er .version "$upstream/plugin.json")
    jq --arg version "$version" '.version = $version' "$host/plugin.json" > "$out/plugin.json"
    sed \
      -e "s|node __OPENVIKING_PLUGIN_ROOT__|OPENVIKING_INTEGRATION_ID=openviking-memory OPENVIKING_INTEGRATION_VERSION=$version OPENVIKING_HOOK_SOURCE=antigravity ${node} $runtime|g" \
      -e 's|__OPENVIKING_CLIENT_ID__|antigravity|g' \
      "$host/hooks.json" > "$out/hooks.json"
    jq -n --arg node "${node}" --arg proxy "$runtime/servers/mcp-proxy.mjs" --arg version "$version" '{
      mcpServers: {
        openviking: {
          command: $node,
          args: [$proxy],
          env: {
            OPENVIKING_INTEGRATION_ID: "openviking-memory",
            OPENVIKING_INTEGRATION_VERSION: $version,
            OPENVIKING_HOOK_SOURCE: "antigravity"
          }
        }
      }
    }' > "$out/mcp_config.json"

    # Upstream moved the doctor skill to the shared skills/ dir (already copied
    # above); point its Antigravity row at the store path of the runtime copy.
    substituteInPlace "$out/skills/ov-memory-doctor/SKILL.md" \
      --replace-fail 'node ~/.openviking/agent-integrations/antigravity/scripts/ov-memory-doctor.mjs' \
      "${node} $runtime/scripts/ov-memory-doctor.mjs"
  '';

  antigravityHomeConfig = {
    home.packages = [ pkgs.antigravity-cli ];

    # Antigravity injects these global rules during prompt expansion.
    home.file.".gemini/config/rules/feral-catgirl.md".text = ''
      ---
      trigger: always_on
      ---

    '' + builtins.readFile ./common/AGENTS.md + "\n\n"
      + builtins.readFile ./common/feral-catgirl.md;

    # The hooks and MCP proxy load the existing ovcli.conf at runtime.
    home.file.".gemini/config/plugins/openviking-memory".source = openvikingPlugin;

    home.file.".gemini/antigravity-cli/statusline.mjs" = {
      source = ./common/statusline.mjs;
      force = true;
    };

    home.activation.antigravityStatusLine = {
      after = [ "writeBoundary" ];
      before = [ ];
      data = ''
        settings="$HOME/.gemini/antigravity-cli/settings.json"
        run mkdir -p "$HOME/.gemini/antigravity-cli"
        [ -s "$settings" ] || run sh -c 'echo "{}" > "$1"' sh "$settings"
        if [ -z "''${DRY_RUN:-}" ]; then
          tmp="$(mktemp "$settings.XXXXXX")"
          if ${pkgs.jq}/bin/jq \
            --arg cmd '${node} "$HOME/.gemini/antigravity-cli/statusline.mjs"' \
            '.statusLine = { type: "command", command: $cmd }' \
            "$settings" > "$tmp"; then
            mv "$tmp" "$settings"
          else
            rm -f "$tmp"
            echo "antigravity: could not patch statusLine in $settings" >&2
          fi
        fi
      '';
    };
  };
in
if isStandalone then antigravityHomeConfig else {
  home-manager.sharedModules = [ antigravityHomeConfig ];
}
