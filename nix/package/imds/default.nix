# erin cloud 2's instance metadata service: EC2's IMDS, with Oracle Cloud's paths
# answered in Oracle's own format. See nixos/module/imds.nix.
{ lib, buildGoModule }:

buildGoModule {
  pname = "imds";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [ ./go.mod (lib.fileset.fileFilter (f: f.hasExt "go") ./.) ];
  };
  vendorHash = null; # standard library only

  meta.mainProgram = "imds";
}
