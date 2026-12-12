# Generate boot.initrd.network.ssh.hostKeys when missing, so the initrd SSH
# unlock never depends on a hand-made key. The bootloader's
# append-initrd-secrets copies each key with `cp -a` under `bash -e`, so a
# missing key fails the install. Generate it in a pre-switch check, which runs
# before switch-to-configuration installs the bootloader (nixos-install
# included), and again from activation on every boot.
{ config, lib, pkgs, ... }:

let
  cfg = config.boot.initrd.network.ssh;
  keyType = path:
    let name = baseNameOf (toString path); in
    if lib.hasInfix "rsa" name then "rsa"
    else if lib.hasInfix "ecdsa" name then "ecdsa"
    else "ed25519";
  ensureKeys = lib.concatMapStrings (path:
    let p = lib.escapeShellArg (toString path); in ''
      if [ ! -e ${p} ]; then
        echo "initrd-ssh-host-keys: generating "${p} >&2
        dir="$(${pkgs.coreutils}/bin/dirname ${p})"
        ${pkgs.coreutils}/bin/mkdir -p "$dir"
        ${pkgs.coreutils}/bin/chmod 0700 "$dir"
        ${pkgs.openssh}/bin/ssh-keygen -q -t ${keyType path} -N "" \
          -C "initrd@${config.networking.hostName}" -f ${p}
      fi
    '') cfg.hostKeys;
in
{
  config = lib.mkIf (cfg.enable && cfg.hostKeys != [ ]) {
    system.preSwitchChecks.initrdSshHostKeys = ensureKeys;
    system.activationScripts.initrdSshHostKeys = {
      deps = [ "specialfs" ];
      text = ensureKeys;
    };
  };
}
