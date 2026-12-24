# RDMA bandwidth and latency tests (ib_write_bw and friends); not in nixpkgs.
{
  lib,
  stdenv,
  fetchFromGitHub,
  autoreconfHook,
  pciutils,
  rdma-core,
}:

stdenv.mkDerivation {
  pname = "perftest";
  version = "6.31";

  src = fetchFromGitHub {
    owner = "linux-rdma";
    repo = "perftest";
    rev = "b24d0f0d0919c4e53ce89464bdc953084cc42ef0";
    hash = "sha256-Sn+CtWEuD5gp3ZCR4t938J8T1/O6juW6Rt5hoKgRzjY=";
  };

  nativeBuildInputs = [ autoreconfHook ];
  buildInputs = [
    pciutils
    rdma-core
  ];

  meta = {
    description = "InfiniBand and RoCE performance tests";
    homepage = "https://github.com/linux-rdma/perftest";
    license = with lib.licenses; [
      gpl2Only
      bsd2
    ];
    platforms = lib.platforms.linux;
  };
}
