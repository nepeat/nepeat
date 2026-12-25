# bf2-ram-gateway -- the bf2-ram system that also carries the PCIe host's traffic
# and serves it EC2 metadata. A separate image, because it puts the ConnectX in
# switchdev mode: take the host's interfaces down before booting it.
{ config, ... }:

{
  imports = [
    ./ram.nix
    ../../module/bf2-gateway
    ../../module/imds.nix
  ];

  services.bf2Gateway = {
    enable = true;
    # The card's firmware refuses the LAG that a bond of p0 and p1 needs.
    uplinkPorts = [ "p0" ];
  };

  services.imds = {
    enable = true;
    clientInterfaces = [ config.services.bf2Gateway.metadata.interface ];
  };
}
