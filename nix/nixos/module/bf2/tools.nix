# Userspace tools for looking at and maintaining the card. Installing them runs
# nothing. The ones that can write firmware, boot flash or UEFI variables are
# listed in machine/bf2/README.md.
{ lib, pkgs, ... }:

let
  # nixpkgs installs only three of the BlueField scripts because the others
  # assume the vendor image. They work once their commands are on PATH.
  bfscripts = pkgs.bfscripts.overrideAttrs (old: {
    nativeBuildInputs = old.nativeBuildInputs ++ [ pkgs.makeWrapper ];
    installPhase = old.installPhase + ''
      for script in ${lib.concatStringsSep " " extraScripts}; do
        substituteInPlace $script --replace-quiet /sbin/mlxbf-bootctl mlxbf-bootctl
        install -D $script $out/bin/$script
      done
      patchShebangs $out/bin
      # After the shebang rather than with a wrapper, which would change the
      # name the scripts print in their usage text.
      for script in $out/bin/*; do
        if head -n1 $script | grep -q python; then
          wrapProgram $script --prefix PATH : ${scriptPath}
        else
          sed -i '1a export PATH=${scriptPath}:$PATH' $script
        fi
      done
    '';
  });

  extraScripts = [
    "bfcfg"
    "bffamily"
    "bfhcafw"
    "bfrec"
    "bfsbdump"
    "bfsbkeys"
    "bfsbverify"
    "bfver"
  ];

  scriptPath = lib.makeBinPath (
    with pkgs;
    [
      binutils-unwrapped # strings
      coreutils
      e2fsprogs # chattr
      efibootmgr
      file
      gawk
      gnugrep
      gnused
      gzip
      mlxbf-bootctl
      mstflint
      openssl
      pciutils
      python3
      util-linux
      xxd
    ]
  );

  perftest = pkgs.callPackage ./perftest.nix { };
in
{
  environment.systemPackages =
    [
      bfscripts
      perftest
    ]
    ++ (with pkgs; [
      efibootmgr
      ethtool
      iperf3
      ipmitool
      iproute2 # devlink
      lm_sensors
      mlxbf-bootctl
      mmc-utils
      mokutil
      mstflint
      openvswitch # commands only, the daemons are not enabled
      pciutils
      rdma-core
      tcpdump
    ]);
}
