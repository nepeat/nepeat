# libdoca_dpdk_bridge, which lets a DPDK application use DOCA. It is separate
# from the SDK because it is the only library that needs DPDK.
{
  mkDoca,
  fixPkgConfig,
  dpdk,
  sdk,
}:

mkDoca {
  pname = "doca-dpdk-bridge";

  debs = [
    "doca-sdk-dpdk-bridge"
    "libdoca-sdk-dpdk-bridge-dev"
  ];

  outputs = [
    "out"
    "dev"
  ];

  propagatedBuildInputs = [
    dpdk
    sdk
  ];

  installPhase = ''
    runHook preInstall

    libdir=opt/mellanox/doca/lib/aarch64-linux-gnu
    mkdir -p $out/lib $dev/lib/pkgconfig
    cp -P $libdir/*.so* $out/lib/
    cp $libdir/pkgconfig/*.pc $dev/lib/pkgconfig/
    cp -r opt/mellanox/doca/include $dev/include
    ${fixPkgConfig}

    runHook postInstall
  '';

  meta.description = "Bridge library between NVIDIA DOCA and DPDK";
}
