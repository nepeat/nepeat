# DOCA 3.6.1 for the BlueField Arm cores ("arm64-dpu", built for Ubuntu 22.04).
#
# The hashes are the SHA256 values from the repository's signed index
# (<baseUrl>/Packages, listed in <baseUrl>/InRelease). To move to another
# release, change baseUrl and copy the new versions and hashes from there.
let
  doca = "3.6.1007-1";
  mft = "4.38.1.12-1";
  nvhws = "26.10.10-1";
in
{
  version = "3.6.1";
  mftVersion = "4.38.1.12";
  baseUrl = "https://linux.mellanox.com/public/repo/doca/3.6.1/ubuntu22.04/arm64-dpu";

  debs = {
    doca-bench = { version = doca; hash = "sha256-KXVK7T6rOnFLPHDh2hi0ahyvI71pheW4C9hcj/mSjIM="; };
    doca-caps = { version = doca; hash = "sha256-y5VFZKbLByMbTftIU8MQUjIQXviD5TVpGBoEEixlrNI="; };
    doca-comm-channel-admin = { version = doca; hash = "sha256-QXJ6fi+FJAJSUwqrpR2Y+EqgAxcq71NQELeTQ0dKDCI="; };
    doca-flow-tune = { version = doca; hash = "sha256-t60QTwGHdCGhgeuHFD3Lh5qR0a0xtyCsFoKuy6Io7ak="; };
    doca-socket-relay = { version = doca; hash = "sha256-/4+LNQKskQhHfG9ex+R9gaoWYGDNsuXVZwgbx5HELfM="; };

    doca-sdk-argp = { version = doca; hash = "sha256-/noG+QLrNg5B4titWZISwnL40VH+wO0fF3O0ZcZzL8Q="; };
    doca-sdk-comch = { version = doca; hash = "sha256-s7f0jxsUmMl+US+rmU4mZYp0YAZgXW8mAniRPZd3Usw="; };
    doca-sdk-common = { version = doca; hash = "sha256-r15DRUWEL32oPfiEwDMT8fMHMLCnxDqsn3sc7qWTc7g="; };
    doca-sdk-compress = { version = doca; hash = "sha256-uKxerABxIzxzJh6VpmgQ2/3XsFad0z8/v1EGSFyKRoI="; };
    doca-sdk-dma = { version = doca; hash = "sha256-1xx2KMtYMbytqawgRnWlB0l/1PkixE9XZrJzw9WYa4Y="; };
    doca-sdk-dpdk-bridge = { version = doca; hash = "sha256-ZxI/lnK4gOLHRTY8N/b/qTQ9PEzLfGAYkvHYvMovXAY="; };
    doca-sdk-eth = { version = doca; hash = "sha256-aVS7Sc5tWC6l73UtnQYlTBB+BGnSUixccQcE9bHYUAw="; };
    doca-sdk-flow = { version = doca; hash = "sha256-N3aOSDbHI7xXxxaLMGjDQdfDDl4XxVJUSNZ2MW534ug="; };
    doca-sdk-rdma = { version = doca; hash = "sha256-v/XuV+37NIWjoIcw4+ghLGUflxK04H9rk1r+E5ynyJQ="; };
    doca-sdk-sha = { version = doca; hash = "sha256-GNiuo9YMNr7zfyazw38Cp5Pr+JClD1Lt+fH6VkOXHe0="; };
    doca-sdk-telemetry = { version = doca; hash = "sha256-P26nDv70xWe4/bwgGc4TpNstvhFWngJNXOhWfS6HfwI="; };
    doca-sdk-verbs = { version = doca; hash = "sha256-V8yrXpw1P7iEj4CQSJCimAb4kcKGvjltPW9Cte5/faY="; };
    libnvhws1 = { version = nvhws; hash = "sha256-Hf5EhaHonDolysm/2EIFz4uRjcCQJTLEgPgGeoCpmJ4="; };

    libdoca-sdk-argp-dev = { version = doca; hash = "sha256-usVYhvIyMyXksZ+lyODGYiLY5Y6Sg3HTgb1TqL9b9NM="; };
    libdoca-sdk-comch-dev = { version = doca; hash = "sha256-1Ja/m8P0EUf8q4V13NxbpoS5NfZjz3fhDV0jTeqaM1E="; };
    libdoca-sdk-common-dev = { version = doca; hash = "sha256-fdL2J0twnlua8UszC9hMsFvogNz6CXVnqKAt9wNhp7I="; };
    libdoca-sdk-compress-dev = { version = doca; hash = "sha256-rNPaUZzealEj/sroSzZYkz8gHwJz/A4z3GsyIpkN/jc="; };
    libdoca-sdk-dma-dev = { version = doca; hash = "sha256-mr57vcYAPZxHJUPfn6XRiDhFbdeo5sjsfs9TbQomNas="; };
    libdoca-sdk-dpdk-bridge-dev = { version = doca; hash = "sha256-n7DfCYaG9l5GPykBnQpI7m4rWLWTtMbq3CORekc743w="; };
    libdoca-sdk-eth-dev = { version = doca; hash = "sha256-kgsGUh1fmavmEaH8p3qENJlfx38Dc0zdBEHHWswJwjc="; };
    libdoca-sdk-flow-dev = { version = doca; hash = "sha256-QB1mVX6D+nL0MVL/V9qRRVqQW++dkqDK/KNjDw7Q1PY="; };
    libdoca-sdk-rdma-dev = { version = doca; hash = "sha256-ruLvN8ck9np0WOeKvTUz0Znbx0Um+U88t2bYdn+KRzE="; };
    libdoca-sdk-sha-dev = { version = doca; hash = "sha256-5fCqeGLFLKqIZ43dzHjMBMYGkIyqrmMvvxqDId2eaoc="; };
    libdoca-sdk-telemetry-dev = { version = doca; hash = "sha256-M4JjEuaaBXCCYMLiwfoUkNM5wrmmVtoRE/Ld4PiS80s="; };
    libdoca-sdk-verbs-dev = { version = doca; hash = "sha256-YVNR1lEYIvv3QoXqRjqrORAESHM6WjG32+dfmNVwrWQ="; };
    libnvhws-dev = { version = nvhws; hash = "sha256-w/82QI4EfU6EkUUSEdj9WTQuZ3w1Mq4zqwoWxbn1fKo="; };

    mft = { version = mft; hash = "sha256-0Vv2syunjCVVay2Z+e1IkPgpWXSIL4gM6pJeqbs1V44="; };
  };

  # The kernel module sources NVIDIA ships for DKMS, from the part of the same
  # release that has them (the "arm64-dpu" one only has modules prebuilt for
  # NVIDIA's own 5.15 kernel). See ofed/.
  ofed = {
    version = "2610.0.77";
    baseUrl = "https://linux.mellanox.com/public/repo/doca/3.6.1/ubuntu22.04/arm64-sbsa/pool";
    debs = {
      mlnx-ofed-kernel-dkms = { version = "2610.0.77-1"; hash = "sha256-5DRziY+yyoU7/368J54Gf0hpz1m4/OQXCppEdhSQB6k="; };
      kernel-mft-dkms = { version = "4.38.1-12"; hash = "sha256-rELhMtZBTvfMizlm4jNwh1bKQaPY+y2kWpDq7csV+B0="; };
    };
  };
}
