# The metadata simulator in front of two clients, with a third machine on the
# uplink's network that must not reach it.
{ pkgs }:

let
  ec2Uuid = "ec2e1916-9099-7caf-fd21-012345abcdef";

  client = {
    system.stateVersion = "26.11";
    networking.useNetworkd = true;
    # 169.254.0.0/16 is on-link, as it is on macOS.
    networking.interfaces.eth1.ipv4.routes = [
      {
        address = "169.254.0.0";
        prefixLength = 16;
      }
    ];
    networking.interfaces.eth1.ipv6.routes = [
      {
        address = "fd00:ec2::254";
        prefixLength = 128;
        via = "2001:db8:1::1";
      }
    ];
    environment.systemPackages = [
      pkgs.curl
      pkgs.jq
    ];
  };

  address = v4: v6: {
    ipv4.addresses = pkgs.lib.mkForce [
      {
        address = v4;
        prefixLength = 24;
      }
    ];
    ipv6.addresses = pkgs.lib.mkForce [
      {
        address = v6;
        prefixLength = 64;
      }
    ];
  };
in
pkgs.testers.runNixOSTest {
  name = "imds";

  nodes = {
    card = {
      imports = [ ../nixos/module/imds.nix ];
      system.stateVersion = "26.11";
      virtualisation.vlans = [
        1
        2
      ];
      networking.useNetworkd = true;
      networking.interfaces.eth1 = address "192.0.2.1" "2001:db8:1::1";
      networking.interfaces.eth2 = address "198.51.100.1" "2001:db8:2::1";
      # cloud-init starts from a DHCP lease, as it does on EC2.
      systemd.network.networks."40-eth1" = {
        networkConfig.DHCPServer = true;
        dhcpServerConfig.PoolOffset = 100;
      };
      networking.firewall.interfaces.eth1.allowedUDPPorts = [ 67 ];
      services.imds = {
        enable = true;
        clientInterfaces = [ "eth1" ];
      };
      specialisation.v1.configuration.services.imds.allowV1 = true;
    };

    laptop = {
      imports = [ client ];
      virtualisation.vlans = [ 1 ];
      networking.interfaces.eth1 = address "192.0.2.10" "2001:db8:1::10";
      environment.systemPackages = [ pkgs.awscli2 ];
    };

    linuxbox = {
      imports = [ client ];
      virtualisation.vlans = [ 1 ];
      # UEFI gives the VM DMI data, and an ordinary UUID, like a real machine.
      virtualisation.useEFIBoot = true;
      virtualisation.qemu.options = [ "-uuid 5b3c8d52-6a5e-4f0a-9c1b-7d2e4f608a13" ];
      # Without QEMU's own network, whose DHCP cloud-init would pick first.
      virtualisation.qemu.networkingOptions = pkgs.lib.mkForce [ ];
      networking.interfaces.eth1 = address "192.0.2.11" "2001:db8:1::11";
      services.cloud-init = {
        enable = true;
        settings = {
          datasource_list = [ "Ec2" ];
          datasource.Ec2.strict_id = false;
          network.config = "disabled"; # the test driver owns the network
        };
      };
      environment.systemPackages = [ pkgs.cloud-init ];
      # The README's client setup for IMDSv2.
      environment.etc."erin-cloud-2-uuid".text = "${ec2Uuid}\n";
      systemd.services.erin-cloud-2-dmi = {
        description = "Look like EC2 to cloud-init";
        wantedBy = [ "cloud-init-local.service" ];
        before = [ "cloud-init-local.service" ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${pkgs.util-linux}/bin/mount --bind /etc/erin-cloud-2-uuid /sys/class/dmi/id/product_uuid";
        };
      };
    };

    neighbor = {
      imports = [ client ];
      virtualisation.vlans = [ 2 ];
      networking.interfaces.eth1 = address "198.51.100.10" "2001:db8:2::10";
      environment.systemPackages = [ pkgs.iputils ];
    };
  };

  testScript = ''
    import json

    V4 = "http://169.254.169.254"
    V6 = "http://[fd00:ec2::254]"
    ORACLE = "-H 'Authorization: Bearer Oracle'"

    def token(node, base):
        return node.succeed(
            f"curl -gsf -X PUT {base}/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 300'"
        )

    def get(node, path, base=V4):
        return node.succeed(
            f"curl -gsf {base}/{path} -H 'X-aws-ec2-metadata-token: {token(node, base)}'"
        )

    def status(node, path, options=""):
        return node.succeed(f"curl -gs -o /dev/null -w '%{{http_code}}' {options} {V4}/{path}").strip()

    card.start()
    card.wait_for_unit("imds.service")
    card.wait_until_succeeds("ip addr show imds0 | grep -F fd00:ec2::254")
    for node in (laptop, linuxbox, neighbor):
        node.start()
    laptop.wait_for_unit("multi-user.target")
    for node in (laptop, linuxbox):
        for base in (V4, V6):
            node.wait_until_succeeds(f"curl -gs --max-time 2 {base}/", timeout=60)

    with subtest("identity follows the MAC address over IPv4 and IPv6"):
        mac = laptop.succeed("cat /sys/class/net/eth1/address").strip()
        expected = "i-0cafe" + mac.replace(":", "")
        assert get(laptop, "latest/meta-data/instance-id") == expected
        assert get(laptop, "latest/meta-data/instance-id", V6) == expected
        assert get(laptop, "latest/meta-data/mac") == mac
        assert get(laptop, "latest/meta-data/local-ipv4", V6) == "192.0.2.10"
        assert get(laptop, "latest/meta-data/hostname") == "ip-192-0-2-10.us-west-67.compute.internal"
        assert get(laptop, "latest/meta-data/tags/instance/cursed") == "true"
        assert get(linuxbox, "latest/meta-data/instance-id") != expected

    with subtest("IMDSv2 is required"):
        assert status(laptop, "latest/meta-data/") == "401"

    with subtest("the AWS CLI picks up the role"):
        for base in (V4, V6):
            out = laptop.succeed(
                f"AWS_EC2_METADATA_SERVICE_ENDPOINT='{base}' aws configure export-credentials"
            )
            assert json.loads(out)["AccessKeyId"] == "ASIA-NOT-A-REAL-KEY", out

    with subtest("Oracle's paths"):
        assert status(laptop, "opc/v2/instance/") == "403"
        cores = int(card.succeed("nproc"))
        instance = json.loads(laptop.succeed(f"curl -sfL {ORACLE} {V4}/opc/v2/instance/"))
        assert instance["shape"] == "BM.NonStandard.M4AirT.10.BF2"
        assert instance["shapeConfig"]["ocpus"] == 10.0
        assert instance["freeformTags"]["licensable-cores"] == str(10 + cores)
        json.loads(laptop.succeed(f"curl -sf {V4}/opc/v1/instance/"))
        assert status(laptop, "opc/v2/identity/key.pem", ORACLE) == "404"

    with subtest("cloud-init applies the banner with IMDSv2"):
        linuxbox.wait_for_unit("cloud-final.service")
        print(linuxbox.succeed("cloud-init status --long || true"))
        linuxbox.succeed("grep -F 'erin cloud 2' /etc/motd")
        mac = linuxbox.succeed("cat /sys/class/net/eth1/address").strip()
        assert linuxbox.succeed("cloud-init query instance_id").strip() == "i-0cafe" + mac.replace(":", "")
        assert linuxbox.succeed("cloud-init query region").strip() == "us-west-67"
        get(linuxbox, "latest/user-data")
        linuxbox.succeed(
            f"curl -gsf {V4}/latest/user-data -H 'X-aws-ec2-metadata-token: {token(linuxbox, V4)}' > /tmp/user-data",
            "cloud-init schema --config-file /tmp/user-data",
        )

    with subtest("the uplink's network is kept out"):
        neighbor.wait_for_unit("multi-user.target")
        neighbor.succeed("ping -c1 198.51.100.1")
        neighbor.fail("arping -c 3 -w 5 -I eth1 169.254.169.254")
        neighbor.fail(f"curl -s --max-time 5 {V4}/")
        neighbor.succeed(
            "ip route add 169.254.169.254/32 via 198.51.100.1",
            "ip -6 route replace fd00:ec2::254 via 2001:db8:2::1",
        )
        neighbor.fail(f"curl -s --max-time 5 {V4}/")
        neighbor.fail(f"curl -gs --max-time 5 '{V6}/'")

    with subtest("the service is unprivileged"):
        assert card.succeed("ps -o user= -C imds").strip() != "root"

    with subtest("with v1 allowed, cloud-init needs no DMI override"):
        card.succeed("/run/current-system/specialisation/v1/bin/switch-to-configuration test")
        assert status(laptop, "latest/meta-data/") == "200"
        linuxbox.succeed(
            "umount /sys/class/dmi/id/product_uuid",
            "rm /etc/motd",
            "cloud-init clean",
            "cloud-init init --local",
            "cloud-init init",
            "grep -F 'erin cloud 2' /etc/motd",
        )
  '';
}
