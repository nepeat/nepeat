{ config, lib, pkgs, ... }:

let
  media = "/home/erin/nepeat/aislop/mpeg2cuda/media/channels/raw/carmelldansen";
  serveSchedule = pkgs.writeShellApplication {
    name = "totalblonder-schedule";
    runtimeInputs = [ pkgs.ffmpeg-headless pkgs.python3 ];
    text = ''
      export PYTHONTZPATH=${pkgs.tzdata}/share/zoneinfo
      exec python3 ${./totalblonder-schedule.py} /srv/totalblonder/caramelldansen /run/totalblonder-schedule
    '';
  };
in
lib.mkIf config.services.totalblonder.enable {
  systemd.services.totalblonder = {
    requires = [ "totalblonder-schedule.service" ];
    after = [ "totalblonder-schedule.service" ];
  };
  systemd.services.totalblonder-schedule = {
    description = "Scheduled Caramelldansen HLS and program guide";
    unitConfig.RequiresMountsFor = media;
    serviceConfig = {
      Type = "notify";
      ExecStart = lib.getExe serveSchedule;
      DynamicUser = true;
      RuntimeDirectory = "totalblonder-schedule";
      BindReadOnlyPaths = [ "${media}:/srv/totalblonder/caramelldansen" ];
      ProtectHome = true;
      ProtectSystem = "strict";
      Restart = "on-failure";
      RestartSec = 5;
    };
  };
}
