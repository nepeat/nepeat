{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (lib) mkOption types;
  cfg = config.services.binventory-printer;
  usb = cfg.usbBindings != { };
  apiKey = cfg.keyFile != null;
  profiles = cfg.zebraProfilesFile != null;
  runtimePath = types.strMatching "/[^[:space:]:%]+";
  usbId = types.strMatching "[0-9a-f]{4}";
  validBinding =
    name: binding:
    let
      sameKind = lib.filter (other: other.kind == binding.kind) (lib.attrValues cfg.usbBindings);
      numeric = builtins.match "[1-9][0-9]*" name != null;
      alias = builtins.match "[a-zA-Z][a-zA-Z0-9_-]*" name != null;
    in
    (binding.kind == "zebra" || binding.dpi == 203) && (numeric || (alias && lib.length sameKind == 1));
  rule =
    {
      vid,
      pid,
      serial,
      ...
    }:
    let
      matchSerial = lib.optionalString (serial != null) ''ATTRS{serial}=="${serial}", '';
    in
    ''SUBSYSTEM=="usbmisc", KERNEL=="lp[0-9]*", ATTRS{idVendor}=="${vid}", ATTRS{idProduct}=="${pid}", ${matchSerial}GROUP:="binventory-usb", MODE:="0660"'';
in
{
  options.services.binventory-printer = {
    enable = lib.mkEnableOption "the binventory printer daemon";
    package = mkOption {
      type = types.package;
      default = pkgs.callPackage ./package.nix { };
      defaultText = lib.literalExpression "pkgs.callPackage ./package.nix { }";
      description = "Printer daemon to run.";
    };
    appUrl = mkOption {
      type = types.strMatching "https?://[^[:space:]%]+";
      example = "https://inventory.example.org";
      description = "URL of the binventory server.";
    };
    keyFile = mkOption {
      type = types.nullOr runtimePath;
      default = null;
      example = "/run/secrets/binventory-printer";
      description = "Absolute runtime path to an API key instead of pairing. Do not put the key in the Nix store.";
    };
    zebraProfilesFile = mkOption {
      type = types.nullOr runtimePath;
      default = null;
      description = "Optional absolute runtime path to local Zebra profiles.";
    };
    printerNetworks = mkOption {
      type = types.listOf (types.strMatching "[0-9.]+/[0-9]+");
      default = [
        "10.0.0.0/8"
        "172.16.0.0/12"
        "192.168.0.0/16"
      ];
      example = [ "192.168.50.12/32" ];
      description = "Allowed printer IPv4 CIDRs (TCP 9100). Set to an empty list for USB only.";
    };
    usbBindings = mkOption {
      type = types.attrsOf (
        types.submodule {
          options = {
            kind = mkOption {
              type = types.enum [
                "zebra"
                "signmaker"
              ];
              description = "Printer command language to use, including during pairing.";
            };
            dpi = mkOption {
              type = types.enum [
                203
                300
              ];
              default = 203;
              description = "Resolution for this printer.";
            };
            vid = mkOption {
              type = usbId;
              description = "Four lower-case hexadecimal USB vendor ID digits.";
            };
            pid = mkOption {
              type = usbId;
              description = "Four lower-case hexadecimal USB product ID digits.";
            };
            serial = mkOption {
              type = types.nullOr (types.strMatching "[a-zA-Z0-9._: +-]+");
              default = null;
              description = "Exact USB serial number, required when multiple printers would match.";
            };
          };
        }
      );
      default = { };
      description = "Local USB selectors keyed by numeric printer ID or by an alias for the only printer of its kind.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = lib.all lib.id (lib.mapAttrsToList validBinding cfg.usbBindings);
        message = "Use a positive printer ID for each USB binding, or a local alias for the only printer of a kind. SignMaker requires 203 dpi.";
      }
    ];
    boot.kernelModules = lib.optional usb "usblp";
    users.groups.binventory-usb = lib.mkIf usb { };
    services.udev.extraRules = lib.mkIf usb (
      lib.concatMapStringsSep "\n" rule (lib.attrValues cfg.usbBindings)
    );
    systemd.services.binventory-printer = {
      description = "binventory printer daemon";
      wantedBy = [ "multi-user.target" ];
      after = [
        "network-online.target"
        "time-set.target"
      ];
      wants = [
        "network-online.target"
        "time-set.target"
      ];
      environment = {
        BINV_APP_URL = cfg.appUrl;
        BINV_PRINTER_NETWORKS = lib.concatStringsSep "," cfg.printerNetworks;
        BINV_USB_BINDINGS = builtins.toJSON cfg.usbBindings;
        BINV_STATE_DIR = "/var/lib/binventory-printer";
        BINV_ZEBRA_STATE_DIR = "/var/lib/binventory-printer";
      }
      // lib.optionalAttrs apiKey {
        BINV_KEY_FILE = "%d/key";
      }
      // lib.optionalAttrs profiles {
        BINV_ZEBRA_PROFILES_FILE = "%d/profiles";
      };
      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        LoadCredential =
          lib.optional apiKey "key:${cfg.keyFile}"
          ++ lib.optional profiles "profiles:${cfg.zebraProfilesFile}";
        DynamicUser = true;
        SupplementaryGroups = lib.optional usb "binventory-usb";
        StateDirectory = "binventory-printer";
        StateDirectoryMode = "0700";
        UMask = "0077";
        Restart = "always";
        RestartSec = 5;
        PrivateDevices = !usb;
        DevicePolicy = "closed";
        DeviceAllow = lib.optional usb "char-usb rw";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelModules = true;
        ProtectKernelTunables = true;
        ProtectControlGroups = true;
        RestrictAddressFamilies = [
          "AF_UNIX"
          "AF_INET"
          "AF_INET6"
          # The label for a station without a connection shows its own address.
          "AF_NETLINK"
        ];
      };
    };
  };
}
