# NVIDIA DOCA for BlueField-2

DOCA 3.6.1 for the BlueField-2's Arm cores (`aarch64-linux`), repackaged from
the `.deb` files in NVIDIA's public repository. No NVIDIA file is in this
repository: Nix downloads them, checks the hashes in `sources.nix`, and adapts
the result.

```nix
programs.doca = {
  enable = true;                         # off by default
  components = [ "tools" "flow" "mft" ]; # the default
};
```

| component | contents | packages |
| --- | --- | --- |
| `tools` | `doca_caps`, `doca_bench`, `doca_comm_channel_admin`, `doca_socket_relay` | `doca-tools` |
| `flow` | DOCA libraries including Flow, the DPDK bridge, `doca_flow_tune` | `doca-sdk`, `doca-dpdk-bridge`, `doca-flow-tune` |
| `mft` | `mlxconfig`, `mlxlink`, `flint`, `mlxfwreset`, `mst`, ... | `doca-mft` |

On top of a minimal NixOS system, `tools` adds about 9 MiB, `flow` 36 MiB and
`mft` 336 MiB, of which 223 MiB is the locale archive that nixpkgs puts in
every FHS environment.

`programs.doca` starts no service, loads no kernel module and changes no NIC
setting.

**These commands can write firmware, fuses or NIC settings when you run them:**
`flint`, `mlxburn`, `mlxfwmanager`, `mlxconfig`, `mlxfwreset`, `mlxprivhost`,
`mlxreg`, `mcra`, `mlxdpa`, `efuse`, `mlxcables`, `mlxlink` (with port options).

To compile against DOCA, put `doca-sdk` and `doca-dpdk-bridge` in
`buildInputs`; their `dev` outputs have the headers and pkg-config files. Only
shared libraries are packaged.

## Kernel modules (DOCA-OFED)

`programs.doca` is meant to work with the kernel's own `mlx5` driver. NVIDIA's
version of the driver is a separate choice:

```nix
hardware.docaOfed = {
  enable = true;                   # off by default
  components = [ "mlx5" "mst" ];   # the default
};
```

| component | modules | package |
| --- | --- | --- |
| `mlx5` | `mlx5_core`, `mlx5_ib`, `mlx5_dpll`, `mlx5_fwctl`, `mlx5-vfio-pci`, `mlxdevm`, `mlxfw`, `mlx_compat`, `ib_core`, `ib_cm`, `iw_cm`, `ib_umad`, `ib_uverbs`, `rdma_cm`, `rdma_ucm`, `ib_ipoib` | `ofed/mlnx-ofed-kernel.nix` |
| `mst` | `mst_pci`, `mst_pciconf`, which `mst start` loads | `ofed/kernel-mft.nix` |

They are built from the sources in NVIDIA's DKMS packages (OFED 2610.0.77 and
MFT 4.38.1) for whatever `boot.kernelPackages` is, like any other NixOS module
package; DKMS is not involved. Linux 7.3.9 needs no patches. NVIDIA lists
kernel.org 7.3 on aarch64 as supported for hosts, not for the BlueField's own
cores, where it ships 5.15.

With `mlx5`, the system's module tree leaves out every in-tree module that
NVIDIA's replace or that depends on one of those (`ofed/kernel-modules.nix`).
The kernel does not check that an in-tree RDMA module matches another `ib_core`.
The BlueField platform drivers (console, `tmfifo_net0`, `oob_net0`, eMMC) are
the kernel's own either way.

What `mlx5` adds over the kernel of the `bf2` machine:

- TC flow offload to the eswitch, subfunctions, and IPsec, TLS and MACsec
  offload. Mainline has all of these too, but nixpkgs' kernel configuration
  turns them off by leaving out `NET_TC_SKB_EXT`, `MLX5_SF`, `MLX5_EN_IPSEC`,
  `MLX5_EN_TLS` and `MLX5_MACSEC`. Without `NET_TC_SKB_EXT`, NVIDIA's driver
  cannot hand a packet that misses in a later TC chain, as with connection
  tracking, back to software at the right place.
- NVIDIA's own interfaces: `mlxdevm`, the `compat/devlink` files in sysfs,
  per-representor and per-VF meters, `ct_max_offloaded_conns`, and QoS and
  buffer settings in sysfs. NVIDIA's scripts and guides use some of them.

What it takes away:

- `mlx5_vdpa`, NVMe, NFS, 9p, iSER, SRP and RNBD over RDMA, SMC, RDS over RDMA,
  software RDMA (`rdma_rxe`, `siw`), and the RDMA drivers of other vendors.
- Changes to mainline's driver since 7.1-rc4, which is what NVIDIA's is based
  on.

`checks.aarch64-linux.doca-ofed` checks the module tree of the `bf2` machine and
`doca-ofed-vm` loads the modules in a VM. Neither has a ConnectX to drive.

`mst start` fails to find `modprobe` on machines with USB devices: it takes over
the `PATH` that NixOS keeps in the udev database. The BlueField has none.

## Licenses

The kernel modules are open source: GPLv2 for OFED, GPLv2 or BSD for MST.

DOCA and MFT are proprietary, so all their packages are marked unfree.
`doca-eula` in NVIDIA's repository has the DOCA text; MFT has
[its own](https://networking-docs.nvidia.com/nvidiamfteula/). This is a
reading of them, not legal advice:

- Do not upload builds to a cache that others can read. Neither license allows
  passing the software on by itself.
- The DOCA EULA restricts modification, and `autoPatchelfHook` rewrites library
  paths in the DOCA binaries.
- The MFT license asks for NVIDIA's written consent to port the software, so
  `mft.nix` changes no file and runs the commands in an FHS environment.
- The DOCA EULA treats the software's output and benchmark results as
  confidential. Do not publish `doca_caps` or `doca_bench` output.

## Open-source dependencies

rdma-core and DPDK come from nixpkgs; no NVIDIA build of either is needed.
DPDK is rebuilt with NVIDIA's driver selection to keep it small.
`doca_flow_tune` needs two older interfaces: jsoncpp 1.9.5 and a non-wide
ncurses, both built from source. `libnvhws`, the steering library under DOCA
Flow, is closed and comes from NVIDIA.

## Left out

- Needs BlueField-3 or newer: AES-GCM, erasure coding, DPA and FlexIO, PCC,
  diagnostic and DPA telemetry.
- Not packaged: OVS-DOCA, DMS, the management library, device emulation, SNAP
  and virtio-net, HBN, telemetry export (`collectx`), UROM and UCX, GPUNetIO.
- Without `hardware.docaOfed`, `mst start` has no `mst_pci` and `mst_pciconf`.
  Give the MFT commands a PCI address (`-d 03:00.0`) instead of a `/dev/mst`
  name.
- From OFED: the storage modules (NVMe, iSER, iSERT, SRP, NFS), which each need
  another DKMS package and nothing here uses; XPMEM, shared memory for MPI;
  virtiofs, for device emulation; `bf3_livefish`, for BlueField-3; and NVIDIA's
  start-up scripts, udev rules and `iproute2` with the `mlxdevm` command.
- `stedump` from MFT does not work because NVIDIA's package
  lacks the `stelib.so` it loads.
