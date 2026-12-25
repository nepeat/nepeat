# bf2-ram-doca -- the RAM image with NVIDIA's DOCA userspace, on the kernel's
# own mlx5 driver. For looking at what DOCA sees on the card.
#
# It contains DOCA, MFT and NVIDIA's boot firmware, which must not be passed on.
# A builder may upload everything it builds to a binary cache from its
# post-build-hook, so turn that off. Run this on the builder itself, as root;
# with --store ssh-ng://... the option may not reach the builder.
#
#   nix build --option post-build-hook "" \
#     "path:$PWD#nixosConfigurations.bf2-ram-doca.config.system.build.docaBfb"
{ config, ... }:

{
  imports = [ ./ram.nix ];

  programs.doca.enable = true;

  # Its own file name, so that it is not mistaken for the plain image.
  system.build.docaBfb = config.system.build.bfb.override { name = "nixos-bf2-ram-doca"; };
}
