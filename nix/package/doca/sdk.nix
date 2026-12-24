# The DOCA libraries that support BlueField-2, including DOCA Flow and the
# closed steering library it uses. Headers and pkg-config files are in `dev`.
{
  mkDoca,
  fixPkgConfig,
  libnl,
  rdma-core,
  zlib,
}:

let
  libraries = [
    "argp"
    "comch"
    "common"
    "compress"
    "dma"
    "eth"
    "flow"
    "rdma"
    "sha"
    "telemetry"
    "verbs"
  ];
in
mkDoca {
  pname = "doca-sdk";

  debs =
    map (l: "doca-sdk-${l}") libraries
    ++ map (l: "libdoca-sdk-${l}-dev") libraries
    ++ [
      "libnvhws1"
      "libnvhws-dev"
    ];

  outputs = [
    "out"
    "dev"
  ];

  # Named in Requires.private of the .pc files.
  propagatedBuildInputs = [
    libnl
    rdma-core
    zlib
  ];

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib $dev/lib/pkgconfig $dev/include
    for libdir in opt/mellanox/doca/lib/aarch64-linux-gnu usr/lib/aarch64-linux-gnu; do
      cp -P $libdir/*.so* $out/lib/
      cp $libdir/pkgconfig/*.pc $dev/lib/pkgconfig/
    done
    cp -r opt/mellanox/doca/include/. usr/include/. $dev/include/
    ${fixPkgConfig}

    runHook postInstall
  '';

  # Some libraries load others by name at run time.
  appendRunpaths = [ "${placeholder "out"}/lib" ];

  meta.description = "NVIDIA DOCA runtime libraries for BlueField-2, including DOCA Flow";
}
