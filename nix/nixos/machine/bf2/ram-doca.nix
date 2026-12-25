# bf2-ram-doca -- the RAM image with NVIDIA's DOCA userspace, on the kernel's
# own mlx5 driver. For looking at what DOCA sees on the card.
#
#   nix build .#nixosConfigurations.bf2-ram-doca.config.system.build.docaBfb
#
# It contains DOCA and MFT, which must not be passed on: keep it out of binary
# caches, also those that a builder's post-build-hook fills.
{ config, ... }:

{
  imports = [ ./ram.nix ];

  programs.doca.enable = true;

  # Its own file name, so that it is not mistaken for the plain image.
  system.build.docaBfb = config.system.build.bfb.override { name = "nixos-bf2-ram-doca"; };
}
