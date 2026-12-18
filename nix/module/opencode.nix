{ pkgs, inputs, lib, isStandalone, llmAgents, ... }:
let
  commonPrompt = builtins.readFile ./common/AGENTS.md + builtins.readFile ./common/reasoning-cat-soul.md;

  opencodePkg = llmAgents.${pkgs.stdenv.hostPlatform.system}.opencode;

  opencodeHomeConfig = {
    home.packages = [ opencodePkg ];

    home.file.".config/opencode/AGENTS.md".text = commonPrompt;
  };
in
if isStandalone then {
  # This branch is for standalone home-manager
  home = opencodeHomeConfig.home;
} else {
  # This branch is for nix-darwin or NixOS where the home-manager module is loaded
  home-manager.sharedModules = [ opencodeHomeConfig ];
}
