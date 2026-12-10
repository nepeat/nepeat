# Delta Networks (DNI) 3048UP / "AZ3048UP": Helix4 platform + board DT and drivers,
# fan control (fand) and node metrics.
# Notes: ai_re/devices/delta-az3048up (PROGRESS.md, board-control.md, nixos-port.md).
{ config, lib, pkgs, ... }:
{
  imports = [ ../../platforms/iproc-helix4.nix ../../thermal/az3048up-fan.nix ../../monitoring/node-exporter.nix ];
  hardware.iprocHelix4 = {
    dtbName = "bcm56340-dni-3048up";
    dts = ./bcm56340-dni-3048up.dts;
    kernelConfig = with lib.kernel; {
      SENSORS_LM75 = yes; # 2x TMP75
      RTC_CLASS = yes;
      RTC_DRV_M41T80 = yes; # M41T62
      SENSORS_MAX6639 = yes; # fans (with the pwms patch: active-low PWM on this board)
      PMBUS = yes;
      SENSORS_PMBUS = yes; # PSU (behind the CPLD mux; not described yet)
      EEPROM_AT24 = yes; # PSU FRU
    };
  };
  # Prometheus :9100: node_exporter's hwmon collector has the TMP75s and the MAX6639
  # (fan RPM, pwm); fand adds its own state through the textfile directory.
  monitoring.nodeExporter.enable = lib.mkDefault true;
}
