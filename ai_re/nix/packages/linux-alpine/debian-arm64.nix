# Debian sid arm64 7.3.9-1, from the signed Packages index (2026-12-20).
# linux-base contains both the upstream .config and the module inventories.
# Keep the snapshot fallback when the rolling archive drops this ABI.
{ pkgs }:
let
  abi = "7.3.9+deb14-arm64";
  base = pkgs.fetchurl {
    name = "debian-arm64-base-7.3.9.deb";
    urls = [
      "https://deb.debian.org/debian/pool/main/l/linux/linux-base-${abi}_7.3.9-1_arm64.deb"
      "https://snapshot.debian.org/file/98967b91329e48cf4965c35614a10642f1d94541"
    ];
    hash = "sha256-a8OdWu1j06sv45fgsA/v7Gl1ddlx9M5W4Njqjsdbhzk=";
  };
  packaging = pkgs.fetchurl {
    name = "linux_7.3.9-1.debian.tar.xz";
    urls = [
      "https://deb.debian.org/debian/pool/main/l/linux/linux_7.3.9-1.debian.tar.xz"
      "https://snapshot.debian.org/file/b65641184a4493fc3615811e0b6f2bf027549888"
    ];
    hash = "sha256-7SM5QxdK5f9+LfgAR3eyXkzdA5Gd5oBkckCIE2UJYig=";
  };
  binderPatch = name: {
    inherit name;
    patch = pkgs.runCommand "${name}.patch" { } ''
      tar -xOf ${packaging} debian/patches/debian/${name}.patch > "$out"
    '';
  };
in {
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
