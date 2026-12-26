{
  description = "erin's base config";

  inputs = {
    # Rolling nixpkgs after the Hydra channel promotion, including Darwin builds.
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

    # Lix main, per https://wiki.lix.systems/books/contributing/page/running-lix-main.
    # The flake itself ships the darwin/NixOS modules and overlay that used to live
    # in lix-project/nixos-module. Bump with `nix flake update lix`.
    lix = {
      url = "https://git.lix.systems/lix-project/lix/archive/main.tar.gz";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Environment/system management
    darwin.url = "github:lnl7/nix-darwin/master";
    darwin.inputs.nixpkgs.follows = "nixpkgs";
    home-manager.url = "github:nix-community/home-manager/master";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
    nix-rosetta-builder = {
      url = "github:cpick/nix-rosetta-builder";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    talhelper.url = "github:budimanjojo/talhelper";

    # claude-code, opencode, codex and orca all come from here; the per-agent modules
    # (module/{claude,opencode,codex}.nix) each pull their package out. NOT
    # `inputs.nixpkgs.follows = "nixpkgs"`: numtide's cache only has binaries
    # for the nixpkgs revision THEY built against, so following ours would cost
    # us the cache and rebuild every agent from source. The price is a second
    # nixpkgs evaluation.
    llm-agents.url = "github:numtide/llm-agents.nix";
    # llm-agents's own nixpkgs revision, exposed so we can apply its package
    # overlay directly instead of forcing its whole `packages` output.
    llm-agents-nixpkgs.follows = "llm-agents/nixpkgs";

    # Built from source; `just update-openviking` bumps this input and
    # refreshes the vendored dependency hashes in package/openviking.nix.
    openviking-src = {
      url = "github:volcengine/OpenViking";
      flake = false;
    };

    # dsh-TUI (module/dsh) installs from npm at the version in this
    # checkout's package.json, so `nix flake update dsh-tui-src` bumps it.
    # Tracks main: if main is ahead of the last npm release the launcher's
    # plugin install fails and keeps the old one.
    dsh-tui-src = {
      url = "github:ccch1mneyyy/dsh-TUI";
      flake = false;
    };

    # dsh alone, held at 0.3.0-rc.2: dsh-TUI 0.21.3 refuses anything newer, and
    # llm-agents moved on to rc.4 (ccch1mneyyy/dsh-TUI#2246). Once dsh-TUI lists
    # the current dsh, drop this input and take dsh from llm-agents again.
    llm-agents-dsh.url = "github:numtide/llm-agents.nix/9a7d0a883d1da85d420eb58839fba7b857b213c7";

    # Our dsh-opencode-go fork with Responses over WebSocket (module/dsh).
    dsh-opencode-go-src = {
      url = "github:nepeat/dsh-opencode-go/feat/websocket";
      flake = false;
    };

    nix-index-database.url = "github:nix-community/nix-index-database";
    nix-index-database.inputs.nixpkgs.follows = "nixpkgs";

    # NixOS hosts (nixos/) only.
    disko = {
      url = "github:nix-community/disko";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    nixos-hardware.url = "github:nixos/nixos-hardware";
    totalblonder.url = "github:schlarpc/totalblonder/fb2985aa2c6322b6c1f31670873e893b2c5c291f";

  };

  outputs = {
    self,
    darwin,
    nixpkgs,
    lix,
    home-manager,
    nix-rosetta-builder,
    ...
  } @inputs:
  let

    inherit (darwin.lib) darwinSystem;
    inherit (inputs.nixpkgs.lib) attrValues makeOverridable optionalAttrs singleton;

    # The package sets llm-agents builds against its own nixpkgs. Accessing
    # `.packages.<system>` forces every package's meta (and some extra fetches),
    # while applying the same overlay to the same nixpkgs keeps exact output
    # paths and evaluates only the package we ask for.
    llmAgents = inputs.nixpkgs.lib.genAttrs
      [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ]
      (system:
        let
          la = inputs.llm-agents;
          pkgs = import inputs.llm-agents-nixpkgs { inherit system; };
        in
        (la.overlays.shared-nixpkgs pkgs pkgs).llm-agents);

    # Lix main is built from source on the Macs: the AFNix Hydra only builds it
    # for x86_64-linux, so skip its test suites rather than sit through them.
    # Darwin-only on purpose: overriding nixpkgs' stock lix elsewhere (the
    # standalone home profiles) would change its hash and miss cache.nixos.org.
    # Must run after lix.darwinModules.default's overlay, which it does because
    # that module comes first in each darwin config's module list. The override
    # goes inside Lix's scope because its overlay points nix, lix and
    # nix-eval-jobs at final.__lixInternal.nix, and nix.package is pkgs.nix.
    lixNoTests = final: prev: inputs.nixpkgs.lib.optionalAttrs (prev ? __lixInternal) {
      __lixInternal = prev.__lixInternal.overrideScope (_: p: {
        nix = p.nix.overrideAttrs {
          doCheck = false;
          doInstallCheck = false;
        };
      });
    };

    # Configuration for `nixpkgs` (darwin)
    nixpkgsConfig = {
      config = {
        allowUnfree = true;
      };
      overlays = attrValues self.overlays ++ [ lixNoTests ];
      # hostPlatform = "aarch64-darwin";
    };
  in
  {
    # NixOS ------------------------------------------------------------------
    #
    # These share nixos/base.nix; per-host config lives in nixos/machine/<name>.
    # Deploy with `nixos-rebuild switch --flake "path:$PWD#<name>"`.
    nixosConfigurations =
      let
        mkNixos =
          hostName: modules:
          nixpkgs.lib.nixosSystem {
            # isStandalone = false selects the "home-manager module is loaded"
            # branch in module/{claude,opencode,openviking}.nix, same as darwin.
            specialArgs = {
              inherit inputs self llmAgents;
              isStandalone = false;
            };
            modules = [
              inputs.disko.nixosModules.disko
              inputs.nix-index-database.nixosModules.nix-index
              home-manager.nixosModules.home-manager
              ./nixos/base.nix
              { networking.hostName = hostName; }
            ] ++ modules;
          };
      in
      {
        sea420-desktop = mkNixos "sea420-desktop" [ ./nixos/machine/sea420-desktop ];
        chickennugget = mkNixos "chickennugget" [ ./nixos/machine/chickennugget ];
        # Celestica CS8210-32X switch (aarch64, Alpine v3); see nixos/module/cs8210.
        cs8210 = mkNixos "cs8210" [ ./nixos/machine/cs8210 ];
        # Delta TN48M switch (aarch64, Armada 7040 + Prestera); see nixos/module/tn48m.
        tn48m = mkNixos "tn48m" [ ./nixos/machine/tn48m ];
        # NVIDIA BlueField-2 DPU (aarch64); see nixos/module/bf2. bf2-ram is the
        # same system running from RAM, built as a BFB to push over RShim.
        bf2 = mkNixos "bf2" [ ./nixos/machine/bf2 ];
        bf2-ram = mkNixos "bf2-ram" [ ./nixos/machine/bf2/ram.nix ];
        # bf2-ram with bf2-gateway and imds enabled.
        bf2-ram-gateway = mkNixos "bf2-ram-gateway" [ ./nixos/machine/bf2/ram-gateway.nix ];
        # bf2-ram with NVIDIA DOCA; build it as ram-doca.nix says.
        bf2-ram-doca = mkNixos "bf2-ram-doca" [ ./nixos/machine/bf2/ram-doca.nix ];
      };

    # home-manager
    homeConfigurations = inputs.nixpkgs.lib.genAttrs [ "erin" "coder" ] (username:
      home-manager.lib.homeManagerConfiguration {
        pkgs = import nixpkgs {
          system = "x86_64-linux";
          config.allowUnfree = true;
          overlays = attrValues self.overlays;
        };
        extraSpecialArgs = { inherit inputs llmAgents; isStandalone = true; };
        modules = [
          inputs.nix-index-database.homeModules.nix-index
          ./base/configuration.nix
          ./base/home.nix
          ./base/non_nix_home.nix
          ./machine/nonwork_home.nix
          ./module/claude.nix
          ./module/opencode.nix
          ./module/codex.nix
          ./module/antigravity.nix
          ./module/pushover.nix
          ./module/openviking.nix
          ./module/omp.nix
          ./module/dsh
          {
            programs.home-manager.enable = true;
            home.homeDirectory = "/home/${username}";
            home.username = username;
          }
        ]
        # The coder workspaces have no Tailscale, to serve on or to reach the wiki.
        ++ inputs.nixpkgs.lib.optionals (username == "erin") [ ./module/orca-home.nix ./module/wiki.nix ];
      }
    );

    # nix-darwin
    darwinConfigurations = rec {
      m4_air = darwinSystem {
        specialArgs = { inherit inputs llmAgents; isStandalone = false; };
        modules = [
          lix.darwinModules.default
          # Main `nix-darwin` config
          ./base/configuration.nix
          ./base/system-packages.nix
          ./base/darwin.nix
          ./machine/m4mac.nix
          ./module/claude.nix
          ./module/opencode.nix
          ./module/codex.nix
          ./module/antigravity.nix
          ./module/pushover.nix
          inputs.nix-index-database.darwinModules.nix-index
          # `home-manager` module
          home-manager.darwinModules.home-manager
          {
            nixpkgs = nixpkgsConfig;
            # `home-manager` config
            home-manager.useGlobalPkgs = true;
            home-manager.useUserPackages = true;
            home-manager.users.nepeat = import ./base/home.nix;
            environment.etc."machine_name".text = "m4_air";
          }
        ];
      };
      personal = darwinSystem {
        specialArgs = { inherit inputs llmAgents; isStandalone = false; };
        modules = [
          lix.darwinModules.default
          # Main `nix-darwin` config
          ./base/configuration.nix
          ./base/system-packages.nix
          ./base/darwin.nix
          ./machine/m1laptop.nix
          ./module/claude.nix
          ./module/opencode.nix
          ./module/codex.nix
          ./module/antigravity.nix
          ./module/pushover.nix
          ./module/openviking.nix
          ./module/wiki.nix
          ./module/dsh
          inputs.nix-index-database.darwinModules.nix-index
          # `home-manager` module
          home-manager.darwinModules.home-manager
          {
            nixpkgs = nixpkgsConfig;
            # `home-manager` config
            home-manager.useGlobalPkgs = true;
            home-manager.useUserPackages = true;
            home-manager.users.nep.imports = [
              ./base/home.nix
              ./module/darwin-agent-vault.nix
            ];
            environment.etc."machine_name".text = "personal";
          }
        ];
      };
    };

    # Overlays --------------------------------------------------------------- {{{

    packages = inputs.nixpkgs.lib.genAttrs
      [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ]
      (system: {
        openviking = (import nixpkgs { inherit system; config.allowUnfree = true; })
          .callPackage ./package/openviking.nix { src = inputs.openviking-src; };
      }
      # NVIDIA DOCA for the BlueField-2's Arm cores (unfree, aarch64-linux only).
      // optionalAttrs (system == "aarch64-linux") (
        let
          doca = (import nixpkgs { inherit system; config.allowUnfree = true; })
            .callPackage ./package/doca { };
        in
        {
          doca-sdk = doca.sdk;
          doca-dpdk-bridge = doca.dpdk-bridge;
          doca-tools = doca.tools;
          doca-flow-tune = doca.flow-tune;
          doca-mft = doca.mft;
        }
      ));

    checks.aarch64-linux.doca = import ./tests/doca.nix { inherit nixpkgs; };
    checks.aarch64-linux.doca-ofed = import ./tests/doca-ofed.nix { inherit (self.nixosConfigurations) bf2; };
    checks.aarch64-linux.doca-ofed-vm = import ./tests/doca-ofed-vm.nix {
      inherit nixpkgs;
      inherit (self.nixosConfigurations.bf2.config.boot) kernelPackages;
    };

    checks.x86_64-linux.zfs-linux-7-3 = import ./tests/zfs-linux-7.3.nix {
      pkgs = import nixpkgs { system = "x86_64-linux"; };
    };

    checks.aarch64-linux.imds = import ./tests/imds.nix {
      pkgs = import nixpkgs { system = "aarch64-linux"; };
    };
    checks.aarch64-linux.bf2-gateway-passthrough = import ./tests/bf2-gateway.nix {
      pkgs = import nixpkgs { system = "aarch64-linux"; };
      mode = "passthrough";
    };
    checks.aarch64-linux.bf2-gateway-routed = import ./tests/bf2-gateway.nix {
      pkgs = import nixpkgs { system = "aarch64-linux"; };
      mode = "routed";
    };

    overlays = {
        openviking = final: prev: {
          openviking = final.callPackage ./package/openviking.nix {
            src = inputs.openviking-src;
          };
        };

        # Overlay useful on Macs with Apple Silicon
        apple-silicon = final: prev: optionalAttrs (prev.stdenv.hostPlatform.system == "aarch64-darwin") {
          # Add access to x86 packages system is running Apple Silicon
          pkgs-x86 = import inputs.nixpkgs {
            system = "x86_64-darwin";
            inherit (nixpkgsConfig) config;
          };
        };
      };
 };
}
