# cisco quad camera and room kit boot firmware

[inventory.tsv](inventory.tsv) traces 91 extracted files to their source packages. each row gives the member, byte length and SHA-256. offsets are decimal and relative to the start of the source PKG, including for members of a nested boot.pkg. for compressed SquashFS, the container column gives the filesystem offset and the member column gives its internal path. run `sha256sum -c SHA256SUMS` from this directory to verify the copies.

## quad camera · pyramid

| artifact from 27.0.1.3 | contents | comparison with 11.27.1.8 |
| --- | --- | --- |
| [u-boot-dtb.bin](quad-camera/27.0.1.3/u-boot-dtb.bin) | 146,568 bytes. board banner `BOARD : Cisco Pyramid Camera`. version `U-Boot 2014.10-00002-g83ee141 (Sep 19 2019 - 07:59:40)`. | identical |
| [preloader.img](quad-camera/27.0.1.3/preloader.img) | 1,048,576 bytes. multiple U-Boot SPL banners for `2014.10-00006-g6d3ed90`, dated january 3, 2019. | identical |
| [s01826fpgaconfig.rbf](quad-camera/27.0.1.3/s01826fpgaconfig.rbf) | 32,116,044-byte FPGA configuration image | same size, different contents |
| [S01830.bin.wrapper](quad-camera/27.0.1.3/S01830.bin.wrapper) and [S01830_boot.bin.wrapper](quad-camera/27.0.1.3/S01830_boot.bin.wrapper) | the main image contains pyramid board identification and hardware-monitor diagnostics. exact controller part number remains unverified. | both identical |
| [dtb.bin](quad-camera/27.0.1.3/dtb.bin) and [kernel](quad-camera/27.0.1.3/kernel) | linux device tree and kernel | both changed |

the banners identify the distributed binaries. a boot log from a physical camera would establish its installed version.

## original room kit · hopen

the [11.27.1.8 boot directory](room-kit/11.27.1.8/boot) contains NVIDIA CBoot, TegraBoot (nvtboot and nvtboot_cpu), BPMP firmware, trusted OS, boot configuration tables, warmboot images, kernel and initramfs. cisco’s device-tree manifest names hopen PCB revisions C, G and I. its FPGA manifest maps board 73-100737 revision D onward to the s01825 FPGA image. the [filesystem firmware](room-kit/11.27.1.8/rootfs/lib/firmware) includes Tegra video, GPU and USB microcode, ADSP firmware, Hopen radio data, and split s01825 FPGA images. [NVIDIA TX1 boot flow](https://docs.nvidia.com/jetson/archives/l4t-archived/l4t-3275/Tegra%20Linux%20Driver%20Package%20Development%20Guide/bootflow_tx1.html)

the [older archive extracts](room-kit/ce9.7.0-archive) include separate boot components from sunrise.pkg and the companion sunrise-swloadboot.pkg. CE9.7.0 is the version read from sunrise.pkg. the companion includes the [sunrise partition map](room-kit/ce9.7.0-archive/swloadboot/sunrise_partitions.xml). all three inspected room kit boot-component tables list CBoot. none lists a standalone U-Boot image. the source ZIP has SHA-256 `de5c2226126d1139fe50aab5b04598ffa472c4ede6467d5d5775b8c0773edcf2`. [original cisco archive](https://binaries.webex.com/SparkboardProductionLatest/20190306120002/upgrade.zip)

## boot ROM

no identifiable dump of either SoC’s on-chip boot ROM turned up in the inspected packages. intel documents the arria 10 ROM inside the hard processor system, where it locates the next boot stage. nvidia describes the TX1 ROM as hard-wired into the processor. the camera SPL and room kit TegraBoot are the early software stages recovered here. [intel arria 10 HPS manual, appendix A](https://www.intel.com/programmable/technical-pdfs/683711.pdf) · [NVIDIA TX1 boot flow](https://docs.nvidia.com/jetson/archives/l4t-archived/l4t-3275/Tegra%20Linux%20Driver%20Package%20Development%20Guide/bootflow_tx1.html)
