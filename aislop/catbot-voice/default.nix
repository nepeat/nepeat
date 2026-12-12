{ pkgs ? import <nixpkgs> { config.allowUnfreePredicate = p: (p.pname or "") == "claude-code"; } }:

pkgs.buildNpmPackage {
  pname = "catbot-voice";
  version = "0.1.0";
  nodejs = pkgs.nodejs_22;
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [
      ./src ./audio ./patches ./package.json ./package-lock.json ./tsconfig.json ./livekit.yaml
    ];
  };
  npmDepsHash = "sha256-fMsIcnQ2xAWVVfhHQGaWm0fcPYjtDF2SfFiOJqWkl6g=";
  nativeBuildInputs = [ pkgs.makeWrapper pkgs.patch ];
  installPhase = ''
    runHook preInstall
    npm prune --omit=dev --ignore-scripts --offline
    mkdir -p $out/lib/catbot-voice $out/bin
    cp -r dist audio livekit.yaml node_modules package.json $out/lib/catbot-voice/
    makeWrapper ${pkgs.nodejs_22}/bin/node $out/bin/catbot-voice \
      --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.livekit pkgs.coreutils pkgs.claude-agent-acp ]} \
      --add-flags "--env-file=.env $out/lib/catbot-voice/dist/main.js"
    runHook postInstall
  '';
  meta.platforms = [ "x86_64-linux" ];
}
