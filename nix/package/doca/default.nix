# NVIDIA DOCA for the BlueField-2's Arm cores, repackaged from NVIDIA's .deb
# files. See README.md for what is included, what is not, and the licenses.
{
  lib,
  stdenv,
  autoPatchelfHook,
  dpkg,
  newScope,
  fetchurl,
  dpdk,
  jsoncpp,
  ncurses,
}:

let
  sources = import ./sources.nix;
in
lib.makeScope newScope (self: {
  inherit sources;

  fetchDeb =
    name:
    let
      deb = sources.debs.${name};
    in
    fetchurl {
      url = "${sources.baseUrl}/${name}_${deb.version}_arm64.deb";
      inherit (deb) hash;
    };

  # Unpack some of NVIDIA's .deb files and point their ELF files at the store.
  mkDoca =
    {
      debs,
      nativeBuildInputs ? [ ],
      buildInputs ? [ ],
      meta ? { },
      ...
    }@args:
    stdenv.mkDerivation (
      removeAttrs args [ "debs" ]
      // {
        inherit (sources) version;
        srcs = map self.fetchDeb debs;
        unpackPhase = ''
          runHook preUnpack
          for deb in $srcs; do
            dpkg-deb --extract $deb .
          done
          runHook postUnpack
        '';

        strictDeps = true;
        nativeBuildInputs = [
          autoPatchelfHook
          dpkg
        ]
        ++ nativeBuildInputs;
        buildInputs = [ stdenv.cc.cc.lib ] ++ buildInputs;

        dontConfigure = true;
        dontBuild = true;
        dontStrip = true;

        meta = self.docaMeta // meta;
      }
    );

  # Point NVIDIA's pkg-config files in $dev at $out and $dev.
  fixPkgConfig = ''
    sed -i \
      -e "s|^libdir=.*|libdir=$out/lib|" \
      -e "s|^includedir=.*|includedir=$dev/include|" \
      -e 's|''${prefix}/lib/aarch64-linux-gnu|''${libdir}|g' \
      -e '/^prefix=/d' \
      $dev/lib/pkgconfig/*.pc
  '';

  docaMeta = {
    homepage = "https://developer.nvidia.com/networking/doca";
    license = lib.licenses.unfree;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "aarch64-linux" ];
    hydraPlatforms = [ ];
  };

  # nixpkgs' DPDK is the release NVIDIA ships. Build the same drivers NVIDIA
  # does, and put the shared libraries in their own output so that using them
  # does not pull in Python and headers.
  dpdk = (dpdk.override { shared = true; }).overrideAttrs (old: {
    outputs = [
      "out"
      "lib"
      "dev"
    ];
    # The script expects a path relative to the prefix, not another output.
    postPatch = old.postPatch + ''
      substituteInPlace buildtools/symlink-drivers-solibs.sh \
        --replace-fail 'cd ''${MESON_INSTALL_DESTDIR_PREFIX}/$1' 'cd $1'
    '';
    mesonFlags = (lib.remove (lib.mesonBool "enable_docs" true) old.mesonFlags) ++ [
      (lib.mesonBool "enable_docs" false)
      (lib.mesonOption "enable_drivers" (
        lib.concatStringsSep "," [
          "bus/auxiliary"
          "bus/pci"
          "bus/vdev"
          "common/mlx5"
          "compress/mlx5"
          "crypto/mlx5"
          "mempool/bucket"
          "mempool/ring"
          "mempool/stack"
          "net/af_packet"
          "net/mlx5"
          "net/vhost"
          "net/virtio"
          "regex/mlx5"
          "vdpa/mlx5"
        ]
      ))
    ];
  });

  # doca_flow_tune links libjsoncpp.so.25; nixpkgs has a newer, incompatible one.
  jsoncpp_1_9_5 = jsoncpp.overrideAttrs (
    finalAttrs: old: {
      version = "1.9.5";
      src = old.src.override {
        tag = finalAttrs.version;
        hash = "sha256-OyfJD19g8cT9wOD0hyJyEw4TbaxZ9eY04396U/7R+hs=";
      };
      cmakeFlags = old.cmakeFlags ++ [ "-DCMAKE_POLICY_VERSION_MINIMUM=3.5" ];
    }
  );

  # doca_flow_tune wants Ubuntu's non-wide ncurses with a separate libtinfo.
  ncursesNarrow = ncurses.override {
    unicodeSupport = false;
    withTermlib = true;
  };

  sdk = self.callPackage ./sdk.nix { };
  dpdk-bridge = self.callPackage ./dpdk-bridge.nix { };
  tools = self.callPackage ./tools.nix { };
  flow-tune = self.callPackage ./flow-tune.nix { };
  mft = self.callPackage ./mft.nix { };
})
