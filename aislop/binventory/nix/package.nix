{
  lib,
  stdenvNoCC,
  makeWrapper,
  esbuild,
  fetchurl,
  nodejs-slim_24,
}:
let
  jose = fetchurl {
    url = "https://registry.npmjs.org/jose/-/jose-6.3.1.tgz";
    hash = "sha512-mk93iX+xGxYGLrE4ClUZQ7ejfBIr6BO8ZZJ0/sFHlMAA1lJJRkVTN1eOOf+OWHvX6d0yEAixxyPOE7P6oZhOEg==";
  };
  uqr = fetchurl {
    url = "https://registry.npmjs.org/uqr/-/uqr-0.1.3.tgz";
    hash = "sha512-0rjE8iEJe4YmT9TOhwsZtqCMRLc5DXZUI2UEYUUg63ikBkqqE5EYWaI0etFe/5KUcmcYwLih2RND1kq+hrUJXA==";
  };
in
stdenvNoCC.mkDerivation {
  pname = "binventory-printer";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../src/daemon
      ../src/shared
    ];
  };
  nativeBuildInputs = [
    esbuild
    makeWrapper
  ];
  preBuild = ''
    mkdir -p node_modules/jose node_modules/uqr
    tar -xzf ${jose} --strip-components=1 -C node_modules/jose
    tar -xzf ${uqr} --strip-components=1 -C node_modules/uqr
  '';
  buildPhase = ''
    runHook preBuild
    esbuild src/daemon/main.ts --bundle --platform=node --target=node24 --format=esm --outfile=printer.mjs
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    install -Dm644 printer.mjs "$out/libexec/printer.mjs"
    makeWrapper ${lib.getExe nodejs-slim_24} "$out/bin/binventory-printer" \
      --add-flags "$out/libexec/printer.mjs"
    runHook postInstall
  '';
  meta = {
    description = "Local USB and network printer daemon for binventory";
    mainProgram = "binventory-printer";
    platforms = lib.platforms.linux;
  };
}
