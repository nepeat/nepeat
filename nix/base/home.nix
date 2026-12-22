{ config, pkgs, lib, ... }:

let
  hasVault = config.home.username != "byteide";
  vault = pkgs.callPackage ../package/vault { };
  vaultEnv = {
    VAULT_ADDR = vault.address;
    VAULT_CACERT = "${vault.caBundle}";
    # bao reads BAO_* before VAULT_*, so a stale BAO_ADDR would win without these
    BAO_ADDR = vault.address;
    BAO_CACERT = "${vault.caBundle}";
  };
  # exported by every shell, not only through hm-session-vars (which runs once per
  # session), so env inherited from an old tmux server or login can't keep a dead address
  vaultExports = lib.optionalString hasVault (
    "\n# Vault/OpenBao (nix/package/vault)\n"
    + lib.concatStrings (lib.mapAttrsToList (k: v: "export ${k}=${lib.escapeShellArg v}\n") vaultEnv));
in
{
    imports = [
        ./darwin_home.nix
    ];

    home.stateVersion = "26.05";

    # shell stuff
    programs.bash = {
        enable = true;
        profileExtra = (builtins.readFile ./profile.sh) + vaultExports;
        initExtra = vaultExports;
    };

    programs.zsh = {
        enable = true;
        oh-my-zsh = {
            enable = true;
            plugins = [ "git" "direnv" ];
            theme = "gentoo";
        };

        initContent = lib.mkOrder 1500 ''
        . "$HOME/.profile"
        [ -f "$HOME/.zshrc-internal" ] && . "$HOME/.zshrc-internal"
        '';
    };

    # shell history
    programs.atuin = {
        enable = true;
    };

  # https://github.com/malob/nixpkgs/blob/master/home/default.nix

  # Direnv, load and unload environment variables depending on the current directory.
  # https://direnv.net
  # https://rycee.gitlab.io/home-manager/options.html#opt-programs.direnv.enable
  programs.direnv.enable = true;
  programs.direnv.nix-direnv.enable = true;

  # Htop
  # https://rycee.gitlab.io/home-manager/options.html#opt-programs.htop.enable
  programs.htop.enable = true;
  programs.htop.settings.show_program_path = true;

  # Tmux; non_nix_home.nix layers the ssh-agent socket handling on top.
  programs.tmux = {
    enable = true;
    # Click/tap to focus panes, drag borders to resize, wheel/swipe to scroll.
    mouse = true;
    # HM's 500ms default makes Esc lag in editors, worse over ssh.
    escapeTime = 10;
    historyLimit = 50000;
    # Lets editors notice focus changes (vim autoread etc.).
    focusEvents = true;
    # Off: iTerm2's tmux integration (tmux -CC) refuses to attach with it on.
    aggressiveResize = false;
    terminal = "tmux-256color";
    extraConfig = ''
      # Assume the outer terminal does truecolor and OSC 52, so copies
      # (mouse selections included) reach the local clipboard over ssh.
      set -as terminal-features ",*:RGB,*:clipboard"
      set -g set-clipboard on

      # Splits open in the current pane's directory.
      bind '"' split-window -v -c "#{pane_current_path}"
      bind % split-window -h -c "#{pane_current_path}"
    '';
  };

  home.sessionVariables = lib.mkMerge [
    # macOS's own terminfo lacks tmux-256color; let system tools find nix's.
    (lib.mkIf pkgs.stdenv.hostPlatform.isDarwin { TERMINFO_DIRS = "${pkgs.ncurses}/share/terminfo:"; })
    (lib.optionalAttrs hasVault vaultEnv)
  ];

  # a tmux server started before a Vault move hands its old VAULT_*/BAO_* to every
  # new pane; point its global env at the current cluster on each switch
  home.activation.tmuxVaultEnv = lib.mkIf hasVault (lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    if ${pkgs.tmux}/bin/tmux list-sessions >/dev/null 2>&1; then
      ${lib.concatStrings (lib.mapAttrsToList (k: v:
        "run ${pkgs.tmux}/bin/tmux set-environment -g ${k} ${lib.escapeShellArg v} || true\n      ") vaultEnv)}
    fi
  '');

  home.packages = with pkgs; [
    # Some basics
    coreutils
    curl
    wget
    less

    # flexing
    pfetch

    # good utils
    cmake
    ripgrep
    exiftool
    dyff
    jq
    yq
    aria2
    nmap
    parallel
    smartmontools
    wget
    rsync
    wrk
    gnupg
    iperf3
    imagemagick
    graphviz
    croc
    pv
    rclone
    watch
    inetutils
    grepcidr
    mtr
    pay-respects
    sops
    (openssh.override { withKerberos = true; })

    # Dev stuff

    # python
    python314
    uv

    ## local db
    postgresql_18_jit

    ## nodejs
    typescript
    pnpm
    nodejs_22

    ## go
    go

    ## rust
    rustup

    ## ruby
    ruby_3_5

    ## java
    temurin-bin-21

    ## cloud providers
    (callPackage ../package/ociauthd { }) # oci, with short-lived logins per tenancy
    google-cloud-sdk

    ## k8s
    kubectl
    kustomize
    kubeseal
    kubernetes-helm
    talhelper

    ## iac stuff
    opentofu
    packer
    (callPackage ../package/vault/bao.nix { }) # openbao, with LDAP login
    pulumi

    ## c + misc
    pkg-config

    ## override macos specific stuff
    gnutar
    bash

    ## misc
    ffmpeg_7
    valkey
    zstd
    git-secret
    git-lfs
    p7zip
    protobuf
    just
    pre-commit
    devenv

    ## password managers
    bitwarden-cli
    _1password-cli

    ## code
    github-cli

    # Useful nix related tools
    cachix # adding/managing alternative binary caches hosted by Cachix
    niv # easy dependency management for nix projects
    nix-output-monitor
  ] ++ lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
    cocoapods
    m-cli # useful macOS CLI commands
  ];

  programs.ssh = {
    enable = true;
    enableDefaultConfig = false;
    includes = [
        "conf.d/*"
    ];
    settings = {
        "*" = {
            KexAlgorithms = ["+diffie-hellman-group1-sha1"];
            Ciphers = "+aes128-cbc";
            HostKeyAlgorithms = "+ssh-rsa";
            PubkeyAcceptedAlgorithms = "+ssh-rsa";
            StrictHostKeyChecking = "no";
        };
    };
  };

  programs.git = {
    enable = true;

    settings = {
        user = {
            name = lib.mkDefault "nepeat";
            email = lib.mkDefault "nepeat@gmail.com";
            signingkey = lib.mkDefault "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPnTPYFFfFpbQ5vaBYdlScyGO76LByosMax56GsWUCsy";
        };

        alias = {
            co = "checkout";
            ci = "commit";
            st = "status";
            pl = "pull";
            plr = "pull --rebase";
            br = "branch";
            ps = "push";
            psr = "push origin HEAD:refs/for/master%r=erin.liman";
            dt = "difftool";
            l = "log --stat";
            cp = "cherry-pick";
            ca = "commit -a";
        };

        commit = {
            gpgsign = lib.mkDefault "false";
        };

        gpg = {
            format = "ssh";
        };

        extraConfig = {
            push = {
                default = "simple";
            };

            merge = {
                tool = "opendiff";
            };

            http = {
                sslverify = "false";
            };

            "filter \"lfs\"" = {
                required = "true";
                clean = "git-lfs clean -- %f";
                smudge = "git-lfs smudge -- %f";
                process = "git-lfs filter-process";
            };
        };
    };

    includes = [
        { path = "~/.gitconfig-internal"; }
    ];

    ignores = [
        ".DS_Store"
    ];
  };
}
