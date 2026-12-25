# bf2-gateway

Carries the traffic of a BlueField-2's PCIe host (a Mac here) to the card's
SFP28 ports, falls back to the management port, and picks out the EC2 metadata
addresses on the way. Off by default.

**Status: works on a card with `p0` alone, metadata included.** The fallback with the
cable pulled is tested in a VM only, and LACP does not work on that card. See
"Tested on the card".

```nix
{
  imports = [ ../../module/bf2-gateway ];
  services.bf2Gateway = {
    enable = true;
    uplinkPorts = [ "p0" ]; # the default, p0 and p1, needs LACP to work
  };

  # With the metadata service of module/imds.nix:
  services.imds.clientInterfaces = [ config.services.bf2Gateway.metadata.interface ];
}
```

The machine `bf2-ram-gateway` is a RAM image with both enabled.

## How it works

```mermaid
flowchart LR
  mac[Mac en12] --- host[pf0hpf]
  host -- uplink works --> up[br-uplink]
  host -. no uplink .-> mgmt[br-mgmt]
  host -- metadata addresses --> meta[gw-metadata]
  up --- bond["bond-uplink (p0 + p1)"] --- home[(home network)]
  mgmt --- oob[oob_net0] --- home
```

There is no NAT and no routing: the Mac is on the home network with its own MAC
address and gets its address from the home router.

**No loop.** The uplink and `oob_net0` can be on the same VLAN, so the card must
never join them. They are in two bridges with nothing between them, and only
`pf0hpf` moves. The kernel allows an interface one bridge at a time, so this holds
when the service crashes, is stopped or is wrong. Neither bridge runs STP: sending
BPDUs can make a home switch shut the port.

**Uplink.** `p0` and `p1` form an LACP bond.

| switch side | result |
|---|---|
| LACP on both ports | both carry traffic |
| no LACP, one cable | that port carries traffic |
| no LACP, two cables | one port carries traffic, the other is ignored |
| static LAG without LACP | not supported |

With `uplinkPorts = [ "p0" ]` there is no bond at all. Changing the list on a
running card first takes the old ports out of the bridge. That is only tested in
the VM; on the card, change it with a reboot.

**Same network.** The switch ports of the uplink and of `oob_net0` must have the
same untagged network. The Mac's link stays up when it moves between them, so it
keeps its address and does not ask for a new one. On different networks it has no
connection after a fallback. Tagged VLANs on the uplink's switch port reach the Mac
too, so allow only those it should see.

**Fallback.** The Mac moves to `oob_net0` when no uplink port can transmit, and back
once one has worked for `returnDelay` seconds (10). A port with a link gets 3
seconds to renegotiate LACP first. "Works" means link and LACP
state. An uplink with a link but no internet behind it is not detected.

**Management.** The card's own address is on `br-mgmt`, with the MAC address and
DHCP lease of `oob_net0`. It does not move. `tmfifo_net0` is not touched.

**Metadata.** tc filters on `pf0hpf` send 169.254.169.254 and fd00:ec2::254 to
`gw-metadata`, matching on the IP address because clients may use the home
router's MAC address. Everything else in 169.254.0.0/16 passes. The physical ports
drop both addresses in both directions. `pf0hpf` joins a bridge only after the
filters are in place. A router advertisement to the Mac alone, with no default
router, gives it a route to fd00:ec2::254.

VLAN-tagged metadata packets are not intercepted.

**Routed mode.** `mode = "routed"` with `routed.address = "10.60.66.1/24"` gives the
Mac a subnet of its own, IPv4 only, still without NAT. The home router then needs
a static route to that subnet by way of the card's address on `br-uplink`, and a
second one with a worse metric by way of `br-mgmt` for the fallback. Every packet
goes through the Arm cores. With both addresses on one subnet, the card answers
management connections by way of the uplink while that is up, so losing the uplink
can drop a packet of theirs.

## Offload

What mainline Linux 7.3.9 does, from its source. The bridge with one uplink is
confirmed on a card; the LACP rows and Open vSwitch are not.

| | Linux bridge (used) | Open vSwitch |
|---|---|---|
| mechanism | mlx5 follows the bridge's MAC table | a tc flower rule per flow, installed by `ovs-vswitchd` |
| known unicast | in hardware | in hardware |
| broadcast, multicast, first packets | Arm | Arm |
| LACP | kernel bond, only with mlx5's shared-FDB LAG | kernel bond; rules are copied to both ports |
| if LAG is not available | the kernel refuses the bond in the bridge | forwards in software |
| extra parts | none | a daemon and a database |

The bridge is enough for one host port and one uplink.

- The metadata filters need a hardware `trap` rule, or the ConnectX would forward
  those packets before Linux sees them. If the card refuses it, the Mac's port
  stays disconnected.
- A bond the kernel refuses leaves the Mac on the management port. The journal says
  so; set `uplinkPorts = [ "p0" ]`.
- Kernel options: `MLX5_BRIDGE`, `MLX5_CLS_ACT`, `NET_TC_SKB_EXT`, `BONDING`, `VETH`,
  `DUMMY`, `NET_SCH_INGRESS`, `NET_CLS_FLOWER`, `NET_CLS_U32`, `NET_CLS_MATCHALL`,
  `NET_ACT_GACT`, `NET_ACT_MIRRED`, `NET_ACT_SKBMOD`, `NET_ACT_PEDIT`.
- `MLX5_CLS_ACT` depends on `NET_TC_SKB_EXT`. Without them mlx5 has no tc offload and
  refuses the `trap` rules, so the gateway carries no traffic at all.

## Where the speed limit is

| part | limit |
|---|---|
| Mac driver to the card, measured | about 12 Gbit/s over several streams, cause unknown |
| Card to the Mac, measured | about 17 Gbit/s |
| Thunderbolt 3 enclosure, PCIe Gen3 x4 | below 32 Gbit/s |
| one SFP28 port | 25 Gbit/s |
| `oob_net0` | 1 Gbit/s, forwarded by the Arm cores |

So one SFP28 port at 25G is already faster than the path to the Mac, and LACP adds
redundancy, not speed. At 10G the port is the limit.

## Tests

```sh
nix build .#checks.aarch64-linux.bf2-gateway-passthrough
nix build .#checks.aarch64-linux.bf2-gateway-routed
```

One VM is the card; network namespaces are the Mac, the home switch and router,
and another machine. They cover LACP, a single uplink, fallback and return, IPv4
and IPv6 metadata with `services.imds`, a live change of `uplinkPorts`, and random
cable changes while the service is killed. Counters
on the switch look for home frames coming back out of the card and for metadata
packets. The passthrough test ends by building a loop and a leak on purpose, to
show that the counters catch both.

## Tested on the card

One Dell 0JNDCM, ConnectX firmware 24.51.2014, Linux 7.3.9, a 10G link on `p0` and
no cable in `p1`.

With the `bf2-ram-gateway` image, booted twice with the same result:

- The card comes up by itself with no failed units. `pf0hpf` is on `br-uplink`, and
  the card's management address is on `br-mgmt`.
- The Mac gets DHCP and IPv6 from the home router and reaches the internet.
- `services.imds` answers the Mac over IPv4 and IPv6, with IMDSv2 tokens.
- No metadata leak. The Mac was made to send metadata packets to `oob_net0`'s MAC
  address, across the home switch. None arrived there, while pings to a neighboring
  address without a `trap` rule did.

With the same bridge and filters set up by hand:

- The ConnectX forwards known unicast itself. 540 MB of downloads did not raise the
  representor's software receive counter, and the Arm cores stayed idle.
- Mac to the Arm cores: about 8.5 Gbit/s on one stream with the 8192-entry receive
  ring this module sets. One run with the default 256 entries gave 0.01 Gbit/s.
- Switchdev mode on both functions and back, with the Mac's interfaces down.

Does not work:

- **LACP.** The driver reports `shared_fdb:1`, but the firmware refuses
  `CREATE_LAG` (bad parameter, syndrome `0xf460ff`), and the kernel then refuses the
  bond in the bridge. Other bond modes, multiport eswitch, dmfs steering and legacy
  mode failed the same way. The cause is unknown; `p1` was unplugged throughout, so
  try again with a cable in it. Until then use `uplinkPorts = [ "p0" ]`. With both
  ports the Mac stays on the management port.

`ip link set p0 down` does not drop the physical link: `mstlink` still shows it
active. It is no substitute for pulling the cable in a fallback test.

## Hardware test plan

### Needed

- One SFP28 module or DAC for `p0` with a link to the home switch, with the same
  untagged network as `oob_net0`. 25G, or 10G if the switch has no SFP28.
- For LACP, a second one for `p1` in the same switch, and an LACP group (active,
  not static) of those two ports on the same VLAN.
- `oob_net0` stays cabled as it is.
- For the first run, someone who can pull the `p0` cable, and loop protection or
  storm control on the switch if it has it.

### Before enabling

- Check the running kernel. Each of these must be `=y`; stop here if one is not:

  ```sh
  zcat /proc/config.gz | grep -E 'CONFIG_(NET_TC_SKB_EXT|MLX5_CLS_ACT|MLX5_BRIDGE)='
  ```

- Take the Mac's interfaces down before the card boots with this module. Changing
  the eswitch mode while a Mac driver was up has faulted it.
- NVIDIA warns that changing the bond while the host driver is loaded can fail in
  firmware when `LAG_RESOURCE_ALLOCATION` is 0. Read it with `mstconfig -d 03:00.0
  query`; do not change it.
- Enable it with a reboot (`nixos-rebuild boot`), not a live switch.

### Steps

Steps 2 to 4 are done with `p0`, except for watching the switch's counters. Steps 1
and 6 need someone at the cable.

1. **Host port without a link.** With no cable in `p0`, can the Mac reach the home
   network over `oob_net0`? On NVIDIA's Ubuntu the card passed nothing between the
   Mac and `pf0hpf` while `p0` had no link. If that holds here, the fallback only
   helps when `p0` still has a link, and this needs another answer.
2. **One port**, with the `bf2-ram-gateway` image: DHCP, ping, both metadata
   addresses from macOS. Watch the switch's port counters for broadcast growth.
3. **Offload.** `bridge fdb show br br-uplink` lists entries with `offload`, and
   `tc -s filter show dev pf0hpf ingress` shows the two trap rules `in_hw`. During
   iperf3 to a home machine the Arm cores stay idle and `tcpdump -i pf0hpf` shows
   almost nothing.
4. **Metadata does not leak**: capture on the home side while the Mac queries both
   addresses, with offload active.
5. **Throughput** from the Mac to a home machine with a 25G or 10G port, both
   ways, 1 and 4 streams.
6. **Fallback**: pull the `p0` cable, then plug it back in. The card's management
   address answers throughout.
7. **LACP**: default `uplinkPorts`, two cables. `dmesg` has no `CREATE_LAG` error,
   `/proc/net/bonding/bond-uplink` shows two ports, then repeat 3 to 6. Pull `p0`
   alone: this shows whether the Mac's first function survives on `p1`.

### Switching the Mac over

Nothing here changes the Mac's network settings. To use the card, set its service
(the one for `en12`) to DHCP, then move it to the top in System Settings, Network,
Set Service Order. To go back, move it down or turn it off. To check without
switching: `ping -b en12 <home router>` and
`curl --interface en12 http://169.254.169.254/`.
