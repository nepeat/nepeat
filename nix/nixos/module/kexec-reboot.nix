# `kexec_reboot`: reboot into the system profile's kernel without going back
# through firmware + the boot loader. Loads kernel/initrd/kernel-params from
# /nix/var/nix/profiles/system (what the next cold boot would pick, so a fresh
# `nixos-rebuild boot` kernel takes effect) or from a system path given as $1,
# then hands off to `systemctl kexec` for a clean shutdown of services.
#
# $system/initrd carries no boot.initrd.secrets: the bootloader appends them
# when it copies the initrd to the ESP. A kexec of the bare initrd boots
# without them (on 2026-12-12 sea420-desktop's initrd sshd lost its host key
# this way), so append them to a private copy first, like the bootloader.
{ pkgs, ... }:

let
  kexecReboot = pkgs.writeShellApplication {
    name = "kexec_reboot";
    runtimeInputs = [
      pkgs.kexec-tools
      pkgs.coreutils
    ];
    text = ''
      if [ "$(id -u)" -ne 0 ]; then
        exec /run/wrappers/bin/sudo "$0" "$@"
      fi

      system=$(readlink -f "''${1:-/nix/var/nix/profiles/system}")
      for f in kernel initrd kernel-params init; do
        if [ ! -e "$system/$f" ]; then
          echo "kexec_reboot: $system/$f missing; not a NixOS system?" >&2
          exit 1
        fi
      done

      initrd="$system/initrd"
      if [ -x "$system/append-initrd-secrets" ]; then
        tmp=$(mktemp -d /run/kexec-reboot.XXXXXX)
        trap 'rm -rf "$tmp"' EXIT
        install -m 0600 "$system/initrd" "$tmp/initrd"
        "$system/append-initrd-secrets" "$tmp/initrd"
        initrd="$tmp/initrd"
      fi

      params="init=$system/init $(cat "$system/kernel-params")"
      echo "kexec_reboot: $system"
      echo "  cmdline: $params"

      # kexec_file_load first: it's the one that still works under lockdown /
      # secure boot. Old-style kexec_load covers kernels without KEXEC_FILE.
      kexec --unload 2>/dev/null || true
      if ! kexec --kexec-file-syscall --load "$system/kernel" \
          --initrd="$initrd" --append="$params" 2>/dev/null; then
        kexec --load "$system/kernel" --initrd="$initrd" --append="$params"
      fi

      # The kernel keeps its own copy of the loaded initrd; drop ours.
      rm -rf "''${tmp:-}"
      trap - EXIT
      exec systemctl kexec
    '';
  };
in
{
  environment.systemPackages = [ kexecReboot ];
}
