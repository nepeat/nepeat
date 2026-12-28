# sea420-desktop -- the big AMD desktop. ZFS-on-LUKS root with impermanence,
# Plasma 6, gaming, and a couple of small network services for the lab.
#
# Moved here from the generalprogramming megarepo. Three of its old imports did
# not come with it: `dns` (netbox/ipa/consul-specific), `glances-tty` (needs
# the org's pinned glances package), and `gitops` (comin, driven off the
# megarepo's vars/machines.nix -- and it was already `enable = false`).
{
  inputs,
  pkgs,
  ...
}:

{
  system.stateVersion = "26.05";

  # This desktop uses Oh My Pi; the shared user module keeps OpenCode on the
  # other machines until they are migrated separately.
  disabledModules = [ ../../../module/opencode.nix ];
  programs.openviking.cliOnly = true;

  imports = [
    ../../module/impermanence.nix
    ../../module/nvidia.nix
    ../../module/erin.nix
    ../../module/orca.nix
    ../../module/ssh-ca
    ../../../module/omp.nix
    ../../../module/dsh

    ./hardware.nix
    ./boot.nix
    ./capy-dock.nix
    ./disko.nix
    ./nfs.nix
    ./tftp.nix
    inputs.totalblonder.nixosModules.default
    ./totalblonder-channels.nix
  ];

  services.capy-dock.enable = false;

  services.totalblonder.package = import ../../../package/totalblonder.nix {
    inherit (inputs) totalblonder;
  };

  networking = {
    domain = "generalprogramming.org";
    hostId = "30b7aad6";
    useDHCP = true;
  };

  # Impermanence wipes /etc every boot, so machine-id has to be pinned rather
  # than generated. This is the value the host has been running with since the
  # megarepo -- changing it would orphan its journal and any machine-id-scoped
  # state. The kernel param covers stage 1, before /etc exists.
  # A store symlink breaks systemd-machine-id-commit when a transient ID is
  # mounted over it. Copy the pinned ID into /etc as a regular file instead.
  environment.etc.machine-id = {
    text = "30b7aad6952aeda770f149286983149d\n";
    mode = "0444";
  };
  boot.kernelParams = [ "systemd.machine_id=30b7aad6952aeda770f149286983149d" ];

  boot = {
    kernelPackages = pkgs.linuxPackages_7_3;
    # Refuse to force-import a root pool that may still be active on another host.
    zfs.forceImportRoot = false;
    zfs.package = pkgs.zfs_2_4;
  };

  # Enable impermanence via /persist:
  impermanence.enable = true;
  # nfs.nix and tftp.nix serve trees from /srv, and totalblonder mounts its
  # media under it.
  impermanence.extraPersistDirectories = [
    {
      path = /srv;
      mode = "0755";
      owner = "root";
      group = "root";
    }
  ];
  fileSystems."/persist".neededForBoot = true;

  # Enable podman
  virtualisation = {
    containers.enable = true;
    podman = {
      enable = true;
      dockerCompat = true;
    };
    oci-containers.backend = "podman";
  };

  # Protect delivers animal alarms to the test and production Emma listeners.
  networking.firewall.extraCommands = ''
    iptables -w -A nixos-fw -i eno1 -s 10.60.20.103/32 -d 10.60.2.209/32 -p tcp --dport 8787:8788 -j nixos-fw-accept
    # They listen on every address, and Tailscale accepts tailnet traffic before nixos-fw sees it.
    iptables -w -t raw -D PREROUTING -i tailscale0 -p tcp --dport 8787:8788 -j DROP 2>/dev/null || true
    iptables -w -t raw -A PREROUTING -i tailscale0 -p tcp --dport 8787:8788 -j DROP
  '';
  networking.firewall.extraStopCommands = ''
    iptables -w -t raw -D PREROUTING -i tailscale0 -p tcp --dport 8787:8788 -j DROP 2>/dev/null || true
  '';

  # punch holes for ports we might play with
  networking.firewall.allowedTCPPorts = [
    8000
    8080
  ];

  environment.systemPackages = with pkgs; [
    # other useful tools
    gnumake
    ubootTools
    screen
    # useful dev tools
    devenv
    python315
    tcpdump
    # human interactions with podman
    podman
    # flexing
    fastfetch
    # KDE
    kdePackages.discover # Optional: Install if you use Flatpak or fwupd firmware update sevice
    kdePackages.kcalc # Calculator
    kdePackages.kcharselect # Tool to select and copy special characters from all installed fonts
    kdePackages.kclock # Clock app
    kdePackages.kcolorchooser # A small utility to select a color
    kdePackages.kolourpaint # Easy-to-use paint program
    kdePackages.ksystemlog # KDE SystemLog Application
    kdePackages.sddm-kcm # Configuration module for SDDM
    kdiff3 # Compares and merges 2 or 3 files or directories
    kdePackages.isoimagewriter # Optional: Program to write hybrid ISO files onto USB disks
    kdePackages.partitionmanager # Optional: Manage the disk devices, partitions and file systems on your computer
    # Non-KDE graphical packages
    hardinfo2 # System information and benchmarks for Linux systems
    vlc # Cross-platform media player and streaming server
    wayland-utils # Wayland utilities
    wl-clipboard # Command-line copy/paste utilities for Wayland
    chromium
    gamescope-wsi
    steam-run
  ];

  programs.firefox.enable = true;

  # Desktop
  services.desktopManager.plasma6.enable = true;

  # Default display manager for Plasma
  services.displayManager.sddm = {
    enable = true;
    # To use Wayland (Experimental for SDDM)
    wayland.enable = true;
  };

  # Audio
  security.rtkit.enable = true;
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    alsa.support32Bit = true;
    pulse.enable = true;
    systemWide = true;
  };

  # Gaming
  programs.steam = {
    enable = true;
    remotePlay.openFirewall = true; # Open ports in the firewall for Steam Remote Play
    dedicatedServer.openFirewall = true; # Open ports for Source Dedicated Server hosting
  };

  programs.gamescope = {
    enable = true;
    capSysNice = true;
  };

  programs.gamemode.enable = true;

  # Users
  users.users.meow = {
    isNormalUser = true;
    extraGroups = [
      "wheel"
      "networkmanager"
      "video"
      "audio"
      "pipewire"
    ];
    hashedPasswordFile = "/persist/passwords/meow";
  };

  # / is rolled back every boot, so a password set with passwd would not
  # survive; keep root's hash beside meow's.
  users.users.root.hashedPasswordFile = "/persist/passwords/root";

  # Disable auto sleep
  systemd.sleep.settings.Sleep = {
    AllowSuspend = "no";
    AllowHibernation = "no";
    AllowHybridSleep = "no";
    AllowSuspendThenHibernate = "no";
  };

  # Enable tailscale for this host only
  services.tailscale = {
    enable = true;
    useRoutingFeatures = "server";
  };

  # Fleet build server: native x86 plus aarch64/ppc64/ppc64le via binfmt,
  # served to other hosts as nix-ssh (see nixos/module/remote-builder-host.nix).
  nix.remoteBuilderHost.enable = true;

  # Hard-link identical store files as they're written. The store here has lots
  # of near-duplicate trees (source snapshots, toolchains); this dedupes them
  # continuously instead of needing a manual `nix-store --optimise`.
  nix.settings.auto-optimise-store = true;

  # Before zram was enabled, the default (32 jobs x 32 cores each) OOM'd the host on
  # 2026-11-15 compiling SONiC's C++ (orchagent). Parallel jobs are what run it
  # out of memory, so cap those; each job may use every thread (owner, later
  # the same day: cores back to 0 = all, max-jobs stays 4).
  nix.settings.max-jobs = 4;
  nix.settings.cores = 0;
}
