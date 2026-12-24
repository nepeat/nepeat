# NVIDIA's closed Firmware Tools (mlxconfig, mlxlink, flint, mlxfwreset, ...).
#
# The MFT license forbids modifying the software and asks for NVIDIA's written
# consent to port it, so nothing here is patched: the files are installed as
# shipped and each command runs in an FHS environment that has them in /usr
# and /etc/mft, where they expect to be.
{
  lib,
  stdenvNoCC,
  buildFHSEnv,
  dpkg,
  writeShellScript,
  sources,
  fetchDeb,
  docaMeta,
}:

let
  version = sources.mftVersion;

  meta = docaMeta // {
    description = "NVIDIA Firmware Tools (MFT)";
    homepage = "https://network.nvidia.com/products/adapter-software/firmware-tools/";
  };

  unwrapped = stdenvNoCC.mkDerivation {
    pname = "mft-unwrapped";
    inherit version meta;

    src = fetchDeb "mft";
    nativeBuildInputs = [ dpkg ];

    dontConfigure = true;
    dontBuild = true;
    dontFixup = true;

    installPhase = ''
      runHook preInstall
      mkdir $out
      cp -r usr/. etc $out/
      # buildFHSEnv turns lib, not lib64, into /usr/lib64. The programs also
      # look for ../lib64/mft next to themselves.
      mv $out/lib64 $out/lib
      ln -s lib $out/lib64
      runHook postInstall
    '';
  };

  fhs = buildFHSEnv {
    pname = "mft-fhs";
    inherit version;
    targetPkgs = pkgs: [
      unwrapped
      pkgs.kmod
      pkgs.pciutils
      pkgs.python3
    ];
    runScript = writeShellScript "mft-run" ''
      tool=$1
      shift
      exec "/usr/bin/$tool" "$@"
    '';
  };
in
stdenvNoCC.mkDerivation {
  pname = "mft";
  inherit version;

  dontUnpack = true;

  # The *_ext programs are what the plain names start.
  installPhase = ''
    runHook preInstall
    mkdir -p $out/bin $out/share
    for path in ${unwrapped}/bin/*; do
      tool=''${path##*/}
      case $tool in
        *_ext | mft_uninstall.sh) continue ;;
      esac
      printf '#!%s\nexec %s %s "$@"\n' \
        ${stdenvNoCC.shell} ${lib.getExe fhs} "$tool" > $out/bin/$tool
      chmod +x $out/bin/$tool
    done
    ln -s ${unwrapped}/share/man $out/share/man
    runHook postInstall
  '';

  passthru = { inherit unwrapped fhs; };

  meta = meta // {
    # mstflint also has an mstdump; let that one win.
    priority = lib.meta.defaultPriority + 5;
    mainProgram = "mlxconfig";
  };
}
