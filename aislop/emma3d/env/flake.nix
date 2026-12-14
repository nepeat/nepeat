{
  description = "emma3d GPU env: FHS shells (CUDA toolkit + nvcc + gcc + build tools + common libs) hosting per-repo uv venvs";

  # Same nixpkgs rev as aislop/emmanet and the system flake, so most store paths are shared/cached.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/59645adcb68be8601a751be4ce7de8f064e51e2e";

  nixConfig = {
    extra-substituters = [ "https://cache.nixos-cuda.org" ];
    extra-trusted-public-keys = [ "cache.nixos-cuda.org:74DUi4Ye579gUqzH4ziL9IyiJBlDpMRn9MBN8oNan9M=" ];
  };

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      lib = nixpkgs.lib;
      # No cudaSupport here: the shell's own libraries are plain cache.nixos.org builds.
      # CUDA comes from the toolkit below (for nvcc/headers) and from torch's pip wheels (at runtime).
      pkgs = import nixpkgs { inherit system; config.allowUnfree = true; };

      # nixpkgs at this rev only carries CUDA >= 12.6 (11.8 ... 12.5 were removed 2025-08).
      # nvcc must match torch's CUDA *major*; a minor mismatch only warns, so the cu126 shell
      # also serves torch cu121/cu124 wheels.
      cudaSets = {
        cu126 = pkgs.cudaPackages_12_6;
        cu128 = pkgs.cudaPackages_12_8;
        cu129 = pkgs.cudaPackages_12_9;
        cu130 = pkgs.cudaPackages_13_0;
      };

      mkFhs = tag: cp:
        let
          # CUDA_HOME: the toolkit (nvcc, cudart, cccl, cublas/cufft/curand/cusolver/cusparse, nvrtc, nvtx,
          # npp) plus nvJitLink, with a lib64 -> lib link for build scripts that hard-code lib64.
          cudaHome = pkgs.symlinkJoin {
            name = "emma3d-cuda-home-${cp.cudaMajorMinorVersion}";
            paths = [ cp.cudatoolkit ] ++ lib.concatMap (p: map (o: p.${o}) p.outputs) [ cp.libnvjitlink ];
            # nixpkgs' nvcc.profile only knows the cuda_nvcc store path, so plain nvcc / CMake could not
            # find cuda_runtime.h or libcudart. Give CUDA_HOME a real nvcc whose profile points at CUDA_HOME.
            postBuild = ''
              if [ ! -e $out/lib64 ]; then ln -s lib $out/lib64; fi
              if [ -e $out/bin/.nvcc-wrapped ]; then real=$(readlink -f $out/bin/.nvcc-wrapped); else real=$(readlink -f $out/bin/nvcc); fi
              prof=$(readlink -f $out/bin/nvcc.profile)
              rm -f $out/bin/nvcc $out/bin/.nvcc-wrapped $out/bin/nvcc.profile
              cp $real $out/bin/nvcc
              chmod 0555 $out/bin/nvcc
              { cat $prof
                echo 'INCLUDES += "-I$(TOP)/include" $(_SPACE_)'
                echo 'LIBRARIES =+ $(_SPACE_) "-L$(TOP)/lib/stubs" "-L$(TOP)/lib"'
              } > $out/bin/nvcc.profile
            '';
          };
          # host compiler nvcc of this CUDA version supports (gcc 13 for 12.6, 14 for 12.8/12.9, 15 for 13.0)
          cc = cp.backendStdenv.cc;
          envSh = pkgs.writeText "emma3d-env-${tag}.sh" ''
            # sourced inside the FHS container (by the entry script and by interactive shells)
            export EMMA3D_SHELL=${tag}
            export CUDA_HOME=${cudaHome}
            export CUDA_PATH="$CUDA_HOME" CUDA_TOOLKIT_ROOT_DIR="$CUDA_HOME" CUDAToolkit_ROOT="$CUDA_HOME"
            export PATH="${cc}/bin:$CUDA_HOME/bin:$PATH"
            export CC=gcc CXX=g++ CUDAHOSTCXX=g++ NVCC_CCBIN=g++
            # libcuda + NVIDIA EGL/GLX come from the NixOS driver. CUDA_HOME/lib is deliberately NOT on
            # LD_LIBRARY_PATH: torch wheels load their own pip CUDA libraries via RUNPATH.
            export LD_LIBRARY_PATH="/run/opengl-driver/lib''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
            export __EGL_VENDOR_LIBRARY_DIRS=/run/opengl-driver/share/glvnd/egl_vendor.d
            # RTX 3090 = sm_86; keeps extension builds short. Override for other GPUs.
            export TORCH_CUDA_ARCH_LIST="''${TORCH_CUDA_ARCH_LIST:-8.6}"
            # CUDA extension builds take ~2-2.5 GB per nvcc job (nvdiffrast at 6 jobs OOM'd a 10G scope); 4 fits 10G
            export MAX_JOBS="''${MAX_JOBS:-4}" CMAKE_BUILD_PARALLEL_LEVEL="''${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
            # uv: only its own managed CPython builds (3.10 ... 3.13 work here thanks to the FHS loader)
            export UV_PYTHON_PREFERENCE=only-managed UV_PYTHON_DOWNLOADS=automatic
            if [ -z "''${EMMA3D_ROOT:-}" ]; then
              d="$PWD"
              while [ "$d" != / ] && ! { [ -f "$d/env/flake.nix" ] && [ -f "$d/PROGRESS.md" ]; }; do d="$(dirname "$d")"; done
              [ "$d" != / ] && export EMMA3D_ROOT="$d"
            fi
            if [ -n "''${EMMA3D_ROOT:-}" ]; then
              c="$EMMA3D_ROOT/data/cache"
              export HF_HOME="$c/hf" TORCH_HOME="$c/torch" TORCH_EXTENSIONS_DIR="$c/torch_extensions/${tag}"
              export UV_CACHE_DIR="$c/uv" UV_PYTHON_INSTALL_DIR="$c/uv-python" PIP_CACHE_DIR="$c/pip"
              export XDG_CACHE_HOME="$c/xdg" MPLCONFIGDIR="$c/mpl" CUPY_CACHE_DIR="$c/cupy"
              mkdir -p "$HF_HOME" "$TORCH_HOME" "$TORCH_EXTENSIONS_DIR" "$UV_CACHE_DIR" "$UV_PYTHON_INSTALL_DIR" "$XDG_CACHE_HOME"
            fi
            if [ -n "''${EMMA3D_VENV:-}" ]; then
              export VIRTUAL_ENV="$EMMA3D_VENV" PATH="$EMMA3D_VENV/bin:$PATH"
              unset PYTHONHOME
            fi
          '';
          entry = pkgs.writeShellScript "emma3d-entry-${tag}" ''
            # the FHS init normally sources the profile (= envSh) already
            [ "''${EMMA3D_SHELL:-}" = ${tag} ] || . ${envSh}
            if [ $# -eq 0 ]; then exec bash --norc -i; fi
            exec "$@"
          '';
        in
        pkgs.buildFHSEnv {
          name = "emma3d-${tag}";
          targetPkgs = p: (with p; [
            # build tooling
            cc gnumake cmake ninja pkg-config autoconf automake libtool m4 bison flex
            git git-lfs curl wget cacert which file unzip zip gnutar gzip xz zstd bzip2 patchelf
            coreutils findutils gnused gawk gnugrep diffutils procps util-linux less
            uv ffmpeg
            # headers-only helpers some research repos expect
            eigen glm
            # runtime libs for manylinux wheels (libstdc++/libgomp come from gcc's lib)
            stdenv.cc.cc.lib zlib zlib.dev libffi openssl ncurses readline sqlite expat libuuid
            glib libGL libGLU libglvnd libglvnd.dev mesa libdrm libgbm vulkan-loader
            libX11 libXext libXrender libXi libXrandr libXfixes libXcursor libXinerama libXxf86vm
            libxcb libSM libICE libXt libxkbcommon wayland fontconfig freetype dbus systemd
            libpng libjpeg libtiff libwebp libusb1 udev libidn2 libxcrypt
          ]);
          runScript = entry;
          profile = ". ${envSh}";
          extraBwrapArgs = [ ];
          passthru = { inherit cudaHome envSh; };
        };

      fhs = lib.mapAttrs mkFhs cudaSets;

      # Blender with CUDA/OptiX Cycles. A cudaSupport package set with otherwise default config is exactly what
      # cache.nixos-cuda.org builds, so this is a download, not a compile (changing cudaCapabilities would break
      # that). Extra Python modules for Blender scripts: add them to the list (python 3.13 nixpkgs packages;
      # numpy, requests, zstandard come with Blender already).
      pkgsCuda = import nixpkgs { inherit system; config = { allowUnfree = true; cudaSupport = true; }; };
      blender = pkgsCuda.blender.withPackages (ps: with ps; [ scipy ]);
    in
    {
      packages.${system} = (lib.mapAttrs' (t: v: lib.nameValuePair "fhs-${t}" v) fhs) // {
        default = fhs.cu128;
        inherit blender;   # env/blender runs it headless
      };
      # interactive: nix develop --accept-flake-config ./env#cu128   (for commands use env/run)
      devShells.${system} = (lib.mapAttrs (_: v: v.env) fhs) // { default = fhs.cu128.env; };
    };
}
