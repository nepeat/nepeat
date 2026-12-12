#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
    echo "usage: bash $0 ep3c25|ep4ce22 NEW_BUILD_DIR" >&2
    exit 2
fi
case "$1" in
    ep4ce22) family="Cyclone IV E"; device=EP4CE22F17C6; primitive=cycloneive_lcell_comb ;;
    ep3c25) family="Cyclone III"; device=EP3C25F256C6; primitive=cycloneiii_lcell_comb ;;
    *) echo "unknown part $1" >&2; exit 2 ;;
esac

mkdir -p -- "$(dirname "$2")"
mkdir -- "$2"
part_root=$(realpath "$2")
quartus_sh --version
export TMPDIR="$part_root/tmp"
mkdir "$TMPDIR"

build_variant() {
    local variant_dir=$1
    local mask=$2
    local routing_file=${3:-}
    mkdir -p "$variant_dir"
    (
        cd "$variant_dir"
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
set_global_assignment -name USE_CHECKSUM_AS_USERCODE OFF
set_global_assignment -name STRATIX_JTAG_USER_CODE FFFFFFFF
set_location_assignment PIN_A13 -to in_a
set_location_assignment PIN_B13 -to in_b
set_location_assignment PIN_A11 -to in_c
set_location_assignment PIN_D1 -to in_d
set_location_assignment PIN_A15 -to out_q
set_location_assignment LCCOMB_X10_Y10_N0 -to my_lut
QSF
        if [[ -n $routing_file ]]; then
            cp "$routing_file" routing.rcf
            cat >> top.qsf <<'QSF'
set_global_assignment -name ROUTING_BACK_ANNOTATION_MODE NORMAL
set_global_assignment -name ROUTING_BACK_ANNOTATION_FILE routing.rcf
QSF
        fi

        cat > top.v <<VERILOG
module top(input in_a, in_b, in_c, in_d, output out_q);
    $primitive #(
        .lut_mask(16'h$mask),
        .sum_lutc_input("datac")
    ) my_lut (
        .dataa(in_a), .datab(in_b), .datac(in_c), .datad(in_d),
        .cin(1'b0), .combout(out_q)
    );
endmodule
VERILOG
        printf 'bitstream_compression=off\n' > options.txt
        echo "building $device ${variant_dir##*/} mask 0x$mask"
        run_quartus quartus_map top --read_settings_files=on
        run_quartus quartus_fit top --read_settings_files=on
        run_quartus quartus_asm top --read_settings_files=on
        run_quartus quartus_cpf -o options.txt -c output_files/top.sof top.rbf
        run_quartus quartus_cdb top --back_annotate=routing
        test -s top.rcf
    )
}

run_quartus() {
    local tool=$1
    local log="$tool.log"
    if ! "$@" > "$log" 2>&1; then
        tail -50 "$log" >&2
        return 1
    fi
}

build_variant "$part_root/route" 6996
routing="$part_root/route/top.rcf"
build_variant "$part_root/base" 6996 "$routing"
for bit in {0..15}; do
    mask=$(printf '%04x' "$((0x6996 ^ (1 << bit)))")
    build_variant "$part_root/flip-$bit" "$mask" "$routing"
done
