# Builds a minimal NixOS system with every programs.doca component, checks
# that each program and library finds its dependencies, and starts the DOCA
# tools. No NIC is touched: the Nix sandbox has none. The MFT commands need
# user namespaces, so only their presence is checked here.
{ nixpkgs }:

let
  system = "aarch64-linux";
  pkgs = import nixpkgs {
    inherit system;
    config.allowUnfree = true;
  };
  doca = pkgs.callPackage ../package/doca { };

  evalWith =
    settings:
    (nixpkgs.lib.nixosSystem {
      modules = [
        ../nixos/module/doca.nix
        {
          nixpkgs.pkgs = pkgs;
          boot.loader.grub.enable = false;
          fileSystems."/" = {
            device = "none";
            fsType = "tmpfs";
          };
          system.stateVersion = "26.11";
          programs.doca = settings;
        }
      ];
    }).config;

  enabled = evalWith { enable = true; };
  toolsOnly = evalWith {
    enable = true;
    components = [ "tools" ];
  };
  disabled = evalWith { };
in
pkgs.runCommand "doca-check"
  {
    nativeBuildInputs = [ pkgs.glibc.bin ];
    # Turning DOCA on must not add a service.
    addedUnits = toString (
      nixpkgs.lib.subtractLists (nixpkgs.lib.attrNames disabled.systemd.units) (
        nixpkgs.lib.attrNames enabled.systemd.units
      )
    );
  }
  ''
    fail() { echo "$1" >&2; exit 1; }

    [ -z "$addedUnits" ] || fail "programs.doca added units: $addedUnits"

    sw=${enabled.system.path}/bin
    for tool in doca_bench doca_caps doca_comm_channel_admin doca_flow_tune doca_socket_relay; do
      $sw/$tool --version > version || fail "$tool does not start"
      grep -qF 3.6.1007 version || fail "$tool reports another version"
    done
    for tool in flint mlxconfig mlxfwreset mlxlink mst; do
      [ -x $sw/$tool ] || fail "$tool is not installed"
    done

    [ -x ${toolsOnly.system.path}/bin/doca_caps ] || fail "tools component is missing doca_caps"
    for tool in doca_flow_tune mlxconfig; do
      [ ! -e ${toolsOnly.system.path}/bin/$tool ] || fail "tools component also installs $tool"
    done
    [ ! -e ${disabled.system.path}/bin/doca_caps ] || fail "DOCA is installed while disabled"

    # doca_caps loads the libraries by name, so ldd cannot see these.
    $sw/doca_caps --list-libs > libs
    for lib in comch compress dma eth flow rdma sha telemetry verbs; do
      grep -qE "^\s*$lib\s+installed" libs || fail "doca_caps cannot load $lib"
    done

    for elf in ${doca.sdk}/lib/*.so.* ${doca.dpdk-bridge}/lib/*.so.* ${doca.tools}/bin/* ${doca.flow-tune}/bin/.*-wrapped; do
      # Missing symbol versions are reported on stderr.
      ldd $elf > deps 2>&1 || true
      ! grep "not found" deps || fail "$elf has missing libraries"
    done

    touch $out
  ''
