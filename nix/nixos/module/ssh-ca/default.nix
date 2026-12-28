# Trust the Vault SSH client CA (`ssh-client-signer`), so that `vssh` from the
# generalprogramming megarepo can log in as root. Taken from its
# nix/modules/ssh-ca; importing this module turns it on for a host.
#
# The CA signs 30-minute certificates with the `admin` principal. Whoever can
# get one is root on the hosts that import this. Other users have no principals
# file, so their certificates are refused; ordinary key logins do not change.
#
# If the CA is rotated, export its public key again:
#   bao read -field=public_key ssh-client-signer/config/ca > client-ca.pub
{
  environment.etc = {
    "ssh/vault_ca.pub".source = ./client-ca.pub;
    # With a mode, /etc gets a copy instead of a link into /nix/store. sshd
    # refuses the link, because /nix/store is group-writable.
    "ssh/auth_principals/root" = {
      text = "admin\n";
      mode = "0444";
    };
  };

  # Not `extraConfig`: NixOS writes `AuthorizedPrincipalsFile none` from its
  # settings first, and sshd keeps the first value it reads for a keyword.
  services.openssh.settings = {
    TrustedUserCAKeys = "/etc/ssh/vault_ca.pub";
    AuthorizedPrincipalsFile = "/etc/ssh/auth_principals/%u";
  };
}
