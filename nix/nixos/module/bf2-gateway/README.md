# bf2-gateway

Carries the traffic of a BlueField-2's PCIe host (a Mac here) to the card's
SFP28 ports, falls back to the management port, and picks out the EC2 metadata
addresses on the way. Off by default.

**Status: tested in a VM only.** See "Hardware test plan".

```nix
{
  imports = [ ../../module/bf2-gateway ];
  services.bf2Gateway.enable = true;

  # With the metadata service of module/imds.nix:
  services.imds.clientInterfaces = [ config.services.bf2Gateway.metadata.interface ];
}
```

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

What mainline Linux 7.3.9 does, from its source; none of it is measured here.

| | Linux bridge (used) | Open vSwitch |
|---|---|---|
| mechanism | mlx5 follows the bridge's MAC table | a tc flower rule per flow, installed by `ovs-vswitchd` |
| known unicast | in hardware | in hardware |
| broadcast, multicast, first packets | Arm | Arm |
| LACP | kernel bond, only with mlx5's shared-FDB LAG | kernel bond; rules are copied to both ports |
| if LAG is not available | the kernel refuses the bond in the bridge | forwards in software |
| extra parts | none | a daemon and a database |

The bridge is enough for one host port and one uplink. OVS is the alternative if
the card turns out not to support a shared FDB.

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

So one SFP28 port is already faster than the path to the Mac. LACP adds
redundancy, not speed.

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

## Hardware test plan

### Needed

- One SFP28 module or DAC for `p0` with a link to the home switch, as an untagged
  port on the home VLAN. 25G, or 10G if the switch has no SFP28.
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

1. **Host port without a link.** With no cable in `p0`, can the Mac reach the home
   network over `oob_net0`? On NVIDIA's Ubuntu the card passed nothing between the
   Mac and `pf0hpf` while `p0` had no link. If that holds here, the fallback only
   helps when `p0` still has a link, and this needs another answer.
2. **One port**, `uplinkPorts = [ "p0" ]`: DHCP, ping, both metadata addresses from
   macOS. Watch the switch's port counters for broadcast growth.
3. **Offload.** `bridge fdb show br br-uplink` lists entries with `offload`, and
   `tc -s filter show dev pf0hpf ingress` shows the two trap rules `in_hw`. During
   iperf3 to a home machine the Arm cores stay idle and `tcpdump -i pf0hpf` shows
   almost nothing.
4. **Metadata does not leak**: capture on the home side while the Mac queries both
   addresses, with offload active.
5. **Throughput** from the Mac to a home machine with a 25G or 10G port, both
   ways, 1 and 4 streams.
6. **Fallback**: pull `p0`, then plug it back in. The card's management address
   answers throughout.
7. **LACP**: default `uplinkPorts`, two cables. `dmesg` says `shared_fdb:1`,
   `/proc/net/bonding/bond-uplink` shows two ports, then repeat 3 to 6. Pull `p0`
   alone: this shows whether the Mac's first function survives on `p1`.

### Switching the Mac over

Nothing here changes the Mac's network settings. To use the card, set its service
(the one for `en12`) to DHCP, then move it to the top in System Settings, Network,
Set Service Order. To go back, move it down or turn it off. To check without
switching: `ping -b en12 <home router>` and
`curl --interface en12 http://169.254.169.254/`.
