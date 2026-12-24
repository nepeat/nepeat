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

The module starts no service, loads no kernel module and changes no NIC
setting.

**These commands can write firmware, fuses or NIC settings when you run them:**
`flint`, `mlxburn`, `mlxfwmanager`, `mlxconfig`, `mlxfwreset`, `mlxprivhost`,
`mlxreg`, `mcra`, `mlxdpa`, `efuse`, `mlxcables`, `mlxlink` (with port options).

To compile against DOCA, put `doca-sdk` and `doca-dpdk-bridge` in
`buildInputs`; their `dev` outputs have the headers and pkg-config files. Only
shared libraries are packaged.

## Licenses

DOCA and MFT are proprietary, so every package here is marked unfree.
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
- Kernel modules. DOCA is meant to use the mainline `mlx5` driver here. `mst
  start` wants NVIDIA's `mst_pci` and `mst_pciconf`, so without them give the
  MFT commands a PCI address (`-d 03:00.0`) instead of a `/dev/mst` name.
- `stedump` from MFT does not work because NVIDIA's package
  lacks the `stelib.so` it loads.
