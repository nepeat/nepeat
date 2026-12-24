# NVIDIA's DOCA-OFED kernel modules, built from the sources in its DKMS
# packages for the kernel in `kernelPackages`. See ../README.md.
{
  lib,
  fetchurl,
  newScope,
  kernelPackages,
}:

let
  sources = import ../sources.nix;
in
lib.makeScope newScope (self: {
  inherit (kernelPackages) kernel kernelModuleMakeFlags;
  inherit (kernelPackages.kernel) stdenv;
  inherit (sources) mftVersion;
  ofedVersion = sources.ofed.version;

  fetchOfedDeb =
    name:
    let
      deb = sources.ofed.debs.${name};
    in
    fetchurl {
      url = "${sources.ofed.baseUrl}/${name}_${deb.version}_all.deb";
      inherit (deb) hash;
    };

  ofedMeta = {
    homepage = "https://developer.nvidia.com/networking/doca";
    platforms = [ "aarch64-linux" ];
    hydraPlatforms = [ ];
  };

  kernel-modules = self.callPackage ./kernel-modules.nix { };
  mlnx-ofed-kernel = self.callPackage ./mlnx-ofed-kernel.nix { };
  kernel-mft = self.callPackage ./kernel-mft.nix { };
})
