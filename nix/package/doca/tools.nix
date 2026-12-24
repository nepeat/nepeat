# DOCA command-line tools that work on BlueField-2.
{
  mkDoca,
  glib,
  sdk,
}:

mkDoca {
  pname = "doca-tools";

  debs = [
    "doca-bench"
    "doca-caps"
    "doca-comm-channel-admin"
    "doca-socket-relay"
  ];

  buildInputs = [
    glib
    sdk
  ];
  # doca_caps loads every DOCA library by name to ask what the device supports.
  runtimeDependencies = [ sdk ];

  installPhase = ''
    runHook preInstall
    install -Dm755 -t $out/bin opt/mellanox/doca/tools/*
    runHook postInstall
  '';

  meta = {
    description = "NVIDIA DOCA command-line tools (capabilities, benchmark, Comch admin, socket relay)";
    mainProgram = "doca_caps";
  };
}
