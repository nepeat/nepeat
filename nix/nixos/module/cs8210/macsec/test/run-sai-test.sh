#!/usr/bin/env bash
# Native Rust Teralynx libsai directory (with its shim), parity fixture directory
# (mock/libifcs.so and cfg/init.yaml), and the SAI header directory.
set -euo pipefail
lib=$(realpath "${1:?libsai directory}")
fx=$(realpath "${2:?mock IFCS fixture directory}")
inc=$(realpath "${3:?SAI header directory}")
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/t" "$work/run"
gcc -std=gnu11 -O1 -fPIC -shared -o "$work/libcredoCmd.so" "$here/fake-vendor.c"
gcc -std=gnu11 -O1 -rdynamic "$here/fake-phy-server.c" -L"$work" -lcredoCmd -Wl,-rpath,"$work" -o "$work/phy_server"
gcc -std=gnu11 -Wall -Wextra -Werror -O2 -fPIC -shared -DBASEDIR="\"$work/t/cs8210-macsec\"" \
    "$here/../shim/cs8210-macsec-shim.c" -o "$work/cs8210-macsec-shim.so"
gcc -std=c11 -Wall -Werror -I"$inc" -I"$inc/../experimental" "$here/sai-check.c" \
    -L"$lib" -lsai -Wl,-rpath,"$lib" -o "$work/sai-test"
install -m755 "$here/../cs8210-macsec.py" "$work/client"
# The fixture gives cage 3 lanes 17..24. Expose just its slice to this SAI.
printf 'cs8210-credo 1\nclient %s/client\nport 17 3\n' "$work" > "$work/table"
export SAI_OPENBCM_BACKEND=openbcm SAI_TERALYNX_NETDEV=create SAI_TERALYNX_LIBIFCS="$fx/mock/libifcs.so"
export SAI_TERALYNX_PORT_MAP="$fx/cfg/ports32.map" SAI_INIT_CONFIG_FILE="$fx/cfg/init.yaml"
export SAI_TERALYNX_RUN_DIR="$work/run" SAI_OPENBCM_DIAG_SOCKET="$work/diag.sock"
export SAI_OPENBCM_EXT_MACSEC_FILE="$work/table" CS8210_SDK_TMP="$work/t" CS8210_SDK_RUN="$work/t"
export FAKE_REJECT_WINDOW="$work/reject-window"
export LD_LIBRARY_PATH="$lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
unshare -rn bash -eu -o pipefail -c '
    work=$1; here=$2
    LD_PRELOAD="$work/cs8210-macsec-shim.so" "$work/phy_server" "$work/t" 2>"$work/server.txt"
    trap '\''if [[ -s "$work/t/phy_server.pid" ]]; then kill "$(cat "$work/t/phy_server.pid")" 2>/dev/null || true; fi'\'' EXIT
    for _ in {1..100}; do [[ -p "$work/t/cls_phy_fifo" ]] && break; sleep 0.05; done
    timeout 90s python3 "$here/sai_check.py" "$here/../cs8210-macsec.py" "$work/sai-test"
    test "$(grep -c "macsec_datapath_init slice 3" "$work/server.txt")" -eq 1
    test "$(grep -c "low_latency_bypass .*side 0 bypass 0" "$work/server.txt")" -eq 2
    test "$(grep -c "low_latency_bypass .*side 0 bypass 1" "$work/server.txt")" -eq 2
    if grep -q BUG "$work/server.txt"; then cat "$work/server.txt" >&2; exit 1; fi
    test -z "$(ls -A "$work/t/cs8210-macsec/keys")"
' bash "$work" "$here"
