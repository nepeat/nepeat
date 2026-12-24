# erin cloud 2's metadata service: the EC2 instance metadata API for whatever
# machine sits behind this one, on EC2's own addresses. See package/imds/README.md.
#
# The addresses live on the dummy interface imds0. Something else has to bring
# client traffic for them to this host; list the interfaces it arrives on in
# clientInterfaces. No other interface may reach the service or learn, over ARP,
# that this host holds 169.254.169.254.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.imds;
  inherit (lib) mkOption types;

  configFile = (pkgs.formats.json { }).generate "imds.json" {
    listen = [
      "169.254.169.254:80"
      "[fd00:ec2::254]:80"
    ];
    iamRole = if cfg.iamRole == null then "" else cfg.iamRole;
    spotTerminationCelsius =
      if cfg.spotTerminationCelsius == null then 0 else cfg.spotTerminationCelsius;
    inherit (cfg)
      allowV1
      oracle
      instanceType
      region
      availabilityZone
      accountId
      imageId
      tags
      userData
      ;
  };
in
{
  options.services.imds = {
    enable = lib.mkEnableOption "the EC2 instance metadata simulator";

    package = mkOption {
      type = types.package;
      default = pkgs.callPackage ../../package/imds { };
      defaultText = lib.literalExpression "pkgs.callPackage ../../package/imds { }";
      description = "The metadata server.";
    };

    clientInterfaces = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [ "tmfifo_net0" ];
      description = ''
        Interfaces that client traffic arrives on. Only these may reach the
        service. Never list one that also carries uplink traffic.
      '';
    };

    allowV1 = mkOption {
      type = types.bool;
      default = false;
      description = "Also answer IMDSv1 requests, which carry no token.";
    };

    instanceType = mkOption {
      type = types.str;
      default = "ec2.ma.m4"; # erin cloud 2, MacBook Air, M4
      description = "EC2 instance type.";
    };

    region = mkOption {
      type = types.str;
      default = "us-west-67";
      description = "EC2 region.";
    };

    availabilityZone = mkOption {
      type = types.str;
      default = "${cfg.region}a";
      defaultText = lib.literalExpression ''"${config.services.imds.region}a"'';
      description = "EC2 availability zone.";
    };

    accountId = mkOption {
      type = types.strMatching "[0-9]{12}";
      default = "000000000069";
      description = "AWS account ID.";
    };

    imageId = mkOption {
      type = types.str;
      default = "ami-0deadbeefcafe0000";
      description = "AMI ID.";
    };

    iamRole = mkOption {
      type = types.nullOr types.str;
      default = "CatgirlAdministratorAccess";
      description = "IAM role to serve fake credentials for, or null for no role.";
    };

    tags = mkOption {
      type = types.attrsOf types.str;
      default = {
        Name = "thunderbolt-goblin";
        Environment = "dev-lol";
        CostCenter = "snacks";
        cursed = "true";
      };
      description = "Instance tags.";
    };

    userData = mkOption {
      type = types.lines;
      default = ''
        #cloud-config
        write_files:
          - path: /etc/motd
            permissions: "0644"
            content: |2

                 /\_/\
                ( o.o )   welcome to erin cloud 2, nyaa~
                 > ^ <    this instance is a laptop. please do not pet the network card.

      '';
      description = ''
        User data, served as is. Every client can read it and it is stored in
        the world-readable Nix store, so it must not hold secrets.
      '';
    };

    spotTerminationCelsius = mkOption {
      type = types.nullOr types.number;
      default = 85;
      description = ''
        Serve a spot termination notice while this host's hottest sensor is at
        or above this temperature. Null never does.
      '';
    };

    oracle = {
      enable = mkOption {
        type = types.bool;
        default = true;
        description = "Answer Oracle Cloud's metadata paths with a license audit.";
      };
      shape = mkOption {
        type = types.str;
        default = "BM.NonStandard.M4AirT.10.BF2";
        description = "OCI shape.";
      };
      ocpus = mkOption {
        type = types.ints.positive;
        default = 10;
        description = "OCPUs of the shape. This host's own cores are billed on top.";
      };
      memoryInGBs = mkOption {
        type = types.ints.positive;
        default = 16;
        description = "Memory of the shape.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = config.networking.firewall.enable;
        message = "services.imds relies on networking.firewall to keep other networks out.";
      }
      {
        assertion = lib.all (t: builtins.match "[^/[:space:]]+" t != null) (lib.attrNames cfg.tags);
        message = "services.imds.tags: EC2 only serves tag names without spaces or slashes.";
      }
    ];

    systemd.network = {
      enable = true;
      netdevs."40-imds0".netdevConfig = {
        Name = "imds0";
        Kind = "dummy";
      };
      networks."40-imds0" = {
        matchConfig.Name = "imds0";
        address = [
          "169.254.169.254/32"
          "fd00:ec2::254/128"
        ];
        networkConfig.LinkLocalAddressing = "no";
        linkConfig.RequiredForOnline = false;
      };
    };

    # By default Linux answers ARP for any of its addresses on every interface,
    # which would claim the metadata address on the uplink's network too.
    boot.kernel.sysctl = {
      "net/ipv4/conf/*/arp_ignore" = 1;
      "net/ipv4/conf/all/arp_ignore" = 0;
    }
    // lib.genAttrs' cfg.clientInterfaces (i: lib.nameValuePair "net/ipv4/conf/${i}/arp_ignore" 0);

    networking.firewall.interfaces = lib.genAttrs cfg.clientInterfaces (_: {
      allowedTCPPorts = [ 80 ];
    });

    systemd.services.imds = {
      description = "EC2 instance metadata simulator";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      serviceConfig = {
        ExecStart = "${lib.getExe cfg.package} -config ${configFile}";
        Restart = "on-failure";
        DynamicUser = true;
        AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
        CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_NETLINK" # the neighbor table, to identify callers
        ];
        SystemCallFilter = [ "@system-service" ];
        SystemCallArchitectures = "native";
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        PrivateDevices = true;
        ProtectClock = true;
        ProtectControlGroups = true;
        ProtectHome = true;
        ProtectKernelLogs = true;
        ProtectKernelModules = true;
        ProtectKernelTunables = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
      };
    };
  };
}
