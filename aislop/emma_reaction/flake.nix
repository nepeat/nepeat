{
  description = "Live Emma reaction";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/master";
  outputs = { self, nixpkgs }:
    let
      each = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
      # ONNX Runtime with the CUDA execution provider for the in-process debug models. Same
      # config as the system flake (nix/nixos/module/nvidia.nix), so it comes from
      # cache.nixos-cuda.org. It is dlopen'ed at run time (ORT_DYLIB_PATH): the plain
      # reaction never needs it, and a missing GPU only disables the debug clip.
      cudaPkgs = system: import nixpkgs {
        inherit system;
        config = { allowUnfree = true; cudaSupport = true; };
      };
      ortLib = system: "${(cudaPkgs system).onnxruntime}/lib/libonnxruntime.so";
    in {
      packages = each (system:
        let pkgs = nixpkgs.legacyPackages.${system}; in {
          default = pkgs.rustPlatform.buildRustPackage {
            pname = "live-emma-reaction";
            version = "0.1.0";
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [ ./Cargo.toml ./Cargo.lock ./src ./crates ./tests ];
            };
            cargoLock.lockFile = ./Cargo.lock;
            cargoBuildFlags = [ "--workspace" ];
            cargoTestFlags = [ "--workspace" ];
            nativeBuildInputs = [ pkgs.makeWrapper ];
            # tests/smoke.rs and tests/tools.rs run the listener and emma-tool on synthetic
            # video over loopback (no network, no GPU); without FFmpeg they would skip.
            nativeCheckInputs = [ pkgs.ffmpeg ];
            EMMA_TEST_FFMPEG = "require";
            postInstall = ''
              wrapProgram $out/bin/live-emma-reaction --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.ffmpeg ]} \
                --set-default EMMA_DEBUG_FONT ${pkgs.dejavu_fonts}/share/fonts/truetype/DejaVuSansMono.ttf \
                --set-default ORT_DYLIB_PATH ${ortLib system}
              wrapProgram $out/bin/emma-tool --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.ffmpeg ]}
              wrapProgram $out/bin/emmanet-rt --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.ffmpeg ]} \
                --set-default ORT_DYLIB_PATH ${ortLib system}
              install -Dm644 ${./systemd/live-emma-reaction.service} $out/share/systemd/user/live-emma-reaction.service
              install -Dm644 ${./systemd}/live-emma-reaction@.service $out/share/systemd/user/live-emma-reaction@.service
            '';
          };
        });
      devShells = each (system:
        let pkgs = nixpkgs.legacyPackages.${system}; in {
          default = pkgs.mkShell {
            packages = with pkgs; [ cargo rustc rustfmt clippy ffmpeg ];
            EMMA_DEBUG_FONT = "${pkgs.dejavu_fonts}/share/fonts/truetype/DejaVuSansMono.ttf";
            ORT_DYLIB_PATH = ortLib system;
          };
        });
    };
}
