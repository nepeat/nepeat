{
  description = "emmanet: animal > cat > emma detector (YOLO + ViT identity head)";

  # Pinned to the same nixpkgs rev as the system flake (nix/flake.lock): its
  # cudaSupport torch/torchvision/ultralytics/timm/opencv are all on
  # cache.nixos-cuda.org, so entering the shell downloads instead of building.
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
      # SAM 3.1 checkpoints load from ultralytics 8.4.148 on; the pinned nixpkgs has 8.4.51.
      python3 = pkgs.python3.override {
        packageOverrides = final: prev: {
          ultralytics = prev.ultralytics.overridePythonAttrs (old: rec {
            version = "8.4.148";
            src = pkgs.fetchFromGitHub {
              owner = "ultralytics";
              repo = "ultralytics";
              tag = "v${version}";
              hash = "sha256-Sym6OwoNEcRCxmU0Vl8egmpECcO0LdE1Y1yVgnZyWIE=";
            };
            # nixpkgs' postPatch targets the older setuptools pin
            postPatch = ''
              sed -i -E 's/"setuptools[<>=][^"]*"/"setuptools"/' pyproject.toml
            '';
            pythonRelaxDeps = true;
            # the hosted-platform client is not packaged and not needed offline
            pythonRemoveDeps = [ "ultralytics-platform" ];
            dependencies = (old.dependencies or [ ]) ++ [ final.cloudpickle final.nvidia-ml-py ];
            doCheck = false;
          });
        };
      };
      mkPython = py: mkPythonWith py (_: [ ]);
      mkPythonWith = py: extra: py.withPackages (ps: (extra ps) ++ (with ps; [
        torch
        torchvision
        ultralytics
        timm
        huggingface-hub
        safetensors
        opencv4
        pillow
        numpy
        scikit-learn
        matplotlib
        tqdm
        pyyaml
        open-clip-torch   # curate.py lookalike (CLIP ViT-H-14 DFN-5B)
        ftfy              # SAM 3 text tokenizer
        regex
      ]));
      # ONNX export + checking (export_onnx.py, make_fixtures.py, onnx_ref.py); all from the binary cache
      onnxTools = ps: with ps; [ onnx onnxruntime onnxscript onnxslim ];
      mkShell = python: pkgs.mkShell {
        packages = [ python pkgs.ffmpeg ];
        shellHook = ''
          # project dir = nearest ancestor of $PWD holding emmanet/labels.py
          EMMANET_ROOT="$PWD"
          while [ "$EMMANET_ROOT" != / ] && [ ! -f "$EMMANET_ROOT/emmanet/labels.py" ]; do
            EMMANET_ROOT="$(dirname "$EMMANET_ROOT")"
          done
          [ -f "$EMMANET_ROOT/emmanet/labels.py" ] || EMMANET_ROOT="$PWD"
          export EMMANET_ROOT
          export PYTHONPATH="$EMMANET_ROOT${"$"}{PYTHONPATH:+:$PYTHONPATH}"
          # keep every cache inside the gitignored data root
          export YOLO_CONFIG_DIR="$EMMANET_ROOT/data/cache/ultralytics"
          export HF_HOME="$EMMANET_ROOT/data/cache/hf"
          export TORCH_HOME="$EMMANET_ROOT/data/cache/torch"
          export MPLCONFIGDIR="$EMMANET_ROOT/data/cache/mpl"
          # ultralytics must never pip-install into the nix python
          export YOLO_AUTOINSTALL=false
          export YOLO_OFFLINE=false
          mkdir -p "$YOLO_CONFIG_DIR" "$HF_HOME" "$TORCH_HOME" "$MPLCONFIGDIR"
          # libcuda.so comes from the NixOS driver
          export LD_LIBRARY_PATH="/run/opengl-driver/lib${"$"}{LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        '';
      };
    in {
      packages.${system}.python = mkPython pkgs.python3;
      devShells.${system} = {
        default = mkShell (mkPython pkgs.python3);
        # same shell with the newer ultralytics, for the SAM 3.1 highlighter
        sam3 = mkShell (mkPython python3);
        # default shell + onnx / onnxruntime (CUDA EP) / onnxscript / onnxslim, kept apart from the default
        # shell that the live debug feed uses
        onnx = mkShell (mkPythonWith pkgs.python3 onnxTools);
      };
    };
}
