# SONiC's switch-state stack as plain Nix packages (plan and status:
# ai_re/devices/sonic-nixos/PROGRESS.md). Upstream is the source of truth;
# sources.json is the ONLY place a SONiC revision appears (submodule SHAs of
# the pinned sonic-buildimage tree).
#   import ./sonic { inherit pkgs; }   # pkgs may be a cross package set
{ pkgs }:
let
  inherit (pkgs) lib;
  pins = lib.importJSON ./sources.json;
  fetch = name: pkgs.fetchFromGitHub {
    inherit (pins.${name}) owner repo rev hash;
    fetchSubmodules = pins.${name}.fetchSubmodules or false;
  };
  # SONiC expects libyang 3.x; nixpkgs-unstable's 6.x breaks swss-common and
  # SONiC's libyang-python bindings.
  libyang = pkgs.callPackage ./libyang.nix { };
  self = {
    sources = lib.mapAttrs (name: _: fetch name) pins;
    version = name: "0-${lib.substring 0 7 pins.${name}.rev}";

    # SONiC patches libnl 3.7 for RTA_NH_ID (src/libnl3/patch/0003). nixpkgs'
    # libnl (>= 3.10) has that upstream, spelled rtnl_route_{get,set}_nhid;
    # consumers alias the SONiC spelling instead of us forking libnl.
    libnl-sonic = pkgs.libnl;
    nhIdAlias = "-Drtnl_route_get_nh_id=rtnl_route_get_nhid -Drtnl_route_set_nh_id=rtnl_route_set_nhid";
    inherit libyang;
    swss-common = pkgs.callPackage ./swss-common { sonic = self; inherit libyang; };
    sairedis = pkgs.callPackage ./sairedis { sonic = self; };
    # libteam 1.31 + SONiC's teamd patches (nixpkgs has no libteam).
    libteam = pkgs.callPackage ./libteam { sonic = self; };
    dash-api = pkgs.callPackage ./dash-api { sonic = self; };
    swss = pkgs.callPackage ./swss { sonic = self; };
    # syncd linked against a vendor libsai instead of the virtual SAI, e.g.
    #   sairedis-openbcm (pkgs.callPackage ../sai-openbcm { sonic = self; libsdk = ...; })
    sairedis-openbcm = libsai: pkgs.callPackage ./sairedis { sonic = self; inherit libsai; };
    # Python side: sonic-py-common, sonic-cfggen, YANG models + validator,
    # sonic-utilities (show/config). See ./python/default.nix.
    python = pkgs.callPackage ./python { sonic = self; inherit libyang; };
    routing = import ./routing { inherit pkgs; sonic = self; };   # FRR + bgpcfgd (./routing/default.nix)
    platform = pkgs.callPackage ./platform { sonic = self; };      # pmon daemons, platform CLI, LLDP (./platform/default.nix)
    metrics = pkgs.callPackage ./metrics { };                      # sonic_* textfile producer (./metrics/default.nix)
    sflow = pkgs.callPackage ./sflow { sonic = self; };            # hsflowd, sflowtool, port_index_mapper (./sflow/default.nix)
    wpa-supplicant = pkgs.callPackage ./wpa-supplicant { sonic = self; };   # MKA for MACsec: wpa_supplicant -D macsec_sonic, wpa_cli
  };
in self
