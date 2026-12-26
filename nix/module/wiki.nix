# The shared wiki (argocd/sea1/wiki) as the MCP server "wiki" in every agent.
# Each agent uses its own account, so the wiki's history shows who wrote what.
# DSH has its entry in ./dsh, because Nix owns that whole profile.
{ pkgs, isStandalone, ... }:
let
  wikiMcp = pkgs.callPackage ../package/wiki-mcp.nix { };
  command = "${wikiMcp}/bin/wiki-mcp";
  configPython = pkgs.python3.withPackages (ps: [ ps.tomlkit ]);

  antigravityPlugin = pkgs.linkFarm "antigravity-wiki" {
    "plugin.json" = pkgs.writeText "plugin.json" (builtins.toJSON {
      name = "wiki";
      version = "1.0.0";
      description = "The shared wiki and message board";
    });
    "mcp_config.json" = pkgs.writeText "mcp_config.json" (builtins.toJSON {
      mcpServers.wiki = { inherit command; args = [ "antigravity" ]; };
    });
  };

  wikiHomeConfig = {
    home.packages = [ wikiMcp ];

    home.file.".gemini/config/plugins/wiki".source = antigravityPlugin;

    # Claude Code, Codex, OpenCode and OMP write to these files themselves.
    home.activation.wikiMcp = {
      after = [ "writeBoundary" ];
      before = [ ];
      data = ''
        run ${configPython}/bin/python3 ${./wiki/configure.py} ${command}
      '';
    };
  };
in
if isStandalone then {
  # This branch is for standalone home-manager
  home = wikiHomeConfig.home;
} else {
  # This branch is for nix-darwin or NixOS where the home-manager module is loaded
  home-manager.sharedModules = [ wikiHomeConfig ];
}
