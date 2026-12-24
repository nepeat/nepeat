{ pkgs, lib, ... }:
{
  # Nix configuration ------------------------------------------------------------------------------

  nix.enable = lib.mkDefault true;

  nix.distributedBuilds = true;

  nix. extraOptions = ''
    experimental-features = nix-command flakes
  '' + lib.optionalString (pkgs.stdenv.hostPlatform.system == "aarch64-darwin") ''
    extra-platforms = x86_64-darwin aarch64-darwin
  '';

  nix.settings = {
    substituters = [
      "https://cache.nixos.org/"
      "https://nix-community.cachix.org"
      # Prebuilt claude-code / opencode / codex -- see flake.nix llm-agents.
      "https://cache.numtide.com"
      # Lix main, warmed by the AFNix Hydra (best effort, x86_64-linux only).
      "https://afnix-hydra.s3-bulk-web.afnix.fr/"
    ];

  trusted-public-keys = [
      "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
      "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
      "niks3.numtide.com-1:DTx8wZduET09hRmMtKdQDxNNthLQETkc/yaX7M4qK0g="
      "afnix:oqt801y+IwJ09XRtNDQYCKb7zuCw9DQXQk8fDWPkwxM="
    ];

    trusted-users = [
      "@admin"
    ];

    auto-optimise-store = true;

    # Enable experimental nix command and flakes
    # nix.package = pkgs.nixUnstable;
  };

  # Create /etc/bashrc that loads the nix-darwin environment.
  programs.bash.enable = true;
  programs.zsh.enable = true;

  # https://github.com/nix-community/home-manager/issues/423
  # nix-index with pre-built database (no local indexing needed)
  programs.nix-index.enable = true;
  programs.nix-index-database.comma.enable = true;
}

