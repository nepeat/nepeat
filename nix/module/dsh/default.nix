# Nix owns the DSH provider patches, dsh-tui settings, and local host plugins.
# A switch clobbers the live copies; edit these files, not ~/.dsh or ~/.dsh-tui.
{ pkgs, lib, ... }:
let
  profile = "dsh-tui";
  incognitoProfile = "dsh-tui-incognito";
  plugins = {
    dsh-tui-ov-status = ./bundles/dsh-tui-ov-status;
    dsh-tui-nexus-status = ./bundles/dsh-tui-nexus-status;
    dsh-quota-retry = ./bundles/dsh-quota-retry;
  };
  pluginNames = builtins.attrNames plugins;

  profilePatch = pkgs.writeText "dsh-profile.patch.yml" (
    builtins.readFile ./profile/cordis.patch.yml
    + ''
      - insert:
          - id: ov-status
            name: ${plugins.dsh-tui-ov-status}/index.js
          - id: nexus-status
            name: ${plugins.dsh-tui-nexus-status}/index.js
          - id: quota-retry
            name: ${plugins.dsh-quota-retry}/index.js
            config:
              providers: {}
    ''
  );

  incognitoProfilePatch = pkgs.writeText "dsh-profile-incognito.patch.yml" (
    builtins.readFile ./profile/cordis.patch.yml
    + ''
      - id: session-projection-cache
        disabled: true
      - insert:
          - id: nexus-status
            name: ${plugins.dsh-tui-nexus-status}/index.js
          - id: quota-retry
            name: ${plugins.dsh-quota-retry}/index.js
            config:
              providers: {}
    ''
  );

  tuiSettings = pkgs.writeText "dsh-tui-settings.json" (builtins.toJSON {
    version = 1;
    values = {
      companion.skin = "whaleGirl";
      lang = "en";
      minimal = false;
      scrollGutter = "timeline";
      statusBar = {
        cache = false;
        cacheScope = "both";
        gitBranch = true;
        mode = true;
        sessionTitle = false;
        thinking = false;
        tokens = true;
        tps = true;
        model = false;
      };
      thinkingFold = "full";
      toolBackground = "none";
    };
    imported = {
      from = "none";
      at = 0;
    };
  });

  syncConfig = pkgs.writeShellApplication {
    name = "dsh-sync-config";
    runtimeInputs = [ pkgs.coreutils pkgs.jq ];
    text = ''
      dsh_home="''${DSH_HOME:-$HOME/.dsh}"
      profile_dir="$dsh_home/profiles/${profile}"
      incognito_dir="$dsh_home/profiles/${incognitoProfile}"
      tui_home="$HOME/.dsh-tui"

      clobber() {
        src="$1"
        dst="$2"
        mkdir -p "$(dirname "$dst")"
        tmp="$(mktemp "$(dirname "$dst")/.$(basename "$dst").XXXXXX")"
        cp "$src" "$tmp"
        chmod 600 "$tmp"
        mv -f "$tmp" "$dst"
      }

      clobber ${./cordis.patch.yml} "$dsh_home/cordis.patch.yml"
      clobber ${../common/AGENTS.md} "$dsh_home/AGENTS.md"
      clobber ${profilePatch} "$profile_dir/cordis.patch.yml"
      mkdir -p "$incognito_dir"
      clobber ${incognitoProfilePatch} "$incognito_dir/cordis.patch.yml"
      clobber ${tuiSettings} "$tui_home/settings.json"

      cleaned=0
      if [ -f "$profile_dir/package.json" ]; then
        tmp="$(mktemp "$profile_dir/package.json.XXXXXX")"
        if jq --argjson managed '${builtins.toJSON pluginNames}' '
          .dependencies = ((.dependencies // {}) | with_entries(select(.key as $k | ($managed | index($k)) | not)))
          | .dsh.profile.bundles = ((.dsh.profile.bundles // []) | map(select(. as $b | ($managed | index($b)) | not)))
        ' "$profile_dir/package.json" > "$tmp"; then
          cleaned=1
          if ! cmp -s "$tmp" "$profile_dir/package.json"; then
            mv -f "$tmp" "$profile_dir/package.json"
          else
            rm -f "$tmp"
          fi
        else
          rm -f "$tmp"
          echo "dsh: warning: could not clean local plugin entries from $profile_dir/package.json" >&2
        fi
      fi

      if [ "$cleaned" = 1 ] || [ ! -e "$profile_dir/package.json" ]; then
        for name in ${lib.concatStringsSep " " pluginNames}; do
          chmod -R u+w "$dsh_home/bundles/$name" 2>/dev/null || true
          rm -rf "$dsh_home/bundles/$name"
        done
      fi

      if [ -f "$profile_dir/package.json" ]; then
        tmp="$(mktemp "$incognito_dir/package.json.XXXXXX")"
        if jq --arg name "dsh-profile-${incognitoProfile}" '
          del(.dependencies["@openviking/dsh-memory-plugin"])
          | .dsh.profile.bundles = ((.dsh.profile.bundles // []) | map(select(. != "@openviking/dsh-memory-plugin")))
          | .name = $name
        ' "$profile_dir/package.json" > "$tmp"; then
          if [ ! -f "$incognito_dir/package.json" ] || ! cmp -s "$tmp" "$incognito_dir/package.json"; then
            mv -f "$tmp" "$incognito_dir/package.json"
          else
            rm -f "$tmp"
          fi
        else
          rm -f "$tmp"
          echo "dsh: warning: could not derive $incognito_dir/package.json" >&2
        fi
      fi
      if [ -e "$incognito_dir/node_modules" ] && [ ! -L "$incognito_dir/node_modules" ]; then
        rm -rf "$incognito_dir/node_modules"
      fi
      ln -sfn ../dsh-tui/node_modules "$incognito_dir/node_modules"
    '';
  };
in
{
  home.file.".local/bin/dsh" = {
    source = ./dsh;
    force = true;
  };
  home.file.".local/bin/dsh-tui" = {
    source = ./dsh-tui;
    force = true;
  };
  home.file.".local/bin/dsh-tui-incognito" = {
    source = ./dsh-tui-incognito;
    force = true;
  };

  home.activation.dshConfig = {
    after = [ "writeBoundary" ];
    before = [ ];
    data = ''
      run ${syncConfig}/bin/dsh-sync-config
    '';
  };
}
