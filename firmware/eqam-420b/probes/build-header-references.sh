#!/bin/bash
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "usage: bash $0 NEW_BUILD_DIR" >&2
    exit 2
fi
mkdir -p -- "$(dirname "$1")"
mkdir -- "$1"
cd -- "$1"
quartus_sh --version
run_quartus() {
    local command=$1
    shift
    if ! "$command" "$@" >> "$command.log" 2>&1; then
        tail -35 "$command.log"
        return 1
    fi
}
for device in EP3C25E144C8 EP4CE22E22C8 EP3C80F484C8 EP4CE75F23C8 EP3C120F780C7 EP4CE115F29C7; do
    family="Cyclone IV E"
    if [[ $device == EP3* ]]; then
        family="Cyclone III"
    fi
    mkdir -p "$device"
    (
        cd "$device"
        cat > top.qpf <<'EOF'
PROJECT_REVISION = "top"
EOF
        cat > top.qsf <<EOF
set_global_assignment -name FAMILY "$family"
set_global_assignment -name DEVICE $device
set_global_assignment -name TOP_LEVEL_ENTITY top
set_global_assignment -name VERILOG_FILE top.v
set_global_assignment -name SEED 1
set_global_assignment -name NUM_PARALLEL_PROCESSORS 1
set_global_assignment -name PROJECT_OUTPUT_DIRECTORY output_files
set_global_assignment -name RESERVE_ALL_UNUSED_PINS "AS INPUT TRI-STATED"
set_global_assignment -name USE_CHECKSUM_AS_USERCODE OFF
set_global_assignment -name STRATIX_JTAG_USER_CODE FFFFFFFF
EOF
        printf '%s\n' 'module top(input wire [3:0] a, output wire y);' 'assign y = ^a;' endmodule > top.v
        printf '%s\n' bitstream_compression=on > compressed.txt
        printf '%s\n' bitstream_compression=off > plain.txt
        run_quartus quartus_map top
        run_quartus quartus_fit top
        run_quartus quartus_asm top
        run_quartus quartus_cpf -o compressed.txt -c output_files/top.sof compressed.rbf
        run_quartus quartus_cpf -o plain.txt -c output_files/top.sof plain.rbf
        wc -c compressed.rbf plain.rbf
    )
    echo "built $device"
done

