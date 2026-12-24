# The BlueField-2 gateway (nixos/module/bf2-gateway) in one VM.
#
# The VM is the card. Network namespaces stand in for what it is cabled to:
#
#   mac   en12  -- pf0hpf          the PCIe host
#   home  sw-p0 -- p0              a switch without STP, and the home router
#         sw-p1 -- p1
#         sw-oob -- oob_net0
#   lan   eth0  -- home            another machine on the home network
#
# Everything on the home side is one broadcast domain, so any path through the
# card from one of its three cables to another is a loop. veth has no ConnectX
# offload: this says nothing about hardware forwarding.
{ pkgs, mode ? "passthrough" }:

let
  inherit (pkgs) lib;

  routerMac = "02:00:00:00:00:01";
  lanMac = "02:00:00:00:00:50";
  macMac = "02:00:00:00:00:12";
  oobMac = "02:00:00:00:00:b8";

  home = pkgs.writeShellScript "home-network" ''
    set -eux
    for ns in mac home lan; do
      ip netns add $ns
      ip -n $ns link set lo up
      ip netns exec $ns sysctl -qw net.ipv6.conf.all.accept_dad=0 net.ipv6.conf.default.accept_dad=0
    done

    ip link add p0 type veth peer name sw-p0 netns home
    ip link add p1 type veth peer name sw-p1 netns home
    ip link add oob_net0 address ${oobMac} type veth peer name sw-oob netns home
    ip link add pf0hpf type veth peer name en12 address ${macMac} netns mac
    ip -n lan link add eth0 address ${lanMac} type veth peer name sw-lan netns home

    ip -n home link add sw address ${routerMac} type bridge stp_state 0 forward_delay 0 mcast_snooping 0
    ip -n home addr add 10.60.2.1/24 dev sw
    ip -n home addr add fd11:60:2::1/64 dev sw
    ip -n home addr add 203.0.113.1/32 dev lo
    ip -n home addr add 2001:db8::1/128 dev lo
    ip netns exec home sysctl -qw net.ipv4.ip_forward=1 net.ipv6.conf.all.forwarding=1
    ip -n home link set sw up
    ip -n home link set sw-lan master sw up
    ip -n home link set sw-oob master sw up
    ip -n home link set sw-p0 master sw
    ip -n home link set sw-p1 master sw

    ip -n lan addr add 10.60.2.50/24 dev eth0
    ip -n lan addr add 169.254.7.7/16 dev eth0
    ip -n lan link set eth0 up
    ip -n mac link set en12 up

    # Counters for frames that come out of the card: 1 and 2, ones that started
    # on the home network; 3 to 6, metadata packets.
    for port in sw-p0 sw-p1 sw-oob; do
      count() { ip netns exec home tc filter add dev $port ingress pref "$@" action continue; }
      ip netns exec home tc qdisc add dev $port clsact
      count 1 protocol all flower src_mac ${routerMac}
      count 2 protocol all flower src_mac ${lanMac}
      count 3 protocol ip flower dst_ip 169.254.169.254
      count 4 protocol ipv6 flower dst_ip fd00:ec2::254
      count 5 protocol arp flower arp_tip 169.254.169.254
      count 6 protocol ipv6 flower dst_ip ff02::1:ff00:254
      count 7 protocol all flower src_mac ${macMac}
    done
    ip netns exec mac tc qdisc add dev en12 clsact
    ip netns exec mac tc filter add dev en12 ingress pref 1 protocol arp \
      flower src_mac ${lanMac} arp_tip 10.60.2.250 action continue
  '';

  # ARP requests from the other machine for an address nobody has. A count of 0
  # sends until stopped.
  broadcast = pkgs.writeShellScript "broadcast" ''
    exec ${pkgs.iproute2}/bin/ip netns exec lan ${pkgs.python3Minimal}/bin/python3 ${pkgs.writeText "broadcast.py" ''
      import itertools, socket, sys, time

      count, interval = int(sys.argv[1]), float(sys.argv[2])
      mac = bytes.fromhex("${lib.replaceStrings [ ":" ] [ "" ] lanMac}")
      arp = bytes.fromhex("0001080006040001") + mac + bytes([10, 60, 2, 50])
      frame = b"\xff" * 6 + mac + b"\x08\x06" + arp + bytes(6) + bytes([10, 60, 2, 250])
      s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW)
      s.bind(("eth0", 0))
      for _ in range(count) if count else itertools.count():
          s.send(frame.ljust(60, b"\0"))
          time.sleep(interval)
    ''} "$@"
  '';

  dhcpScript = pkgs.writeShellScript "udhcpc" ''
    [ "$1" = bound ] || exit 0
    ip addr flush dev "$interface" scope global
    ip addr add "$ip/$mask" dev "$interface"
    ip route replace default via "$router"
    # As macOS does.
    ip route replace 169.254.0.0/16 dev "$interface"
  '';
in
pkgs.testers.runNixOSTest {
  name = "bf2-gateway-${mode}";

  nodes.card =
    { lib, config, ... }:
    {
      imports = [
        ../nixos/module/bf2-gateway
        ../nixos/module/imds.nix
      ];
      system.stateVersion = "26.11";
      virtualisation = {
        cores = 2;
        memorySize = 1536;
        vlans = [ ];
      };

      services.bf2Gateway = {
        enable = true;
        inherit mode;
        returnDelay = 2;
        switchdevDevices = [ ];
        routed = lib.mkIf (mode == "routed") { address = "10.60.66.1/24"; };
      };
      specialisation = lib.mkIf (mode == "passthrough") {
        one-uplink.configuration.services.bf2Gateway.uplinkPorts = lib.mkForce [ "p0" ];
      };
      networking.useDHCP = false;
      systemd.network.wait-online.enable = false;

      systemd.services.home-network = {
        wantedBy = [ "multi-user.target" ];
        before = [ "network-pre.target" ];
        wants = [ "network-pre.target" ];
        unitConfig.DefaultDependencies = false;
        after = [ "systemd-modules-load.service" "systemd-tmpfiles-setup.service" ];
        path = [ pkgs.iproute2 pkgs.procps ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = home;
        };
      };

      systemd.services.home-dhcp = {
        wantedBy = [ "multi-user.target" ];
        after = [ "home-network.service" ];
        serviceConfig.NetworkNamespacePath = "/run/netns/home";
        serviceConfig.ExecStart = lib.concatStringsSep " " [
          "${pkgs.dnsmasq}/bin/dnsmasq -k -C /dev/null -p 0 -i sw --bind-interfaces"
          "--dhcp-range=10.60.2.100,10.60.2.150,1h --dhcp-leasefile=/run/home-leases"
          "--enable-ra --dhcp-range=fd11:60:2::,ra-only"
        ];
      };

      services.imds = {
        enable = true;
        clientInterfaces = [ config.services.bf2Gateway.metadata.interface ];
      };

      environment.systemPackages = with pkgs; [ busybox curl iproute2 iputils jq tcpdump ];
    };

  testScript = ''
    import json
    import random
    import time

    MODE = "${mode}"
    PORTS = ["sw-p0", "sw-p1", "sw-oob"]
    V4 = "http://169.254.169.254"
    V6 = "http://[fd00:ec2::254]"


    def ns(name, command):
        return f"ip netns exec {name} {command}"


    def counters(name, dev):
        """Packets seen by each of the counting filters, by pref."""
        out = card.succeed(ns(name, f"tc -s -j filter show dev {dev} ingress"))
        counts = {}
        for f in json.loads(out):
            for action in f.get("options", {}).get("actions", []):
                counts[f["pref"]] = action["stats"]["packets"]
        return counts


    def total(prefs):
        return sum(c for p in PORTS for k, c in counters("home", p).items() if k in prefs)


    def cable(port, state):
        card.succeed(f"ip -n home link set {port} {state}")


    def switch_lacp(enabled):
        """Make the two SFP28 switch ports an LACP group, or two plain ports."""
        if enabled:
            card.succeed(
                "ip -n home link set sw-p0 down nomaster",
                "ip -n home link set sw-p1 down nomaster",
                "ip -n home link add sw-bond type bond mode 802.3ad miimon 100 lacp_rate fast",
                "ip -n home link set sw-p0 master sw-bond",
                "ip -n home link set sw-p1 master sw-bond",
                "ip -n home link set sw-bond master sw up",
            )
        else:
            card.succeed(
                "ip -n home link del sw-bond",
                "ip -n home link set sw-p0 down master sw",
                "ip -n home link set sw-p1 down master sw",
            )


    def lacp_settled():
        """Both ends of both ports collect and distribute (state 63). Frames are
        lost while they negotiate."""
        card.wait_until_succeeds(
            "test $(grep -c 'port state: 63' /proc/net/bonding/bond-uplink) = 4", timeout=60
        )


    def host_on(bridge):
        return f"test $(basename $(readlink /sys/class/net/pf0hpf/master)) = {bridge}"


    def wait_host_on(bridge):
        """Wait for the running service, not an earlier one, to put it there."""
        card.wait_until_succeeds(
            "journalctl -o cat _PID=$(systemctl show -P MainPID bf2-gateway)"
            f" | grep ' is on ' | tail -n1 | grep 'is on {bridge} '",
            timeout=60,
        )
        card.succeed(host_on(bridge))


    def mac_online():
        card.wait_until_succeeds(ns("mac", "ping -c1 -W1 203.0.113.1"), timeout=30)


    def metadata(base, key):
        """Ask as the Mac does: a token first, then the key."""
        return ns(
            "mac",
            f"sh -c 'set -e; t=$(curl -gsf -m3 -X PUT {base}/latest/api/token"
            ' -H "X-aws-ec2-metadata-token-ttl-seconds: 60");'
            f' curl -gsf -m3 -H "X-aws-ec2-metadata-token: $t" {base}/latest/meta-data/{key}'
            "'",
        )


    def metadata_works():
        for base in [V4, V6]:
            mac = card.wait_until_succeeds(metadata(base, "mac"), timeout=60)
            assert mac.strip() == "${macMac}", f"the service took the Mac for {mac}"
        address = card.succeed(metadata(V4, "local-ipv4")).strip()
        assert address == mac_address(), f"{address} is not the Mac's own address"


    def mac_address():
        out = card.succeed("ip -n mac -j -4 addr show dev en12 scope global")
        return json.loads(out)[0]["addr_info"][0]["local"]


    def no_loop():
        reflected = total([1, 2])
        assert reflected == 0, f"{reflected} home frames came back out of the card"


    def no_metadata_leak():
        leaked = total([3, 4, 5, 6])
        assert leaked == 0, f"{leaked} metadata packets reached the home network"


    def broadcasts_arrive_once(count=20):
        before = counters("mac", "en12")[1]
        card.succeed(f"${broadcast} {count} 0.05")
        time.sleep(0.5)
        seen = counters("mac", "en12")[1] - before
        assert seen == count, f"the Mac saw {seen} of {count} broadcasts"


    def dhcp():
        card.wait_until_succeeds(
            ns("mac", "busybox udhcpc -i en12 -n -q -t 5 -T 1 -s ${dhcpScript}"), timeout=60
        )


    card.start()
    card.wait_for_unit("bf2-gateway.service")
    card.wait_for_unit("home-dhcp.service")

    with subtest("management keeps its MAC and gets an address"):
        card.wait_until_succeeds("ip -4 addr show br-mgmt | grep 'inet 10.60.2.'", timeout=60)
        card.succeed("grep ${oobMac} /sys/class/net/br-mgmt/address")
        out = card.succeed("ip -j -4 addr show dev br-mgmt")
        management = json.loads(out)[0]["addr_info"][0]["local"]

    # Runs through everything below, across every change of path.
    card.succeed(
        f"systemd-run --unit=mgmt-ping ip netns exec lan ${pkgs.iputils}/bin/ping -i 0.2 -W 1 {management}"
    )

    if MODE == "passthrough":
        with subtest("no uplink: the Mac is on the management port"):
            wait_host_on("br-mgmt")
            dhcp()
            assert mac_address().startswith("10.60.2.")
            mac_online()
            metadata_works()
            broadcasts_arrive_once()

        with subtest("single uplink on p0, no LACP partner"):
            cable("sw-p0", "up")
            wait_host_on("br-uplink")
            mac_online()
            broadcasts_arrive_once()
            sent = counters("home", "sw-oob")[7]
            card.succeed(ns("mac", "ping -c5 -i0.2 10.60.2.50"))
            assert counters("home", "sw-oob")[7] == sent, "Mac traffic still uses oob_net0"
            card.succeed(ns("mac", f"ping -c3 -i0.2 {management}"))

        with subtest("the Mac has its own MAC and address on the home network"):
            card.succeed(
                f"ip -n lan neigh flush all; {ns('lan', f'ping -c1 {mac_address()}')}",
                f"ip -n lan neigh show {mac_address()} | grep ${macMac}",
            )

        with subtest("metadata on the uplink, also by way of the home router's MAC"):
            metadata_works()
            route = card.succeed("ip -n mac -6 route get fd00:ec2::254")
            assert " via " not in route, route
            card.wait_until_succeeds("ip -n mac -6 route show default | grep via", timeout=60)
            router6 = card.succeed("ip -n mac -6 route show default").split()[2]
            card.succeed(
                "ip -n mac route add 169.254.169.254 via 10.60.2.1",
                f"ip -n mac -6 route add fd00:ec2::254 via {router6} dev en12 metric 1",
                metadata(V4, "mac"),
                metadata(V6, "mac"),
                "ip -n mac route del 169.254.169.254",
                f"ip -n mac -6 route del fd00:ec2::254 via {router6} dev en12 metric 1",
            )

        with subtest("the rest of 169.254.0.0/16 passes, the service stays private"):
            card.succeed(ns("mac", "ping -c2 -I en12 169.254.7.7"))
            card.fail(ns("lan", "arping -c3 -w3 -I eth0 169.254.169.254"))
            card.succeed(
                "ip -n lan neigh replace 169.254.169.254 lladdr ${oobMac} dev eth0",
            )
            card.fail(ns("lan", f"curl -s -m3 {V4}/"))
            card.succeed("ip -n lan neigh del 169.254.169.254 dev eth0")
            no_metadata_leak()

        with subtest("both ports cabled to a switch without LACP: one carries traffic"):
            cable("sw-p1", "up")
            time.sleep(5)
            mac_online()
            broadcasts_arrive_once()
            no_loop()

        with subtest("LACP forms without a configuration change"):
            switch_lacp(True)
            cable("sw-p0", "up")
            cable("sw-p1", "up")
            lacp_settled()
            card.succeed(
                "grep -A9 'Active Aggregator' /proc/net/bonding/bond-uplink | grep 'Number of ports: 2'"
            )
            wait_host_on("br-uplink")
            mac_online()
            broadcasts_arrive_once()

        with subtest("LACP survives the loss of either port"):
            for port in ["sw-p0", "sw-p1"]:
                cable(port, "down")
                time.sleep(1)
                card.succeed(host_on("br-uplink"))
                mac_online()
                broadcasts_arrive_once()
                cable(port, "up")
                lacp_settled()
            print(card.succeed("cat /proc/net/bonding/bond-uplink"))

        with subtest("fallback and return"):
            cable("sw-p0", "down")
            cable("sw-p1", "down")
            wait_host_on("br-mgmt")
            mac_online()
            metadata_works()
            broadcasts_arrive_once()
            cable("sw-p0", "up")
            cable("sw-p1", "up")
            wait_host_on("br-uplink")
            time.sleep(0.5)
            # Traffic from the network arrives without the Mac speaking first.
            card.succeed(ns("lan", f"ping -c1 -W1 {mac_address()}"))
            mac_online()
            metadata_works()

        with subtest("killed, stopped and restarted while cables change"):
            card.succeed("systemctl kill -s KILL bf2-gateway")
            cable("sw-p0", "down")
            cable("sw-p1", "down")
            wait_host_on("br-mgmt")
            mac_online()
            card.succeed("systemctl stop bf2-gateway")
            cable("sw-p0", "up")
            cable("sw-p1", "up")
            time.sleep(4)
            card.succeed(host_on("br-mgmt"))
            mac_online()
            no_loop()
            card.succeed("systemctl start bf2-gateway")
            wait_host_on("br-uplink")
            mac_online()

        with subtest("from two uplinks to one and back on a running card, without LACP"):
            switch_lacp(False)
            cable("sw-p0", "up")
            cable("sw-p1", "up")
            for system in [
                "/run/booted-system/specialisation/one-uplink",
                "/run/booted-system",
            ]:
                card.succeed(f"{system}/bin/switch-to-configuration test")
                wait_host_on("br-uplink")
                card.succeed("test $(ls /sys/class/net/br-uplink/brif | wc -l) = 2")
                mac_online()
                broadcasts_arrive_once()
                no_loop()
            switch_lacp(True)
            cable("sw-p0", "up")
            cable("sw-p1", "up")

        with subtest("random cable changes under broadcast traffic"):
            card.succeed(
                "systemd-run --unit=noise ${broadcast} 0 0.01"
            )
            random.seed(2)
            for _ in range(40):
                cable(random.choice(["sw-p0", "sw-p1"]), random.choice(["up", "down"]))
                time.sleep(random.uniform(0.1, 3))
                if random.random() < 0.15:
                    card.succeed("systemctl kill -s KILL bf2-gateway")
            card.succeed("systemctl stop noise")
            cable("sw-p0", "up")
            cable("sw-p1", "up")
            # A service killed at the end takes a second to start again.
            time.sleep(3)
            wait_host_on("br-uplink")
            mac_online()
            metadata_works()

    if MODE == "routed":
        with subtest("the Mac gets the card's subnet and reaches home without NAT"):
            cable("sw-p0", "up")
            card.wait_until_succeeds("ip -4 addr show br-uplink | grep 'inet 10.60.2.'", timeout=60)
            out = card.succeed("ip -j -4 addr show dev br-uplink")
            uplink = json.loads(out)[0]["addr_info"][0]["local"]
            card.succeed(f"ip -n home route add 10.60.66.0/24 via {uplink}")
            dhcp()
            assert mac_address().startswith("10.60.66.")
            mac_online()
            card.succeed(ns("home", f"ping -c1 -W1 {mac_address()}"))
            metadata_works()

        with subtest("fallback and return"):
            cable("sw-p0", "down")
            card.wait_until_succeeds("ip route get 203.0.113.1 | grep br-mgmt", timeout=30)
            card.succeed(f"ip -n home route replace 10.60.66.0/24 via {management}")
            mac_online()
            metadata_works()
            cable("sw-p0", "up")
            card.wait_until_succeeds("ip route get 203.0.113.1 | grep br-uplink", timeout=60)
            card.succeed(f"ip -n home route replace 10.60.66.0/24 via {uplink}")
            mac_online()

    with subtest("no loop, no metadata leak, management never lost"):
        no_loop()
        no_metadata_leak()
        card.succeed("systemctl kill -s INT mgmt-ping")
        time.sleep(1)
        summary = card.succeed("journalctl -u mgmt-ping -o cat | grep 'packet loss'")
        print(summary)
        sent, received = (int(n) for n in summary.split()[0:4:3])
        # In routed mode the card answers by way of the uplink while that is up,
        # so losing it can cost one ping. In passthrough mode nothing may be lost.
        assert sent - received <= (1 if MODE == "routed" else 0), summary

    if MODE == "passthrough":
        with subtest("control: the loop counter does catch a loop"):
            # A cable between the two bridges; networkd would take a moved
            # oob_net0 straight back.
            card.succeed(
                "systemctl stop bf2-gateway",
                "ip link add loop0 type veth peer name loop1",
                "ip link set loop0 master br-uplink up",
                "ip link set loop1 master br-mgmt up; ${broadcast} 1 0.2; ip link del loop0",
            )
            caught = total([1, 2])
            print("frames looped by a wrong setup:", caught)
            assert caught > 0

        with subtest("control: the leak counters do catch a leak"):
            card.succeed(
                "for dev in pf0hpf p0 p1 oob_net0; do tc qdisc del dev $dev clsact; done",
                "ip link set pf0hpf master br-uplink",
                "ip -n mac neigh flush all",
            )
            card.fail(ns("mac", f"curl -s -m3 {V4}/"))
            card.fail(ns("mac", f"curl -gs -m3 {V6}/"))
            assert total([5]) > 0 and total([6]) > 0
  '';
}
