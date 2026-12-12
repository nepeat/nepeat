#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "usage: bash $0 NEW_BUILD_DIR" >&2
    exit 2
fi

mkdir -- "$1"
build_root=$(realpath "$1")
export TMPDIR="$build_root/tmp"
mkdir "$TMPDIR"
quartus_sh --version

run_quartus() {
    local tool=$1
    if ! "$@" > "$tool.log" 2>&1; then
        tail -50 "$tool.log" >&2
        return 1
    fi
}

build_part() (
    local part=$1 family=$2 device=$3 primitive=$4
    mkdir "$build_root/$part"
    cd "$build_root/$part"
    cat > top.qpf <<'QPF'
PROJECT_REVISION = "top"
QPF
    cat > top.qsf <<QSF
set_global_assignment -name FAMILY "$family"
set_global_assignment -name DEVICE $device
set_global_assignment -name TOP_LEVEL_ENTITY top
set_global_assignment -name VERILOG_FILE top.v
set_global_assignment -name PROJECT_OUTPUT_DIRECTORY output_files
set_global_assignment -name SEED 1
set_global_assignment -name NUM_PARALLEL_PROCESSORS 1
set_global_assignment -name RESERVE_ALL_UNUSED_PINS "AS INPUT TRI-STATED"
set_global_assignment -name STRATIX_DEVICE_IO_STANDARD "3.3-V LVTTL"
set_global_assignment -name EDA_SIMULATION_TOOL "ModelSim (Verilog)"
set_global_assignment -name EDA_OUTPUT_DATA_FORMAT "VERILOG HDL" -section_id eda_simulation
QSF
    cat > top.v <<VERILOG
module top(input [37:0] a, b, output [38:0] q);
    wire [39:0] carry;
    assign carry[0] = 1'b0;

    genvar i;
    generate
        for (i = 0; i < 39; i = i + 1) begin: chain
            wire ai = i == 38 ? 1'b0 : a[i];
            wire bi = i == 38 ? 1'b0 : b[i];
            $primitive #(.lut_mask(16'h96e8), .sum_lutc_input("cin")) le (
                .dataa(ai), .datab(bi), .datac(1'b0), .datad(1'b1), .cin(carry[i]),
                .combout(q[i]), .cout(carry[i+1])
            );
        end
    endgenerate
endmodule
VERILOG
    echo "Building $device"
    run_quartus quartus_map top --read_settings_files=on
    run_quartus quartus_fit top --read_settings_files=on
    run_quartus quartus_asm top --read_settings_files=on
    run_quartus quartus_eda top --simulation --tool=modelsim --format=verilog
)

build_part ep3c25 'Cyclone III' EP3C25F256C6 cycloneiii_lcell_comb
build_part ep4ce75 'Cyclone IV E' EP4CE75F23C6 cycloneive_lcell_comb
build_part ep4ce115 'Cyclone IV E' EP4CE115F29C7 cycloneive_lcell_comb
