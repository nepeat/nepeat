{ utils, ... }:

let
  luksName = "dell-root-luks";
  unlockUnit = "systemd-cryptsetup@${utils.escapeSystemdPath luksName}.service";
in
{
  # Let the recovery passphrase prompt finish before ZFS starts its import timer.
  boot.initrd.systemd.services.zfs-import-zroot = {
    requires = [ unlockUnit ];
    after = [ unlockUnit ];
  };

  disko.devices = {
    disk.disk1 = {
      device = "/dev/disk/by-id/nvme-Dell_ENT_NVMe_RT1_FIPS_RI_7.68TB_0CH6HFKGH0023N003U";
      type = "disk";
      content = {
        type = "gpt";
        partitions = {
          ESP = {
            label = "dell-root-esp";
            type = "EF00";
            size = "1G";
            content = {
              type = "filesystem";
              format = "vfat";
              mountpoint = "/boot";
              mountOptions = [ "umask=0077" ];
            };
          };
          luks = {
            label = luksName;
            type = "8309";
            size = "100%";
            content = {
              type = "luks";
              name = luksName;
              settings = {
                allowDiscards = true;
                crypttabExtraOpts = [
                  "tpm2-device=auto"
                  "x-initrd.attach"
                ];
              };
              content = {
                type = "zfs";
                pool = "zroot";
              };
            };
          };
        };
      };
    };

    zpool.zroot = {
      type = "zpool";
      options = {
        ashift = "12";
      };
      rootFsOptions = {
        acltype = "posixacl";
        atime = "off";
        compression = "zstd";
        mountpoint = "none";
        xattr = "sa";
        "com.sun:auto-snapshot" = "false";
      };
      datasets = {
        root = {
          type = "zfs_fs";
          mountpoint = "/";
          options.mountpoint = "legacy";
          # impermanence.nix rolls / back to this on every boot.
          postCreateHook = "zfs list -t snapshot -H -o name zroot/root@blank >/dev/null 2>&1 || zfs snapshot zroot/root@blank";
        };
        home = {
          type = "zfs_fs";
          mountpoint = "/home";
          options.mountpoint = "legacy";
        };
        persist = {
          type = "zfs_fs";
          mountpoint = "/persist";
          options.mountpoint = "legacy";
        };
        nix = {
          type = "zfs_fs";
          mountpoint = "/nix";
          options.mountpoint = "legacy";
        };
      };
    };
  };
}
