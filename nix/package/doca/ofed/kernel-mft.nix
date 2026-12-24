{
  lib,
  stdenv,
  dpkg,
  fetchOfedDeb,
  ofedMeta,
  mftVersion,
  kernel,
  kernelModuleMakeFlags,
}:

let
  buildDir = "${kernel.dev}/lib/modules/${kernel.modDirVersion}/build";
in
stdenv.mkDerivation {
  pname = "kernel-mft";
  version = "${mftVersion}-${kernel.version}";
  src = fetchOfedDeb "kernel-mft-dkms";

  unpackPhase = ''
    runHook preUnpack
    dpkg-deb --extract $src .
    mv usr/src/kernel-mft-dkms-* source
    sourceRoot=source
    runHook postUnpack
  '';

  __structuredAttrs = true;
  strictDeps = true;
  nativeBuildInputs = [ dpkg ] ++ kernel.moduleBuildDependencies;
  hardeningDisable = [ "pic" ];

  makeFlags = kernelModuleMakeFlags;

  # NVIDIA's makefiles only call kbuild, and have no install target. The third
  # module, bf3_livefish, is for BlueField-3.
  buildPhase = ''
    runHook preBuild
    for module in mst_pci mst_pciconf; do
      make -C ${buildDir} M=$PWD/mst_backward_compatibility/$module "''${makeFlags[@]}" modules
    done
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    for module in mst_pci mst_pciconf; do
      make -C ${buildDir} M=$PWD/mst_backward_compatibility/$module "''${makeFlags[@]}" \
        INSTALL_MOD_PATH=$out INSTALL_MOD_DIR=updates/kernel-mft DEPMOD=true modules_install
    done
    runHook postInstall
  '';

  meta = ofedMeta // {
    description = "NVIDIA's mst_pci and mst_pciconf kernel modules for the MFT firmware tools";
    license = with lib.licenses; [
      gpl2Only
      bsd2
    ];
  };
}
