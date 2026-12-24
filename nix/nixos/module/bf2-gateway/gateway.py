"""Attach the host's port to the SFP28 uplink, or to the management port.

The uplink and the management port may be on the same home VLAN, so joining them
would loop that network. They live in two bridges that nothing else connects,
and the host's representor is a member of one at a time. The kernel allows a
device only one bridge, so no failure of this program can join the two.

Metadata traffic is taken off the host's port before the bridge sees it. The
host's port is attached to a bridge only once those filters are installed.
"""

import ipaddress
import json
import os
import socket
import struct
import subprocess
import sys
import time

SYS = "/sys/class/net"
BOND = "bond-uplink"
POLL_SECONDS = 0.25
ATTACH_TIMEOUT = 30
LACP_SETTLE_SECONDS = 3
DROP = ("action", "drop")


def log(message):
    print(message, flush=True)


def run(*args):
    done = subprocess.run(args, capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError(f"{' '.join(args)}: {done.stderr.strip()}")
    return done.stdout


def exists(dev):
    return os.path.exists(f"{SYS}/{dev}")


def read(dev, attribute):
    try:
        with open(f"{SYS}/{dev}/{attribute}") as f:
            return f.read().strip()
    except OSError:
        return ""


def master(dev):
    try:
        return os.path.basename(os.readlink(f"{SYS}/{dev}/master"))
    except OSError:
        return None


def wait_for(devices, timeout=120):
    deadline = time.monotonic() + timeout
    while missing := [d for d in devices if not exists(d)]:
        if time.monotonic() > deadline:
            raise RuntimeError(f"interfaces did not appear: {' '.join(missing)}")
        time.sleep(POLL_SECONDS)


def neighbor_solicitation(target):
    """A u32 match on the ICMPv6 target, since flower has no key for it."""
    match = ["match", "u8", "58", "0xff", "at", "6"]
    match += ["match", "u8", "135", "0xff", "at", "40"]
    words = struct.unpack("!4I", ipaddress.IPv6Address(target).packed)
    for offset, word in zip(range(48, 64, 4), words):
        match += ["match", "u32", f"{word:#010x}", "0xffffffff", "at", str(offset)]
    return ("u32", "skip_hw", *match)


class Gateway:
    def __init__(self, config):
        self.host = config["hostPort"]
        self.uplinks = config["uplinkPorts"]
        self.management = config["managementPort"]
        self.uplink_bridge = config["uplinkBridge"]
        self.management_bridge = config["managementBridge"]
        self.routed = config["routed"]
        self.return_delay = config["returnDelay"]
        self.metadata = config["metadata"]
        self.uplink = BOND if len(self.uplinks) > 1 else self.uplinks[0]

    # Setup

    def setup(self):
        devices = [self.host, self.management, self.management_bridge, *self.uplinks]
        if self.metadata:
            devices += [self.metadata["interface"], self.metadata["peer"]]
        wait_for(devices)

        if master(self.host):
            run("ip", "link", "set", self.host, "nomaster")
        self.evict(self.uplink_bridge, self.uplink)
        self.evict(self.management_bridge, self.management)
        self.pin_management_mac()
        # The default 256-entry ring of a representor drops at a few Gbit/s.
        subprocess.run(
            ["ethtool", "-G", self.host, "rx", "8192"], capture_output=True
        )
        for dev in devices:
            subprocess.run(
                ["tc", "qdisc", "del", "dev", dev, "clsact"], capture_output=True
            )
        if self.metadata:
            self.install_filters()
        run("ip", "link", "set", self.host, "up")
        self.create_uplink()
        self.host_index = read(self.host, "ifindex")

    def evict(self, bridge, port):
        """Take out ports of an earlier configuration: two uplinks side by side
        in one bridge are a loop."""
        try:
            members = os.listdir(f"{SYS}/{bridge}/brif")
        except FileNotFoundError:
            return
        for member in members:
            if member != port:
                log(f"taking {member} out of {bridge}")
                run("ip", "link", "set", member, "nomaster")

    def pin_management_mac(self):
        """Keep the bridge on the port's MAC, and so on its DHCP lease, when the
        host's port joins."""
        deadline = time.monotonic() + ATTACH_TIMEOUT
        while master(self.management) != self.management_bridge:
            if time.monotonic() > deadline:
                raise RuntimeError(
                    f"{self.management} is not in {self.management_bridge}"
                )
            time.sleep(POLL_SECONDS)
        mac = read(self.management, "address")
        run("ip", "link", "set", self.management_bridge, "address", mac)

    def create_uplink(self):
        if not exists(self.uplink_bridge):
            run(
                "ip", "link", "add", self.uplink_bridge, "type", "bridge",
                "stp_state", "0", "forward_delay", "0", "mcast_snooping", "0",
            )  # fmt: skip
            if not self.routed:
                run("ip", "link", "set", self.uplink_bridge, "addrgenmode", "none")
        run("ip", "link", "set", self.uplink_bridge, "up")

        if self.uplink == BOND:
            if not exists(BOND):
                run(
                    "ip", "link", "add", BOND, "type", "bond", "mode", "802.3ad",
                    "miimon", "100", "lacp_rate", "fast",
                    "xmit_hash_policy", "layer3+4",
                )  # fmt: skip
                run("ip", "link", "set", BOND, "addrgenmode", "none")
            for port in self.uplinks:
                if master(port) != BOND:
                    run("ip", "link", "set", port, "down")
                    run("ip", "link", "set", port, "master", BOND)
        elif exists(BOND):
            # From an earlier configuration. Leaving a bond takes a port down.
            run("ip", "link", "del", BOND)
        for port in self.uplinks:
            run("ip", "link", "set", port, "up")
        run("ip", "link", "set", self.uplink, "up")
        self.attach_uplink()

    def attach_uplink(self):
        """mlx5 refuses a bond in a bridge until its own LAG is active, which it
        sets up in the background, and for good if it cannot share one FDB."""
        deadline = time.monotonic() + ATTACH_TIMEOUT
        while master(self.uplink) != self.uplink_bridge:
            try:
                run("ip", "link", "set", self.uplink, "master", self.uplink_bridge)
            except RuntimeError as error:
                if time.monotonic() > deadline:
                    log(f"no uplink, staying on {self.management}: {error}")
                    return
                time.sleep(1)

    def install_filters(self):
        meta = self.metadata
        v4, v6 = meta["ipv4"], meta["ipv6"]
        peer = meta["peer"]
        mac = read(meta["interface"], "address")
        solicit = neighbor_solicitation(v6)
        deliver = ("action", "mirred", "egress", "redirect", "dev", peer)
        # The frame may carry the home router's MAC, which Linux would ignore.
        readdress = ("action", "skbmod", "set", "dmac", mac, "pipe")

        def add(dev, hook, pref, protocol, *rest):
            run(
                "tc", "filter", "add", "dev", dev, hook,
                "pref", str(pref), "protocol", protocol, *rest,
            )  # fmt: skip

        for dev in [self.host, peer, self.management, *self.uplinks]:
            run("tc", "qdisc", "add", "dev", dev, "clsact")

        host = (self.host, "ingress")
        # The card's switch forwards known MACs without asking Linux, so it has to
        # hand these packets over first.
        if read(self.host, "phys_switch_id"):
            for pref, protocol, address in ((1, "ip", v4), (2, "ipv6", v6)):
                add(
                    *host, pref, protocol,
                    "flower", "skip_sw", "dst_ip", address, "action", "trap",
                )  # fmt: skip

        # Answers to the metadata interface's own neighbor discovery.
        add(*host, 9, "all", "flower", "skip_hw", "dst_mac", mac, *deliver)
        add(*host, 10, "arp", "flower", "skip_hw", "arp_tip", v4, *deliver)
        add(*host, 11, "ip", "flower", "skip_hw", "dst_ip", v4, *readdress, *deliver)
        add(*host, 12, "ipv6", "flower", "skip_hw", "dst_ip", v6, *readdress, *deliver)
        add(*host, 13, "ipv6", *solicit, *deliver)
        # Router solicitations go both ways: the home router answers, and so does
        # the metadata interface, which advertises a route to the IPv6 address.
        add(
            *host, 14, "ipv6",
            "flower", "skip_hw", "ip_proto", "icmpv6", "type", "133",
            "action", "mirred", "egress", "mirror", "dev", peer, "pipe",
            "action", "pass",
        )  # fmt: skip

        to_host = ("action", "mirred", "egress", "redirect", "dev", self.host)
        # Linux refreshes its neighbor entries with ARP requests from any address
        # it has, which would teach the host that the card's management address
        # is here. Offset 14 is the sender's address.
        high, low = struct.unpack("!2H", ipaddress.IPv4Address(v4).packed)
        add(
            peer, "ingress", 10, "arp", "matchall", "action", "pedit",
            "munge", "offset", "14", "u16", "set", f"{high:#06x}",
            "munge", "offset", "16", "u16", "set", f"{low:#06x}", "pipe", *to_host,
        )  # fmt: skip
        add(peer, "ingress", 11, "all", "matchall", *to_host)

        # The service is for the host alone: nothing leaks out or comes in.
        for dev in [self.management, *self.uplinks]:
            for hook in ("ingress", "egress"):
                add(dev, hook, 10, "arp", "flower", "skip_hw", "arp_tip", v4, *DROP)
                add(dev, hook, 11, "ip", "flower", "skip_hw", "dst_ip", v4, *DROP)
                add(dev, hook, 12, "ipv6", "flower", "skip_hw", "dst_ip", v6, *DROP)
                add(dev, hook, 13, "ipv6", *solicit, *DROP)

    # Supervision

    def uplink_works(self):
        if master(self.uplink) != self.uplink_bridge:
            return False
        if self.uplink != BOND:
            return read(self.uplink, "carrier") == "1"
        # The bond has a carrier seconds before LACP lets a port transmit.
        return any(
            read(port, "carrier") == "1"
            and read(port, "bonding_slave/state") == "active"
            for port in self.uplinks
        )

    def uplink_has_link(self):
        return any(read(port, "carrier") == "1" for port in self.uplinks)

    def host_macs(self):
        try:
            entries = json.loads(run("bridge", "-j", "fdb", "show", "dev", self.host))
        except (RuntimeError, ValueError):
            return []
        return sorted({e["mac"] for e in entries if e.get("state") != "permanent"})

    def move(self, bridge, port):
        macs = self.host_macs()
        run("ip", "link", "set", self.host, "master", bridge)
        log(f"{self.host} is on {bridge} ({port})")
        self.announce(macs, port)

    def announce(self, macs, port):
        """Send a RARP from each of the host's MACs, as hypervisors do after a
        migration, so the home switch stops using the old port."""
        for mac in macs:
            source = bytes.fromhex(mac.replace(":", ""))
            frame = (
                b"\xff" * 6 + source + struct.pack("!H", 0x8035)
                + struct.pack("!HHBBH", 1, 0x0800, 6, 4, 3)
                + source + bytes(4) + source + bytes(4)
            ).ljust(60, b"\0")  # fmt: skip
            try:
                with socket.socket(socket.AF_PACKET, socket.SOCK_RAW) as s:
                    s.bind((port, 0))
                    s.send(frame)
            except OSError as error:
                log(f"announcing {mac} on {port}: {error}")

    def supervise(self):
        up_since = None
        last_worked = -LACP_SETTLE_SECONDS
        while True:
            if read(self.host, "ifindex") != self.host_index:
                raise RuntimeError(f"{self.host} was replaced")
            now = time.monotonic()
            if self.uplink_works():
                last_worked = now
                if up_since is None:
                    up_since = now
            else:
                up_since = None

            current = master(self.host)
            if up_since is None:
                # When one LACP port goes, the other can stop for a moment too.
                settling = (
                    current == self.uplink_bridge
                    and self.uplink_has_link()
                    and now - last_worked < LACP_SETTLE_SECONDS
                )
                if current != self.management_bridge and not settling:
                    self.move(self.management_bridge, self.management)
            elif current != self.uplink_bridge:
                if current is None or now - up_since >= self.return_delay:
                    self.move(self.uplink_bridge, self.uplink)
            time.sleep(POLL_SECONDS)


def main():
    with open(sys.argv[1]) as f:
        gateway = Gateway(json.load(f))
    gateway.setup()
    if gateway.routed:
        log(f"{gateway.host} is routed")
        while read(gateway.host, "ifindex") == gateway.host_index:
            time.sleep(1)
        raise RuntimeError(f"{gateway.host} was replaced")
    gateway.supervise()


if __name__ == "__main__":
    main()
