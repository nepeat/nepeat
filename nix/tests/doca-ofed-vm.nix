# Boots the bf2 kernel with hardware.docaOfed on and loads NVIDIA's modules.
# The VM has no ConnectX, so this shows that they load, find each other and
# unload, not that they drive the card.
{ nixpkgs, kernelPackages }:

let
  pkgs = import nixpkgs {
    system = "aarch64-linux";
    config.allowUnfree = true; # MFT, for mst
  };
in
pkgs.testers.runNixOSTest {
  name = "doca-ofed";

  nodes.machine = {
    imports = [
      ../nixos/module/doca.nix
      ../nixos/module/doca-ofed.nix
    ];
    system.stateVersion = "26.11";
    boot = { inherit kernelPackages; };
    hardware.docaOfed.enable = true;
    programs.doca = {
      enable = true;
      components = [ "mft" ];
    };
    environment.systemPackages = [ pkgs.rdma-core ];
    virtualisation = {
      memorySize = 2048;
      cores = 2;
    };
  };

  testScript = ''
    # In dependency order. The second list depends on the first.
    core = ["mlx_compat", "mlxfw", "mlxdevm", "ib_core", "ib_cm", "iw_cm", "rdma_cm"]
    modules = [
        "mlx5_core", "ib_uverbs", "mlx5_ib", "mlx5_dpll", "mlx5_fwctl",
        "mlx5-vfio-pci", "ib_ipoib", "ib_umad", "rdma_ucm",
    ]

    machine.wait_for_unit("multi-user.target")

    with subtest("NVIDIA's modules load as one set"):
        for module in modules:
            machine.succeed(f"modinfo -n {module} | grep /updates/mlnx-ofed/", f"modprobe {module}")
        for module in core + modules:
            name = module.replace("-", "_")
            taint = machine.succeed(f"cat /sys/module/{name}/taint")
            assert "O" in taint, f"{name} is not the out-of-tree module"
        machine.succeed("test -c /dev/infiniband/rdma_cm", "ls /sys/bus/pci/drivers/mlx5_core")
        machine.log(machine.succeed("lsmod; modinfo mlx5_core | grep -v alias"))

    with subtest("in-tree RDMA modules are gone, not empty stand-ins"):
        for module in ["siw", "rdma_rxe", "smc", "nvme-rdma", "mlx5_vdpa"]:
            machine.fail(f"modprobe {module}")

    with subtest("mst start loads its modules"):
        # The BlueField has no USB. With USB devices, mst replaces its PATH with
        # the one in NixOS's udev database and then finds no modprobe.
        machine.succeed("for usb in /sys/bus/usb/devices/usb*; do echo 1 > $(readlink -f $usb)/../remove; done")
        output = machine.succeed("mst start 2>&1")
        machine.log(output)
        for module in ["MST PCI module", "MST PCI configuration module"]:
            assert f"Loading {module} - Success" in output
        # Without a device mst start unloads them again.
        machine.succeed("modprobe mst_pci", "modprobe mst_pciconf")
        machine.log(machine.succeed("mst status 2>&1"))
        machine.succeed("mst stop 2>&1")
        machine.fail("test -d /sys/module/mst_pciconf")

    with subtest("modules unload cleanly"):
        for module in reversed(core + modules):
            machine.succeed(f"modprobe -r {module}")
        machine.fail("dmesg | grep -E 'BUG:|Oops|WARNING:|Unknown symbol|disagrees about'")
  '';
}
