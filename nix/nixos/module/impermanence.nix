{
  pkgs,
  lib,
  config,
  ...
}:
{
  options = {
    impermanence.enable = lib.mkEnableOption "impermanence";
    impermanence.extraPersistDirectories = lib.mkOption {
      type = lib.types.listOf (
        lib.types.submodule {
          options = {
            path = lib.mkOption {
              type = lib.types.path;
            };
            mode = lib.mkOption {
              type = lib.types.str;
            };
            owner = lib.mkOption {
              type = lib.types.str;
            };
            group = lib.mkOption {
              type = lib.types.str;
            };
          };
        }
      );
      default = [ ];
    };
  };

  config =
    let
      defaultImpermanenceDirs = [
        {
          path = /var/lib;
          mode = "0644";
          owner = "root";
          group = "root";
        }
        {
          path = /var/log;
          mode = "0644";
          owner = "root";
          group = "root";
        }
        {
          path = /root;
          mode = "0700";
          owner = "root";
          group = "root";
        }
      ];

      impermanenceDirs = defaultImpermanenceDirs ++ config.impermanence.extraPersistDirectories;

      toPersistPath =
        path: builtins.toString (lib.path.append /persist (lib.path.splitRoot path).subpath);
    in
    lib.mkIf config.impermanence.enable {
      services.openssh.hostKeys = [
        {
          path = "/persist/etc/ssh/ssh_host_ed25519_key";
          type = "ed25519";
        }
        {
          path = "/persist/etc/ssh/ssh_host_rsa_key";
          type = "rsa";
          bits = 4096;
        }
      ];

      systemd.tmpfiles.rules = lib.lists.flatten (
        [
          "L+ /persist/etc/machine-id -    -    -    -    /etc/machine-id"
          "d  /persist/etc/ssh        0644 root root"
        ]
        ++ (builtins.map (
          {
            path,
            mode,
            owner,
            group,
          }:
          [
            "d \"${toPersistPath path}\" ${mode} ${owner} ${group}"
          ]
        ) impermanenceDirs)
      );

      fileSystems = builtins.listToAttrs (
        builtins.map (
          { path, ... }:
          {
            name = "${builtins.toString path}";
            value = {
              device = "${toPersistPath path}";
              fsType = "none";
              options = [ "bind" ];
            };
          }
        ) impermanenceDirs
      );

      boot.initrd.systemd.services.zfs-rollback = {
        enable = true;
        after = [
          "zfs-import-zroot.service"
        ];
        wantedBy = [
          "initrd.target"
        ];
        before = [
          "sysroot.mount"
        ];
        unitConfig.DefaultDependencies = "no";
        serviceConfig.Type = "oneshot";
        # The pool may predate the blank snapshot (sea420-desktop's did; disko
        # had no hook for it, so / was never wiped). Then bootstrap once: keep
        # the old root as zroot/root-pre-blank for inspection and start from an
        # empty dataset, which is what every later rollback returns to.
        script = ''
          zfs=${config.boot.zfs.package}/bin/zfs
          if $zfs list -H -o name zroot/root@blank >/dev/null 2>&1; then
            $zfs rollback -r zroot/root@blank
            echo "zfs rollback complete"
          elif $zfs list -H -o name zroot/root-pre-blank >/dev/null 2>&1; then
            echo "zroot/root@blank is missing and zroot/root-pre-blank already exists; not touching root" >&2
            exit 1
          else
            echo "zroot/root@blank is missing: keeping the old root as zroot/root-pre-blank, creating an empty one"
            $zfs rename zroot/root zroot/root-pre-blank
            $zfs create -o mountpoint=legacy zroot/root
            $zfs snapshot zroot/root@blank
          fi
        '';
      };
    };
}
