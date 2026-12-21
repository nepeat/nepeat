# bao with `login -method=ldap` put back.
#
# OpenBao 2.7 dropped the LDAP auth engine from its binary, and the CLI's login
# handler went with it. Our server still has auth/ldap, so this does that one
# login through the API and passes every other command straight to bao.
{ lib, writeShellApplication, symlinkJoin, openbao }:

let
  wrapper = writeShellApplication {
    name = "bao";
    text = ''
      real=${lib.getExe openbao}
    '' + builtins.readFile ./bao-ldap.sh;
  };
in
symlinkJoin {
  name = "openbao-ldap-${openbao.version}";
  # the first path wins, so the wrapper shadows bin/bao and completions stay
  paths = [ wrapper openbao ];
  meta.mainProgram = "bao";
}
