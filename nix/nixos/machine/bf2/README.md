# bf2: NixOS on a BlueField-2

For a Dell 0JNDCM (dual 25 GbE BlueField-2, 32 GB RAM, about 39 GB eMMC).

**Status: the RAM image boots on the card.** The eMMC install has not been tried.
See "Tested" and "Untested" below.

| output | what it is |
|---|---|
| `bf2-ram` → `system.build.bfb` | the whole system in RAM, as a BFB pushed over RShim. Does not write the eMMC. |
| `bf2-ram-gateway` → `system.build.bfb` | `bf2-ram` with [`bf2-gateway`](../../module/bf2-gateway/README.md) on `p0` and `services.imds`. Boots on the card. |
| `bf2-ram-doca` → `system.build.docaBfb` | the RAM image with NVIDIA DOCA (`programs.doca`). Build it with the builder's upload hook off, see `ram-doca.nix`. |
| `bf2` → `system.build.toplevel` | the same system for the eMMC: systemd-boot, 1 GiB ESP, ext4 root (disko). |

Shared config is in `common.nix`, the hardware profile in `../../module/bf2`.

## Build

From `nix/`, on any machine with an aarch64-linux builder. The kernel is not in
the public cache (nixpkgs leaves the BlueField drivers out), so it gets compiled.

```sh
builder=ssh-ng://root@<aarch64-builder>
out=$(nix build --eval-store auto --store $builder --no-link --print-out-paths \
  "path:$PWD#nixosConfigurations.bf2-ram.config.system.build.bfb")
nix copy --no-check-sigs --from $builder "$out"
```

The BFB is 457 MB: a 439 MB initrd and an 11 MB kernel. The installed system is
1.5 GB. The BFB contains NVIDIA's boot firmware, fetched by hash. Do not publish
it.

### Kernel

`hardware.bluefield2.trimKernel` (on in `common.nix`) leaves out hardware the
card cannot have: display, sound, radios, SATA, other vendors' NICs and SoCs. The
list is in `../../module/bf2/kernel-trim.nix`, next to a list of options that must
stay. The system build fails if either list does not match the generated kernel
config.

| Linux 7.3.9 | full | trimmed |
|---|---|---|
| build, `--cores 16`, one run each | 61 min | 24 min |
| modules | 7,936 (136 MB) | 2,597 (40 MB) |
| kernel image, uncompressed | 73 MB | 47 MB |
| BFB | 561 MB | 457 MB |

If a driver is missing, set the option to `false` to get the full kernel back.

## Secure Boot

The kernel is unsigned, so UEFI Secure Boot must be off, for the BFB and for the
eMMC. In the UEFI menu: Device Manager → Secure Boot Configuration → clear
"Attempt Secure Boot", save, reset. This needs the UEFI password. From a running
Linux, `mokutil --sb-state` shows the current state. Reflashing NVIDIA's image
may turn it back on.

## Push the RAM image

With `bfctl` from `aislop/melonshim`. Pushing resets the card, so whatever runs
on it stops.

```sh
bfctl bfb info "$out"      # offline: image list and CRCs
bfctl boot "$out"          # dry run
bfctl boot "$out" --yes    # reset and push, then stay on the console
sudo bfctl net             # in another terminal: host side of tmfifo_net0
ssh root@192.168.100.2
```

- The console logs in as root by itself. SSH takes the keys in `common.nix`.
- SSH host keys are new on every RAM boot.
- Keep a console attached: UEFI stalls when nobody drains it.
- Resetting the card boots the eMMC again, with whatever is installed there.
- Keep the fan on the card. `sensors` shows the ConnectX temperature; 105 °C is
  the warning threshold.

The BFB leaves out the UEFI capsule on purpose, since pushing one rewrites the
boot firmware in the eMMC's boot partitions. The build fails if one is present.

## Network

| port | what |
|---|---|
| `oob_net0` | the RJ45, DHCP. The management port. |
| `tmfifo_net0` | 192.168.100.2/30 to the PCIe host. The fallback; needs no cable. |
| `p0`, `p1` | the SFP28 ports, up without an address, for LLDP only |

SSH takes keys only, on every port; no account has a password. The card's BMC
shares the RJ45 and asks for its own DHCP lease (`dpu-bmc`) with another MAC.

**BMC Field Mode must be off for `oob_net0` to work.** With it on, the link drops
about four minutes after the BMC starts and stays down until the next BMC restart,
under NVIDIA's Ubuntu too. The RJ45 goes through a small switch on the card that the
BMC controls. Seen with BMC firmware 23.04.

1. Check from NVIDIA's Ubuntu: `bfcfg -d` shows `ENABLE_BMC_FIELD_MODE=1`, and
   `ipmitool raw 0x32 0x68` returns `01`. The `ipmitool` command needs NVIDIA's
   `ipmb-host` driver, so it does not work from this NixOS.
2. In the UEFI menu: Device Manager → System Configuration → turn Field Mode off,
   save, reset. This needs the UEFI password.
3. From Ubuntu, `ipmitool raw 0x32 0x68` should return `00`. Restart the BMC once with
   `ipmitool mc reset cold`. Later boots do not need it.

Field Mode also keeps the BMC off the network. Once it is off, the BMC serves its
logins (SSH, HTTPS and Redfish) on the network the RJ45 is plugged into, so change
its factory root password and restrict who can reach it.

systemd-networkd sends and receives LLDP on `oob_net0`, `p0` and `p1`. Neighbors:
`networkctl lldp`.

## Tools

`../../module/bf2/tools.nix` installs the card's tools for both systems. No
service runs any of them.

**These can write firmware, boot flash or UEFI variables:**

| tool | writes | to only look |
|---|---|---|
| `bfcfg` | UEFI and manufacturing settings, **also when run without arguments**: it applies `/etc/bf.cfg` | `bfcfg -d` |
| `bfrec` | ATF/UEFI: the eMMC boot partitions or a UEFI capsule | `bfver` |
| `mlxbf-bootctl` | boot partitions (`-b` with `-s`), which one boots, the boot watchdog | no arguments |
| `mstconfig` | NIC settings in flash (`set`, `reset`) | `mstconfig -d 03:00.0 query` |
| `mstflint` | NIC firmware (`burn` and others) | `mstflint -d 03:00.0 query` |
| `mstfwreset` | resets the NIC | `mstfwreset -d 03:00.0 query` |
| `mstreg`, `mstmcra` | raw device registers | their read forms |
| `efibootmgr`, `mokutil` | boot entries, Secure Boot keys | no arguments; `mokutil --sb-state` |
| `mmc` | eMMC settings, some of them one-time | `mmc extcsd read /dev/mmcblk0` |
| `ipmitool` | BMC settings and resets | `ipmitool mc info` |

From Mellanox/bfscripts (BSD-2-Clause): `bfcfg`, `bffamily`, `bfhcafw`, `bfrec`,
`bfrshlog`, `bfsbdump`, `bfsbkeys`, `bfsbverify`, `bfup`, `bfver` and `mlx-mkbfb`.
`bfrec` needs a file argument, because NVIDIA's firmware files are not installed.
Left out: `bfinst`, `bfdracut`, `bfpxe` and `bfgrubcheck` (they edit an Ubuntu or
Yocto image), `bfbootmgr` (`--cleanall` deletes every boot entry; use
`efibootmgr`), `bfvcheck` (compares against firmware files that are not here).

mlnx-tools is not included: its main script, `mlnx_bf_configure`, changes the NIC
at boot, and most of the rest expects OFED. `rdma link` and `ibv_devinfo -v` cover
`show_gids`.

Without DOCA, OFED and MFT there is no DOCA SDK or OVS-DOCA, no SNAP or virtio-net
emulation, no `mlxfwmanager` firmware updater, and no sensor feed from the Arm
side to the BMC. `mstflint` covers the usual `flint`, `mlxconfig` and `mlxlink` uses.

## Install to the eMMC (later)

**This erases the installed OS.** ATF/UEFI are in separate boot partitions and
stay. NVIDIA's bf-bundle BFB restores Ubuntu. Build `bf2`'s
`system.build.diskoScript` and `system.build.toplevel`, copy both to the booted RAM
image with `nix copy`, then on the card:

```sh
<diskoScript>
nixos-install --system <toplevel> --no-root-passwd --no-channel-copy
```

## Tested on the card

With the RAM image, on both the full and the trimmed kernel:

- `hvc0` login and SSH over `tmfifo_net0`, 12 s after the kernel starts, with no
  failed units.
- A BFB without the capsule; "DPU is ready" in the RShim log; a reboot afterwards
  starts the OS on the eMMC again.
- `oob_net0`: 1 Gbps, DHCP, SSH, LLDP both ways. With Field Mode off and the trimmed
  kernel, the link came up on two boots in a row without a BMC restart, and held for
  the 18 minutes it was watched.
- `p0` with a 10G SFP+ DAC, trimmed kernel: 10 Gbps, LLDP both ways. No other traffic.
- The eMMC is detected (not written).
- Read-only: `mlxbf-bootctl`, `mstconfig`, `devlink` and `rdma link`. `mstflint` and
  `mstlink` on the full kernel only.

## Untested

- The eMMC install and its UEFI boot entry.
- `p1` with a cable, `p0` at 25 Gbps, and tc offload.

Not configured: traffic on the 25 GbE ports. In DPU mode the host's ports pass no traffic
until the card sets up switchdev and a bridge. The third ConnectX function
(03:00.3) fails in switchdev mode and must be left alone.
