# Carry the host's traffic from a BlueField-2 host port to the SFP28 ports, with
# the management port as a fallback. See ./README.md.
#
# The host's representor moves between two bridges that nothing else connects, so
# the uplink and the management port are never joined, even on the same VLAN.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.bf2Gateway;
  inherit (lib) mkIf mkOption types;

  uplinkBridge = "br-uplink";
  managementBridge = "br-mgmt";
  metadataPeer = "gw-metadata-tap";
  metadataTable = 254169;
  routed = cfg.mode == "routed";
  ports = [ cfg.hostPort cfg.managementPort ] ++ cfg.uplinkPorts;

  settings = pkgs.writeText "bf2-gateway.json" (
    builtins.toJSON {
      inherit (cfg)
        hostPort
        uplinkPorts
        managementPort
        returnDelay
        ;
      inherit uplinkBridge managementBridge routed;
      metadata =
        if cfg.metadata.enable then
          {
            inherit (cfg.metadata) interface ipv4 ipv6;
            peer = metadataPeer;
          }
        else
          null;
    }
  );

  # Left to the gateway service, or to the kernel.
  unmanaged = name: {
    matchConfig.Name = name;
    linkConfig.Unmanaged = true;
  };
in
{
  options.services.bf2Gateway = {
    enable = lib.mkEnableOption "the BlueField-2 host traffic gateway";

    mode = mkOption {
      type = types.enum [
        "passthrough"
        "routed"
      ];
      default = "passthrough";
      description = ''
        passthrough puts the host directly on the uplink's network, offloaded to
        the ConnectX. routed gives it a subnet of its own, without NAT: the home
        router needs a static route to that subnet, and the Arm cores forward
        every packet.
      '';
    };

    hostPort = mkOption {
      type = types.str;
      default = "pf0hpf";
      description = "Representor of the host's network function.";
    };

    uplinkPorts = mkOption {
      type = types.listOf types.str;
      default = [
        "p0"
        "p1"
      ];
      description = ''
        SFP28 ports. Two ports form an LACP bond, which uses one of them when the
        switch does not answer LACP. One port is used directly.
      '';
    };

    managementPort = mkOption {
      type = types.str;
      default = "oob_net0";
      description = "Management port, used for host traffic when no uplink has a link.";
    };

    returnDelay = mkOption {
      type = types.ints.unsigned;
      default = 10;
      description = "Seconds the uplink must stay up before the host returns to it.";
    };

    switchdevDevices = mkOption {
      type = types.listOf types.str;
      default = [
        "0000:03:00.0"
        "0000:03:00.1"
      ];
      description = ''
        ConnectX functions to put in switchdev mode at boot. Never the third one,
        0000:03:00.3, which fails.
      '';
    };

    routed = {
      address = mkOption {
        type = types.str;
        example = "10.60.66.1/24";
        description = "The card's address on the host's subnet, in routed mode.";
      };
    };

    metadata = {
      enable = lib.mkEnableOption "delivery of the EC2 metadata addresses to this card" // {
        default = true;
      };
      interface = mkOption {
        type = types.str;
        default = "gw-metadata";
        readOnly = true;
        description = ''
          Where the host's metadata traffic arrives. The metadata service owns the
          addresses and has to accept clients on this interface.
        '';
      };
      ipv4 = mkOption {
        type = types.str;
        default = "169.254.169.254";
        description = "IPv4 metadata address.";
      };
      ipv6 = mkOption {
        type = types.str;
        default = "fd00:ec2::254";
        description = "IPv6 metadata address.";
      };
    };
  };

  config = mkIf cfg.enable (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = lib.allUnique ports;
            message = "services.bf2Gateway: host, uplink and management ports must all differ.";
          }
          {
            assertion = cfg.uplinkPorts != [ ];
            message = "services.bf2Gateway: uplinkPorts must not be empty.";
          }
          {
            assertion = !(lib.elem "0000:03:00.3" cfg.switchdevDevices);
            message = "services.bf2Gateway: 0000:03:00.3 must not be put in switchdev mode.";
          }
        ];

        services.udev.extraRules = ''
          SUBSYSTEM=="net", ACTION=="add", KERNELS=="0000:03:00.0", ATTR{phys_port_name}=="c1pf0", NAME="pf0hpf"
          SUBSYSTEM=="net", ACTION=="add", KERNELS=="0000:03:00.1", ATTR{phys_port_name}=="c1pf1", NAME="pf1hpf"
        '';

        networking.useNetworkd = true;
        systemd.network = {
          # The bridge takes the port's MAC, and so its DHCP lease.
          links."05-bf2-gateway-mgmt" = {
            matchConfig.OriginalName = managementBridge;
            linkConfig.MACAddressPolicy = "none";
          };
          netdevs."05-bf2-gateway-mgmt" = {
            netdevConfig = {
              Kind = "bridge";
              Name = managementBridge;
              MACAddress = "none";
            };
            bridgeConfig = {
              STP = false;
              ForwardDelaySec = 0;
              MulticastSnooping = false;
            };
          };

          networks = {
            "05-bf2-gateway-mgmt-port" = {
              matchConfig.Name = cfg.managementPort;
              networkConfig = {
                Bridge = managementBridge;
                LinkLocalAddressing = "no";
                LLDP = true;
                EmitLLDP = true;
              };
            };
            "05-bf2-gateway-mgmt" = {
              matchConfig.Name = managementBridge;
              networkConfig = {
                DHCP = "yes";
                IPv6AcceptRA = true;
              };
              dhcpV4Config = {
                ClientIdentifier = "mac";
                RouteMetric = 2048;
              };
              linkConfig.RequiredForOnline = "no";
            };
            "05-bf2-gateway-uplink-ports" = {
              matchConfig.Name = lib.concatStringsSep " " cfg.uplinkPorts;
              networkConfig = {
                KeepMaster = true;
                LinkLocalAddressing = "no";
                IPv6AcceptRA = false;
                LLDP = true;
                EmitLLDP = true;
              };
              linkConfig.RequiredForOnline = "no";
            };
            "05-bf2-gateway-bond" = unmanaged "bond-uplink";
          };
        };

        systemd.services.bf2-switchdev = mkIf (cfg.switchdevDevices != [ ]) {
          description = "Put the ConnectX functions in switchdev mode";
          wantedBy = [ "multi-user.target" ];
          path = [ pkgs.iproute2 ];
          # Changing the mode while the host's driver is up faults that driver.
          restartIfChanged = false;
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            TimeoutStartSec = 120;
          };
          script = ''
            for device in ${lib.escapeShellArgs cfg.switchdevDevices}; do
              if ! devlink dev eswitch show "pci/$device" | grep -q 'mode switchdev'; then
                devlink dev eswitch set "pci/$device" mode switchdev
              fi
            done
          '';
        };

        systemd.services.bf2-gateway = {
          description = "Attach the host's port to the uplink or the management port";
          wantedBy = [ "multi-user.target" ];
          requires = lib.optional (cfg.switchdevDevices != [ ]) "bf2-switchdev.service";
          after = [ "systemd-networkd.service" ]
            ++ lib.optional (cfg.switchdevDevices != [ ]) "bf2-switchdev.service";
          path = [
            pkgs.ethtool
            pkgs.iproute2
          ];
          unitConfig.StartLimitIntervalSec = 0;
          serviceConfig = {
            ExecStart = "${pkgs.python3Minimal}/bin/python3 ${./gateway.py} ${settings}";
            Restart = "always";
            RestartSec = 1;
          };
        };
      }

      (mkIf (!routed) {
        systemd.network.networks = {
          "05-bf2-gateway-uplink" = unmanaged uplinkBridge;
          "05-bf2-gateway-host" = unmanaged cfg.hostPort;
        };
      })

      (mkIf routed {
        # Both of the card's addresses can be on one subnet; each bridge answers
        # only for its own. Not "all", which would silence the metadata interface.
        boot.kernel.sysctl = lib.listToAttrs (
          lib.concatMap (bridge: [
            (lib.nameValuePair "net.ipv4.conf.${bridge}.arp_ignore" 1)
            (lib.nameValuePair "net.ipv4.conf.${bridge}.arp_announce" 2)
          ]) [ uplinkBridge managementBridge ]
        );
        networking.firewall.checkReversePath = lib.mkDefault "loose";
        networking.firewall.interfaces.${cfg.hostPort}.allowedUDPPorts = [ 67 ];

        systemd.network.networks = {
          "05-bf2-gateway-uplink" = {
            matchConfig.Name = uplinkBridge;
            networkConfig = {
              DHCP = "ipv4";
              LinkLocalAddressing = "no";
              IPv4Forwarding = true;
            };
            dhcpV4Config = {
              ClientIdentifier = "mac";
              RouteMetric = 100;
            };
            linkConfig.RequiredForOnline = "no";
          };
          "05-bf2-gateway-mgmt".networkConfig.IPv4Forwarding = true;
          "05-bf2-gateway-host" = {
            matchConfig.Name = cfg.hostPort;
            address = [ cfg.routed.address ];
            networkConfig = {
              DHCPServer = true;
              IPv4Forwarding = true;
              LinkLocalAddressing = "no";
            };
            linkConfig.RequiredForOnline = "no";
          };
        };
      })

      (mkIf cfg.metadata.enable {
        # The host's metadata packets arrive on this interface instead of a
        # bridge, and only the replies to them leave through it.
        systemd.network = {
          netdevs."05-bf2-gateway-metadata" = {
            netdevConfig = {
              Kind = "veth";
              Name = cfg.metadata.interface;
            };
            peerConfig.Name = metadataPeer;
          };
          networks = {
            "05-bf2-gateway-metadata-tap" = {
              matchConfig.Name = metadataPeer;
              networkConfig.LinkLocalAddressing = "no";
              linkConfig.RequiredForOnline = "no";
            };
            "05-bf2-gateway-metadata" = {
              matchConfig.Name = cfg.metadata.interface;
              networkConfig = {
                LinkLocalAddressing = "ipv6";
                IPv6AcceptRA = false;
                # The service's address is on another interface: answer
                # neighbor discovery for it, which Linux does when forwarding.
                IPv6Forwarding = true;
                IPv6ProxyNDPAddress = cfg.metadata.ipv6;
                IPv6SendRA = true;
              };
              # An on-link route to the one address, and no default router.
              ipv6SendRAConfig = {
                RouterLifetimeSec = 0;
                EmitDNS = false;
              };
              ipv6Prefixes = [
                {
                  Prefix = "${cfg.metadata.ipv6}/128";
                  AddressAutoconfiguration = false;
                  OnLink = true;
                }
              ];
              # The host shares a subnet with the management port, so replies
              # need a table of their own to go back the way they came.
              routingPolicyRules = [
                {
                  From = cfg.metadata.ipv4;
                  Table = metadataTable;
                }
                {
                  From = cfg.metadata.ipv6;
                  Table = metadataTable;
                }
              ];
              routes = [
                {
                  Destination = "0.0.0.0/0";
                  Scope = "link";
                  Table = metadataTable;
                }
                {
                  Destination = "::/0";
                  Table = metadataTable;
                }
              ];
              linkConfig.RequiredForOnline = "no";
            };
          };
        };

        # Neighbor solicitations are multicast, so the table above does not
        # match them. Only metadata packets enter here.
        networking.firewall = lib.mkMerge [
          (mkIf config.networking.nftables.enable {
            extraReversePathFilterRules = ''
              iifname "${cfg.metadata.interface}" accept
            '';
          })
          (mkIf (!config.networking.nftables.enable) {
            extraCommands = ''
              ip46tables -t mangle -I nixos-fw-rpfilter -i ${cfg.metadata.interface} -j RETURN 2>/dev/null || true
            '';
          })
        ];
      })
    ]
  );
}
