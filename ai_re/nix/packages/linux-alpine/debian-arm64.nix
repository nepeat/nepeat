# Debian sid arm64 7.3.11-1, from signed Packages and Sources (2027-01-01).
# linux-base contains both the upstream .config and the module inventories.
# Keep the snapshot fallback when the rolling archive drops this ABI.
{ pkgs }:
let
  version = "7.3.11";
  revision = "${version}-1";
  abi = "${version}+deb14-arm64";
  base = pkgs.fetchurl {
    name = "debian-arm64-base-${version}.deb";
    urls = [
      "https://deb.debian.org/debian/pool/main/l/linux/linux-base-${abi}_${revision}_arm64.deb"
      "https://snapshot.debian.org/file/fc7af7688416d739195f85946212a85a48421d17"
    ];
    hash = "sha256-c0fnxqxzvV4NgY/emp4eD+eFCEzyKB/d6Uoeqri2cQ8=";
  };
  packaging = pkgs.fetchurl {
    name = "linux_${revision}.debian.tar.xz";
    urls = [
      "https://deb.debian.org/debian/pool/main/l/linux/linux_${revision}.debian.tar.xz"
      "https://snapshot.debian.org/file/067fb06ca4a0791dd6e7f110d0916f28f28304fb"
    ];
    hash = "sha256-69nV22wg10gXOslu/kavJrszI70g7jx/IEGv/rMK6+o=";
  };
  binderPatch = name: {
    inherit name;
    patch = pkgs.runCommand "${name}.patch" { } ''
      tar -xOf ${packaging} debian/patches/debian/${name}.patch > "$out"
    '';
  };
in {
  inherit version;
  src = pkgs.fetchurl {
    url = "mirror://kernel/linux/kernel/v7.x/linux-${version}.tar.xz";
    hash = "sha256-gROyLUDzuXEoPhNOXGZrOtfzh02cHpu8A1bKP/bPxl4=";
  };
  # Debian bug #901492. Mainline only supports built-in Binder.
  patches = map binderPatch [
    "export-symbols-needed-by-binder"
    "android-enable-building-binder-as-module"
  ];
  reference = pkgs.runCommand "debian-arm64-${abi}" { nativeBuildInputs = [ pkgs.dpkg ]; } ''
    dpkg-deb -x ${base} unpacked
    cd unpacked/usr/lib/modules/${abi}
    mkdir "$out"
    cp config modules.order modules.builtin "$out/"
  '';
}
