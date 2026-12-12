{ pkgs }:

# Git includes the Linux timer fix for regulate's UDP burst spacing.
pkgs.tsduck.overrideAttrs (old: {
  version = "3.46-4985";
  src = pkgs.fetchFromGitHub {
    owner = "tsduck";
    repo = "tsduck";
    rev = "50fa5322eb796317e6088a8111eb2abceaaa62a1";
    hash = "sha256-+vsv7Koe9t/LIWOpOchrlFn/D9splt4QoY90bf5WWbE=";
  };
  # Current Git needs curl and detects it through `which curl-config`.
  nativeBuildInputs = old.nativeBuildInputs ++ [ pkgs.which pkgs.curl.dev ];
  # The release's sandbox-test patch targets the old test suite.
  patches = builtins.filter (patch: baseNameOf patch != "tests-sandbox.patch") old.patches;
  doCheck = false;
  installCheckPhase = ''
    runHook preInstallCheck
    "$out/bin/tsp" -I null 100 -P regulate --bitrate 19000000 -O drop
    runHook postInstallCheck
  '';
})
