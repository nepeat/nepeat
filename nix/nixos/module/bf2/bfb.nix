# Assemble a BlueField boot stream (BFB) that boots a kernel and initrd straight
# from RShim, without touching the eMMC.
#
# The ATF/UEFI images come unchanged from NVIDIA's signed default.bfb (the chip
# only accepts those); only the boot entry, kernel and initramfs are ours.
# default.bfb has no UEFI capsule, so the stream carries no firmware update for
# the eMMC boot partitions.
#
# NVIDIA's blobs are fetched, never committed. Do not publish the output.
{
  lib,
  runCommand,
  fetchurl,
  bfscripts,
  dpkg,
  xz,

  name,
  kernelImage,
  initrd,
  cmdline,
}:

let
  # Keep in step with the ATF/UEFI version on the card (4.17.1).
  bootimages = fetchurl {
    url = "https://linux.mellanox.com/public/repo/doca/3.6.1/ubuntu22.04/arm64-dpu/mlxbf-bootimages-signed_4.17.1-14174_arm64.deb";
    hash = "sha256-6W5/dGuAyIH6zL+kWUJCJ93ag1tLow8Qr9TZf2jRCKQ=";
  };
in
runCommand "${name}.bfb"
  {
    nativeBuildInputs = [
      bfscripts
      dpkg
      xz
    ];
    # UEFI's RShim boot device; "initramfs" is the name it gives image 63.
    bootPath = "VenHw(F019E406-8C9C-11E5-8797-001ACA00BFC4)/Image";
    bootDesc = "Linux from rshim";
    bootArgs = "initrd=initramfs ${cmdline}";
    allowSubstitutes = false;
    preferLocalBuild = true;
    meta.license = lib.licenses.unfree;
  }
  ''
    dpkg-deb -x ${bootimages} bootimages

    # This UEFI unpacks "LZMA alone" kernels, as in NVIDIA's own images, but only
    # with the unpacked size in the header (8 bytes, little-endian, at offset 5).
    # xz always writes "unknown" there.
    xz --format=lzma --stdout ${kernelImage} > Image
    size=$(printf '%016x' "$(stat -Lc %s ${kernelImage})")
    for i in 14 12 10 8 6 4 2 0; do
      printf "\\x''${size:$i:2}"
    done | dd of=Image bs=1 seek=5 conv=notrunc status=none
    xz --format=lzma --decompress --stdout Image | cmp - ${kernelImage}
    printf '%s' "$bootPath" > boot-path
    printf '%s' "$bootDesc" > boot-desc
    printf '%s' "$bootArgs" > boot-args

    # BlueField-2 reads version 0 of the boot arguments. Version 2 is for
    # BlueField-3, replaced only so that default.bfb's eMMC root= is gone.
    mlx-mkbfb \
      --image Image \
      --initramfs ${initrd} \
      --boot-path boot-path \
      --boot-desc boot-desc \
      --boot-args-v0 boot-args \
      --boot-args-v2 boot-args \
      bootimages/lib/firmware/mellanox/boot/default.bfb $out

    mlx-mkbfb -c $out
    mlx-mkbfb -d $out | tee listing
    if grep -qi capsule listing; then
      echo "refusing to build: the BFB contains a UEFI capsule" >&2
      exit 1
    fi
  ''
