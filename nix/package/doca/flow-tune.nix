# doca_flow_tune, which shows and traces the pipelines of a running DOCA Flow
# program that has the Flow Tune server enabled.
{
  lib,
  mkDoca,
  makeWrapper,
  ethtool,
  iproute2,
  jsoncpp_1_9_5,
  libpcap,
  ncursesNarrow,
  sdk,
}:

mkDoca {
  pname = "doca-flow-tune";

  debs = [ "doca-flow-tune" ];

  nativeBuildInputs = [ makeWrapper ];
  buildInputs = [
    jsoncpp_1_9_5
    libpcap
    ncursesNarrow
    sdk
  ];

  installPhase = ''
    runHook preInstall
    install -Dm755 -t $out/bin opt/mellanox/doca/tools/doca_flow_tune
    # Debian's name for libpcap.so.1.
    patchelf --replace-needed libpcap.so.0.8 libpcap.so.1 $out/bin/doca_flow_tune
    wrapProgram $out/bin/doca_flow_tune \
      --suffix PATH : ${
        lib.makeBinPath [
          ethtool
          iproute2
        ]
      }
    runHook postInstall
  '';

  meta = {
    description = "Monitor and visualize NVIDIA DOCA Flow pipelines";
    mainProgram = "doca_flow_tune";
  };
}
