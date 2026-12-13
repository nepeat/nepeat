# dsh-opencode-go (our fork, Responses over WebSocket) packed as the npm
# tarball dsh installs: `dsh plugin add <this>/dsh-opencode-go.tgz`. The
# bundle keeps undici/openai/@anthropic-ai/sdk external, so pnpm has to install
# it from a tarball rather than a link: directory.
{ lib, buildNpmPackage, nodejs_24, src }:

let
  manifest = builtins.fromJSON (builtins.readFile "${src}/package.json");
in
buildNpmPackage {
  pname = "dsh-opencode-go";
  inherit (manifest) version;
  inherit src;
  nodejs = nodejs_24;

  # Tracks package-lock.json: refresh after `nix flake update dsh-opencode-go-src`
  # if the fork's lockfile changed (the build prints the new hash).
  npmDepsHash = "sha256-s8uk809XowsHOr7y+egQ36XeO/feV+kd7cvgLzZ+e8Y=";
  # prepare runs the same compile; don't run it twice (or any install hooks).
  npmFlags = [ "--ignore-scripts" ];
  npmBuildScript = "compile";

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    # the configured cache is the read-only npm-deps store path
    export npm_config_cache=$TMPDIR/npm-pack-cache
    npm pack --ignore-scripts --pack-destination $out
    mv $out/dsh-opencode-go-*.tgz $out/dsh-opencode-go.tgz
    runHook postInstall
  '';

  meta = {
    description = "OpenCode Go provider for DeepSeek Harness, with Responses over WebSocket";
    homepage = "https://github.com/nepeat/dsh-opencode-go/tree/feat/websocket";
    license = lib.licenses.mit;
  };
}
