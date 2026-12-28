{
  config,
  lib,
  pkgs,
  ...
}:
let
  version = "0.14.1";
  archive = pkgs.fetchurl {
    url = "https://downloads.capy.ai/stable/dock/${version}/capy-dock-linux-x64.tar.gz";
    hash = "sha256-fKmsF9bj1idkCOW2eUszNhw6xJMZaLlK3xIGRxIwHyQ=";
  };
  dock = pkgs.runCommand "capy-dock-${version}" { } ''
    mkdir -p "$out/bin" "$out/libexec"
    tar -xzf ${archive} -C "$out/libexec"
    ln -s ../libexec/capy-dock/bin/capy "$out/bin/capy"
  '';
  inherit (config.users.users.erin) home;
in
{
  options.services.capy-dock.enable = lib.mkEnableOption "the personal Capy dock as erin";

  config = lib.mkIf config.services.capy-dock.enable {
    programs.nix-ld = {
      enable = true;
      libraries = with pkgs; [
        libpulseaudio
        pipewire
        libglvnd
      ];
    };

    programs.fuse.enable = true;
    environment.systemPackages = [ dock ];
    systemd.tmpfiles.rules = [
      "L /usr/bin/bash - - - - /run/current-system/sw/bin/bash"
      "L /usr/bin/ps - - - - /run/current-system/sw/bin/ps"
      "L /usr/bin/fusermount3 - - - - /run/wrappers/bin/fusermount3"
    ];

    systemd.services.capy-dock = {
      description = "Capy personal dock";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [
        "network-online.target"
        "home-manager-erin.service"
      ];
      unitConfig = {
        RequiresMountsFor = home;
        ConditionPathExists = "${home}/.capy/dock/credential.json";
      };
      environment = {
        inherit (config.environment.sessionVariables) NIX_LD NIX_LD_LIBRARY_PATH;
        PATH = lib.mkForce "/run/wrappers/bin:${home}/.nix-profile/bin:/etc/profiles/per-user/erin/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin";
        SHELL = "/run/current-system/sw/bin/zsh";
        LD_LIBRARY_PATH = "${lib.makeLibraryPath [ pkgs.stdenv.cc.cc pkgs.zlib ]}:/run/opengl-driver/lib";
      };
      serviceConfig = {
        User = "erin";
        WorkingDirectory = home;
        ExecStart = "${dock}/bin/capy dock --no-computer";
        Restart = "always";
        RestartSec = 5;
        SuccessExitStatus = 130;
        CPUQuota = "800%";
        CPUWeight = 10;
        Nice = 10;
        MemoryHigh = "8G";
        MemoryMax = "10G";
        MemorySwapMax = 0;
        OOMScoreAdjust = 900;
        TasksMax = 512;
        IOWeight = 10;
        IOSchedulingClass = "idle";
        DevicePolicy = "closed";
        DeviceAllow = [
          "/dev/fuse rw"
          "/dev/nvidia0 rw"
          "/dev/nvidiactl rw"
          "/dev/nvidia-modeset rw"
          "/dev/nvidia-uvm rw"
          "/dev/nvidia-uvm-tools rw"
          "/dev/dri/renderD128 rw"
        ];
      };
    };
  };
}
