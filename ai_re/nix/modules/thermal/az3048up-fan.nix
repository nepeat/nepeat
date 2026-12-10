# Delta 3048UP fan control: two fans on a MAX6639 (hwmon max6639, pwm1/pwm2 with fan1/fan2
# tachs), two TMP75 board sensors. The controller is fand (rust/crates/fand), which only the
# ai_re root flake passes in (git+file://<monorepo>?dir=ai_re); a `path:./nix` build has none
# and leaves the fans at the device tree's start duty (75 %) with a warning.
# Facts: ai_re/devices/delta-az3048up/board-control.md (section 4) and nixos-port.md.
{ config, lib, pkgs, ... }:
let
  rust = import ../rust-modules.nix;   # fand from the monorepo tree (null under path:./nix)
  cfg = config.hardware.az3048upFan;
  sensor = device: { type = "hwmon"; hwmon = { name = "tmp75"; inherit device; }; plausible = [ (-10) 110 ]; critical = cfg.criticalC; };
  fan = n: {
    type = "hwmon";
    hwmon = "max6639";
    pwm = "pwm${toString n}";
    raw_max = 255;
    raw_min = cfg.minRaw;
    # The driver stores duty in 1/120 steps and reads it back rounded down.
    readback = "at_least";
    readback_tolerance = 3;
    tach = {
      inputs = [ "fan${toString n}" ];
      max_rpm = 12000;   # 100 % duty: tach count 0x0a at the 8000 range, 2026-12-09
      min_rpm = 2000;
      # 25 % duty still gives about 8500 RPM: far above a linear model, so only a fan that
      # falls well below it (or stalls: min_rpm) is a fault.
      follow_tolerance = 0.6;
    };
  };
  promDir = config.monitoring.nodeExporter.textfile.directory or null;
  prom = (config.monitoring.nodeExporter.enable or false) && promDir != null;
in {
  imports = lib.optional (rust != null) rust.nixosModules.fand;

  options.hardware.az3048upFan = {
    minRaw = lib.mkOption {
      type = lib.types.ints.between 0 255;
      default = 64;
      description = ''
        Lowest pwm value while running (64 = 25 %, about 8500 RPM). The lowest duty at which
        these fans keep turning has not been measured; lower it only after `fand calibrate`.
      '';
    };
    criticalC = lib.mkOption {
      type = lib.types.int;
      default = 65;
      description = "Board sensor (C) at which fand goes failsafe (100 %). The vendor's TMP75 alert limit is 80/75 C.";
    };
  };

  config = lib.mkMerge [
    {
      warnings = lib.optional (rust == null) ''
        az3048up: no fand in this evaluation (a `path:./nix` build can't reach ../rust): the
        fans stay at the device tree's start duty. Build from the ai_re root flake for fan control.
      '';
    }
    (lib.optionalAttrs (rust != null) {
      services.fand = {
        enable = true;
        profile = "none";   # no extra floor: minRaw is the floor
        extraReadWritePaths = lib.optional prom promDir;
        settings = {
          interval = "2s";
          calm_period = "60s";
          sensors = {
            mac = sensor "0-0049";   # "TMP75_MAC": by the switch chip
            phy = sensor "0-004a";   # "TMP75_PHY": by the copper PHYs
          };
          outputs = { fan1 = fan 1; fan2 = fan 2; };
          zones.board = {
            outputs = [ "fan1" "fan2" ];
            sensors = [ "mac" "phy" ];
            # First curve, not tuned: idle in the lab is 23-27 C with the switch chip
            # unconfigured. Reaches 100 % ten degrees before the failsafe temperature.
            policy.curve = { points = [ [ 35 25 ] [ 45 50 ] [ 55 100 ] ]; hysteresis = 2; };
          };
        } // lib.optionalAttrs prom { runtime.prometheus_file = "${promDir}/fand.prom"; };
      };
    })
  ];
}
