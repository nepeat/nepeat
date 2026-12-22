# ociauthd, plus an `oci` that runs the real CLI with its short-lived logins.
{ lib, buildGoModule, makeWrapper, oci-cli }:

buildGoModule {
  pname = "ociauthd";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [ ./go.mod (lib.fileset.fileFilter (f: f.hasExt "go") ./.) ];
  };
  vendorHash = null; # standard library only

  nativeBuildInputs = [ makeWrapper ];
  nativeCheckInputs = [ oci-cli ]; # one test signs with the real CLI

  postInstall = ''
    wrapProgram $out/bin/ociauthd --set-default OCIAUTHD_REAL_OCI ${oci-cli}/bin/oci
    makeWrapper $out/bin/ociauthd $out/bin/oci --add-flags oci
  '';

  meta.mainProgram = "ociauthd";
}
