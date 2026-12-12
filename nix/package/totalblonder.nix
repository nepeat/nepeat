{ totalblonder }:

let
  inherit (totalblonder.inputs) nixpkgs breakbulk rust-overlay;
  system = "x86_64-linux";
  pkgs = import nixpkgs {
    inherit system;
    overlays = [ rust-overlay.overlays.default ];
    config.allowUnfreePredicate =
      pkg:
      pkgs.lib.all (license: (license.free or false) || (license.shortName or "") == "CUDA EULA") (
        pkgs.lib.toList (pkg.meta.license or [ ])
      );
  };

  sourcePath = /. + builtins.unsafeDiscardStringContext totalblonder.outPath;
  upstreamKernels = import (sourcePath + "/nix/kernels.nix") {
    inherit pkgs;
    root = sourcePath;
  };
  kernels = upstreamKernels // {
    # The RTX 3090 in sea420-desktop needs an Ampere cubin.
    deviceImage = upstreamKernels.deviceImage.overrideAttrs (old: {
      name = "tb-kernels-sm86";
      buildPhase = builtins.replaceStrings [ "-arch=sm_89" ] [ "-arch=sm_86" ] old.buildPhase;
    });
  };

  repo = breakbulk.lib.mkRepository {
    inherit pkgs;
    root = totalblonder;
    modules = [ (sourcePath + "/nix/rust.nix") ];
    specialArgs = { inherit kernels; };
  };
in
repo.workspaces.default.packages.totalblonder
