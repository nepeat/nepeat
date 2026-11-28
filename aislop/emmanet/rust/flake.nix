{
  description = "emmanet in Rust: identity training (tch / libtorch), ONNX initializer patching, evaluation";

  # Same nixpkgs rev as ../flake.nix (and the system flake): torch 2.15 (CUDA 13.5) and
  # onnxruntime 1.27.1 (CUDA EP) come from cache.nixos-cuda.org.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/59645adcb68be8601a751be4ce7de8f064e51e2e";

  nixConfig = {
    extra-substituters = [ "https://cache.nixos-cuda.org" ];
    extra-trusted-public-keys = [ "cache.nixos-cuda.org:74DUi4Ye579gUqzH4ziL9IyiJBlDpMRn9MBN8oNan9M=" ];
  };

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs {
        inherit system;
        config = { allowUnfree = true; cudaSupport = true; };
      };
      # tch 0.27 wants exactly libtorch 2.15.0: nixpkgs' CUDA torch is that version, so its
      # dev/lib outputs ARE the libtorch (no download). Every torch bump needs a matching tch.
      torch = pkgs.python3Packages.torch;
    in {
      devShells.${system}.default = pkgs.mkShell {
        # libjpeg_turbo: the JPEG codec Pillow and OpenCV use here (bit-identical pixels)
        packages = with pkgs; [ cargo rustc rustfmt clippy pkg-config libjpeg_turbo ];
        LIBTORCH = "${torch.dev}";   # only consulted for a build-version file; the two below win
        LIBTORCH_INCLUDE = "${torch.dev}";
        LIBTORCH_LIB = "${torch.lib}";
        LIBTORCH_BYPASS_VERSION_CHECK = "1";
        # onnxruntime is dlopen'ed at run time (emmanet-rt, onnx-patch run-*)
        ORT_DYLIB_PATH = "${pkgs.onnxruntime}/lib/libonnxruntime.so";
        shellHook = ''
          # libcuda.so comes from the NixOS driver; libtorch and libturbojpeg are linked without an rpath
          export LD_LIBRARY_PATH="/run/opengl-driver/lib:${torch.lib}/lib:${pkgs.libjpeg_turbo.out}/lib:${pkgs.stdenv.cc.cc.lib}/lib${"$"}{LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        '';
      };
    };
}
