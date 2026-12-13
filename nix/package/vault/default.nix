# Where Vault/OpenBao lives, shared by the shell (base/home.nix), the provider
# key helper (package/agent-provider-key.nix) and the scripts.
#
# Since 2026-12-12 Vault runs as sea1-vault-0 (active) + sea420-vault-0
# (standby); the fmt2-vault-* nodes and the 10.65.67.27:8201 proxy are gone.
# Their certs are self-signed per node (SANs: <node>.generalprogramming.org,
# vault-proxy.catgirls.dev, the node's 10.3.x.24 IP), so clients pin them via
# VAULT_CACERT instead of trusting them system-wide. sea1's 10.3.2.24 is
# reachable over the tailnet subnet route; public DNS for
# vault-proxy.catgirls.dev still points at the old holepunch proxy.
{ writeText }:

{
  address = "https://10.3.2.24:8200";
  caBundle = writeText "vault-ca.pem" (builtins.readFile ./sea1-vault-0.pem + builtins.readFile ./sea420-vault-0.pem);
}
