# A smaller kernel for the BlueField-2: the stock nixpkgs one minus hardware the
# card cannot have. Whole subsystems go, not single drivers, so the list
# survives kernel updates.
#
# It only takes hardware away. Networking, bridging, tc, netfilter, RDMA,
# containers, filesystems, NVMe, virtio and basic USB stay as nixpkgs has them.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.hardware.bluefield2;

  cut = [
    # Display, sound, cameras
    "DRM"
    "DRM_ACCEL"
    "FB"
    "BACKLIGHT_CLASS_DEVICE"
    "AUXDISPLAY"
    "ACCESSIBILITY"
    "SOUND"
    "SOUNDWIRE"
    "MEDIA_SUPPORT"
    "RC_CORE"

    # Radios
    "WLAN"
    "CFG80211"
    "MAC80211"
    "WWAN"
    "BT"
    "NFC"
    "IEEE802154"
    "GNSS"

    # Input devices other than keyboards
    "INPUT_JOYSTICK"
    "INPUT_MOUSE"
    "INPUT_TABLET"
    "INPUT_TOUCHSCREEN"
    "INPUT_MISC"

    # Buses and device classes the card does not have
    "SPI"
    "MTD"
    "IIO"
    "CAN"
    "W1"
    "FIREWIRE"
    "PCCARD"
    "PARPORT"
    "COMEDI"
    "GREYBUS"
    "HSI"
    "SLIMBUS"
    "RAPIDIO"
    "MOST"
    "MEMSTICK"
    "REMOTEPROC"
    "RPMSG"
    "NTB"
    "FPGA"
    "FSI"
    "GPIB"
    "MHI_BUS"
    "PMBUS"
    "CXL_BUS"
    "USB4"
    "TYPEC"
    "USB_GADGET"
    "STAGING"
    "CHROME_PLATFORMS"
    "SURFACE_PLATFORMS"

    # Disk controllers; eMMC, NVMe and USB storage do not need these
    "ATA"
    "FUSION"
    "SCSI_LOWLEVEL"

    # Hypervisors it is not a guest of
    "XEN"
    "HYPERV"

    # Networks and cluster filesystems nothing here speaks
    "ATM"
    "X25"
    "WAN"
    "ARCNET"
    "6LOWPAN"
    "TIPC"
    "BATMAN_ADV"
    "AFS_FS"
    "GFS2_FS"
    "OCFS2_FS"
    "DLM"

    # Mellanox hardware that is not this ConnectX
    "MLX4_CORE"
    "MLXSW_CORE"

    # These would select a cut subsystem back in
    "MLX4_EN"
    "MLX4_INFINIBAND"
    "RPMSG_QCOM_GLINK"
    "RPMSG_QCOM_GLINK_RPM"
    "RPMSG_VIRTIO"
    "CDX_BUS"
    "INFINIBAND_OCRDMA"
    "BATTERY_DS2780"
    "BATTERY_DS2781"
    "USB_APPLEDISPLAY"
  ]
  ++ map (v: "NET_VENDOR_${v}") otherNics
  ++ map (a: "ARCH_${a}") otherSocs;

  # Every NET_VENDOR_* in 7.3 except MELLANOX. This also removes the RDMA
  # drivers that sit on top of these NICs.
  otherNics = lib.splitString " " (
    lib.concatStringsSep " " [
      "3COM 8390 ACTIONS ADAPTEC ADI AGERE AIROHA ALACRITECH ALIBABA ALLWINNER AMAZON AMD"
      "APPLE AQUANTIA ARC ASIX ATHEROS BROADCOM BROCADE CADENCE CAVIUM CHELSIO CIRRUS CISCO"
      "CORTINA DAVICOM DEC DLINK EMULEX ENGLEDER EZCHIP FARADAY FREESCALE FUNGIBLE GOOGLE"
      "HISILICON HUAWEI I825XX IBM INTEL LITEX MARVELL MEDIATEK META MICREL MICROCHIP"
      "MICROSEMI MICROSOFT MOXART MUCSE MYRI NATSEMI NETRONOME NI NVIDIA OKI PASEMI"
      "PENSANDO QLOGIC QUALCOMM RDC REALTEK RENESAS ROCKER SAMSUNG SEEQ SGI SILAN SIS SMSC"
      "SOCIONEXT SOLARFLARE SPACEMIT STMICRO SUN SUNPLUS SYNOPSYS TEHUTI TI TOSHIBA TUNDRA"
      "VERTEXCOM VIA WANGXUN WIZNET XILINX XIRCOM XSCALE ZTE"
    ]
  );

  # Every platform in arch/arm64/Kconfig.platforms as of 7.3. BlueField is not
  # one of them: its drivers depend on MELLANOX_PLATFORM and ACPI.
  otherSocs = lib.splitString " " (
    lib.concatStringsSep " " [
      "ACTIONS AIROHA SUNXI ALPINE APPLE ARTPEC ASPEED AXIADO BCM BCM2835 BCM_IPROC BCMBCA"
      "BRCMSTB BERLIN BITMAIN BLAIZE BST CIX EXYNOS K3 LG1K HISI KEEMBAY MEDIATEK MESON"
      "MICROCHIP LAN969X SPARX5 MMP MVEBU NXP LAYERSCAPE MXC S32 MA35 NPCM PENSANDO QCOM"
      "REALTEK RENESAS ROCKCHIP SEATTLE INTEL_SOCFPGA SOPHGO STM32 SYNQUACER TEGRA"
      "TESLA_FSD SPRD THUNDER THUNDER2 UNIPHIER VEXPRESS VISCONTI XGENE ZYNQMP"
    ]
  );

  # What the card, this configuration and the modules built on it need. An
  # option can disappear as a side effect of a cut or a rename upstream, and
  # nixpkgs' own config check is off below, so check the generated config.
  keep = [
    # The SoC: console, management ports, eMMC, sensors
    "MELLANOX_PLATFORM"
    "MLXBF_TMFIFO"
    "MLXBF_BOOTCTL"
    "MLXBF_PMC"
    "MLXBF_GIGE"
    "MICREL_PHY"
    "I2C_MLXBF"
    "GPIO_MLXBF2"
    "POWER_MLXBF"
    "EDAC_BLUEFIELD"
    "MMC_DW_BLUEFIELD"
    "MMC_BLOCK"
    "VIRTIO_CONSOLE"
    "VIRTIO_NET"
    "SERIAL_AMBA_PL011_CONSOLE"
    "ARM_SBSA_WATCHDOG"
    "RTC_DRV_EFI"
    "IPMB_DEVICE_INTERFACE"
    "IPMI_DEVICE_INTERFACE"

    # ConnectX, RDMA and firmware access (DOCA, OFED, mstflint)
    "MLX5_CORE"
    "MLX5_CORE_EN"
    "MLX5_ESWITCH"
    "MLX5_BRIDGE"
    "MLX5_CLS_ACT"
    "MLX5_INFINIBAND"
    "INFINIBAND_USER_ACCESS"
    "INFINIBAND_USER_MAD"
    "INFINIBAND_IPOIB"
    "FWCTL"
    "FWCTL_MLX5"
    "VFIO_PCI"
    "INFINIBAND_ADDR_TRANS"
    "AUXILIARY_BUS"
    "NET_SWITCHDEV"
    "DCB"
    "DPLL"
    "PSAMPLE"
    "MACSEC"
    "TLS_DEVICE"
    "XFRM_OFFLOAD"
    "INET_ESP_OFFLOAD"
    "INET6_ESP_OFFLOAD"
    "NF_FLOW_TABLE"
    "NET_ACT_CT"
    "NET_CLS_ACT"
    "CONFIGFS_FS"

    # Switching and filtering, bf2-gateway included
    "BRIDGE"
    "BRIDGE_VLAN_FILTERING"
    "VLAN_8021Q"
    "BONDING"
    "VETH"
    "DUMMY"
    "VXLAN"
    "WIREGUARD"
    "TUN"
    "OPENVSWITCH"
    "NET_SCH_INGRESS"
    "NET_SCH_FQ_CODEL"
    "NET_CLS_FLOWER"
    "NET_CLS_U32"
    "NET_CLS_MATCHALL"
    "NET_ACT_GACT"
    "NET_ACT_MIRRED"
    "NET_ACT_SKBMOD"
    "NET_ACT_PEDIT"
    "NF_TABLES"
    "NF_CONNTRACK"
    "NF_NAT"
    "PACKET"

    # Storage, containers, USB
    "EXT4_FS"
    "VFAT_FS"
    "SQUASHFS"
    "OVERLAY_FS"
    "BLK_DEV_LOOP"
    "BLK_DEV_DM"
    "BLK_DEV_NVME"
    "BLK_DEV_SD"
    "USB_XHCI_PCI"
    "USB_STORAGE"
    "USB_HID"
    "KEYBOARD_ATKBD"
    "MEMCG"
    "CGROUP_BPF"
    "DEBUG_INFO_BTF"
    "EFIVAR_FS"
  ];

  kernelConfig = config.boot.kernelPackages.kernel.configfile;
in
{
  options.hardware.bluefield2.trimKernel = lib.mkEnableOption ''
    a kernel without the hardware support a BlueField-2 cannot use
  '';

  config = lib.mkIf cfg.trimKernel {
    # nixpkgs sets suboptions of the subsystems cut here and otherwise fails on
    # each of them as unused.
    boot.kernelPackages = lib.mkForce (
      pkgs.linuxPackagesFor (pkgs.linuxPackages_latest.kernel.override { ignoreConfigErrors = true; })
    );
    boot.kernelPatches = [
      {
        name = "bluefield2-trim";
        patch = null;
        structuredExtraConfig =
          lib.genAttrs cut (_: lib.mkForce lib.kernel.no)
          // {
            FWCTL = lib.kernel.module;
            FWCTL_MLX5 = lib.kernel.module;
          };
      }
    ];

    # The default list names SATA drivers that no longer exist.
    boot.initrd.includeDefaultModules = false;
    boot.initrd.kernelModules = [ "dm_mod" ];
    boot.initrd.availableKernelModules = [
      "nvme"
      "sd_mod"
      "xhci_pci"
      "usbhid"
      "hid_generic"
    ];

    system.checks = [
      (pkgs.runCommand "bluefield2-kernel-config-check" { } ''
        status=0
        for o in ${toString keep}; do
          grep -qE "^CONFIG_$o=[ym]$" ${kernelConfig} || { echo "missing: $o"; status=1; }
        done
        for o in ${toString cut}; do
          ! grep -qE "^CONFIG_$o=[ym]$" ${kernelConfig} || { echo "still set: $o"; status=1; }
        done
        [ $status = 0 ] && touch $out
      '')
    ];
  };
}
