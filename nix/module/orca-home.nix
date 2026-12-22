# Headless Orca server for standalone home-manager hosts; the NixOS hosts use
# nixos/module/orca.nix. Pairing: `journalctl --user -u orca` prints the URL,
# which is as good as a password.
#
# Needs lingering (`loginctl enable-linger`) to run without a login. The server
# binds the Tailscale address alone and refuses public clients. The host's own
# firewall is out of reach here and has to allow the port; if firewalld does
# not, clients fail at once with close code 1006:
#   firewall-cmd [--permanent] --zone=public --add-rich-rule='rule family=ipv4 source address=100.64.0.0/10 port port=6768 protocol=tcp accept'
{ config, lib, pkgs, llmAgents, ... }:

let
  orca = llmAgents.${pkgs.stdenv.hostPlatform.system}.orca;
  port = 6768; # same as nixos/module/orca.nix

  serve = pkgs.writeShellScript "orca-serve" ''
    set -euo pipefail
    # A user unit cannot order itself after the system's tailscaled.
    ${pkgs.tailscale}/bin/tailscale wait --timeout=30s
    addr=$(${pkgs.tailscale}/bin/tailscale ip -4)
    exec ${orca}/bin/orca serve --port ${toString port} --bind "$addr" --pairing-address "$addr" --refuse-public
  '';
in
{
  home.packages = [ orca ];

  systemd.user.services.orca = {
    Unit.Description = "Orca headless runtime server";
    Install.WantedBy = [ "default.target" ];
    Service = {
      ExecStart = "${serve}";
      WorkingDirectory = "%h";
      # Agents and terminals run with the server's PATH, not the client's.
      Environment = "PATH=" + lib.concatStringsSep ":" [
        "${config.home.homeDirectory}/.local/bin"
        "${config.home.profileDirectory}/bin"
        "/nix/var/nix/profiles/default/bin"
        "/usr/local/bin"
        "/usr/bin"
        "/bin"
      ];
      Restart = "on-failure";
      RestartSec = 10;
    };
  };
}
