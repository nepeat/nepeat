# NixOS modules exported by ai_re (flake: nixosModules.<name>; plain Nix:
# (import ./ai_re/nix).nixosModules.<name>). Layers, most to least reusable:
#   profiles/   policy with no hardware knowledge
#   platforms/  one SoC family (kernel, boot image format, console)
#   thermal/, monitoring/ ...  one function, shared by boards using the same part
#   boards/     one board = platform + functions + board deltas
{
  profile-appliance = ./profiles/appliance.nix;
  profile-rebuildable = ./profiles/rebuildable.nix;
  profile-systemd-minimal = ./profiles/systemd-minimal.nix;
  profile-netboot-root = ./profiles/netboot-root.nix;
  profile-trial-boot = ./profiles/trial-boot;   # one-shot trial boots with automatic revert (U-Boot standard boot)
  platform-qoriq-t2080 = ./platforms/qoriq-t2080.nix;
  platform-armada-7040 = ./platforms/armada-7040.nix;
  platform-iproc-helix4 = ./platforms/iproc-helix4.nix;   # Broadcom Helix4 (2x Cortex-A9 iProc), armv7l
  thermal-as7760-fan = ./thermal/as7760-fan.nix;
  thermal-dmc12-fan = ./thermal/dmc12-fan.nix;
  thermal-az3048up-fan = ./thermal/az3048up-fan.nix;   # MAX6639 + 2x TMP75 under fand
  switch-openbcm = ./switch/openbcm.nix;
  switch-sonic = ./switch/sonic;
  monitoring-node-exporter = ./monitoring/node-exporter.nix;
  board-as7760 = ./boards/as7760;
  board-as7760-sd-install = ./boards/as7760/sd-install.nix;
  board-as7760-sd-persist = ./boards/as7760/sd-persist.nix;
  board-as7772 = ./boards/as7772;   # AS7760 derivative (MACsec PHYs, TPM, SATA SSD)
  # Verbatim import of codeberg dma/dmc12-nixos; see boards/dmc12/README.md.
  board-dmc12 = ./boards/dmc12;
  board-as5114 = ./boards/as5114;
  board-az3048up = ./boards/az3048up;   # Delta/DNI 3048UP PoE switch (Helix4)
  board-dmc12-boot = ./boards/dmc12/boot.nix;   # the SSD boot loaders, without our disk image
}
