{
  lib,
  stdenv,
  dpkg,
  kmod,
  fetchOfedDeb,
  ofedMeta,
  ofedVersion,
  kernel,
  kernelModuleMakeFlags,
}:

let
  kernelDir = "${kernel.dev}/lib/modules/${kernel.modDirVersion}";
in
stdenv.mkDerivation {
  pname = "mlnx-ofed-kernel";
  version = "${ofedVersion}-${kernel.version}";
  src = fetchOfedDeb "mlnx-ofed-kernel-dkms";

  unpackPhase = ''
    runHook preUnpack
    dpkg-deb --extract $src .
    mv usr/src/mlnx-ofed-kernel-* source
    sourceRoot=source
    runHook postUnpack
  '';

  postPatch = ''
    substituteInPlace configure --replace-fail /bin/rm rm --replace-fail /bin/cp cp
    substituteInPlace makefile --replace-fail /bin/ls ls
    patchShebangs .
  '';

  strictDeps = true;
  nativeBuildInputs = [
    dpkg
    kmod
  ]
  ++ kernel.moduleBuildDependencies;
  hardeningDisable = [ "pic" ];

  # NVIDIA's --default set without its storage modules, which need further
  # DKMS packages.
  configurePhase = ''
    runHook preConfigure
    ./configure \
      --with-linux=${kernelDir}/source \
      --with-linux-obj=${kernelDir}/build \
      --modules-dir=${kernelDir} \
      --kernel-version=${kernel.modDirVersion} \
      --with-njobs=$NIX_BUILD_CORES \
      --with-core-mod \
      --with-user_mad-mod \
      --with-user_access-mod \
      --with-addr_trans-mod \
      --with-mlx5-mod \
      --with-mlx5-ipsec \
      --with-mlxfw-mod \
      --with-ipoib-mod \
      --with-fwctl
    runHook postConfigure
  '';

  enableParallelBuilding = true;
  makeFlags = kernelModuleMakeFlags;
  buildFlags = [ "kernel" ];

  installFlags = [
    "INSTALL_MOD_PATH=${placeholder "out"}"
    "INSTALL_MOD_DIR=updates/mlnx-ofed"
    "DEPMOD=true"
  ];
  installTargets = [ "install_modules" ];

  # For every in-tree module that needs an RDMA core this package replaces,
  # NVIDIA builds an empty one that loads and does nothing. Drop those:
  # kernel-modules.nix removes the in-tree originals, so loading one fails.
  postInstall = ''
    find $out -name '*.ko.xz' | while read -r module; do
      description=$(modinfo -F description "$module")
      case "$description" in
        *" dummy kernel module") rm "$module" "''${module%.xz}.cer" ;;
      esac
    done
  '';

  meta = ofedMeta // {
    description = "NVIDIA's DOCA-OFED mlx5 and RDMA kernel modules";
    license = lib.licenses.gpl2Only;
  };
}
