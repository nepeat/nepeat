# libyang 3.13.6, pinned for SONiC. nixpkgs-unstable moved to libyang 6.x
# (2026-12-20), whose C API changes break both sonic-swss-common and SONiC's
# libyang-python 3.1.0 (the cffi bindings are generated against libyang 3.x).
# The package definition matches nixpkgs' former libyang 3.13.6 package.
{
  stdenv,
  lib,
  fetchFromGitHub,
  cmake,
  pkg-config,
  pcre2,
  xxhash,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "libyang";
  version = "3.13.6";

  src = fetchFromGitHub {
    owner = "CESNET";
    repo = "libyang";
    rev = "v${finalAttrs.version}";
    hash = "sha256-rc/WdBCVZDwensqnVMrQXCPevLg0INidzN9Qwhqw2Mk=";
  };

  outputs = [ "out" "dev" ];

  nativeBuildInputs = [ cmake pkg-config ];
  buildInputs = [ xxhash ];
  propagatedBuildInputs = [ pcre2 ];

  cmakeFlags = [
    "-DCMAKE_INSTALL_LIBDIR=lib"
    "-DCMAKE_INSTALL_INCLUDEDIR=include"
  ];

  meta = {
    description = "YANG data modelling language parser and toolkit (3.x for SONiC)";
    homepage = "https://github.com/CESNET/libyang";
    license = lib.licenses.bsd3;
    platforms = lib.platforms.unix;
  };
})
