#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 5 ]]; then
    echo "usage: bash $0 DDB SCANNER DEVINFO FLAT_DIR NEW_OUTPUT_DIR" >&2
    exit 2
fi
ddb=$(realpath -- "$1")
scanner=$(realpath -- "$2")
devinfo=$3
flat=$4
output=$5
mkdir -p -- "$(dirname -- "$output")"
mkdir -- "$output"

scan() {
    local die=$1 family=$2 bits=$3
    shift 3
    local dir="$output/$die"
    mkdir -- "$dir"
    # Pass the edges on fd 3. The DDB CLI owns normal stdout for its JSON summary.
    ln -s /proc/self/fd/3 "$dir/edges.csv"
    ln -s /dev/null "$dir/icname.csv"
    local args=()
    for body in "$@"; do
        args+=("$body=$flat/$body.cram")
    done
    "$ddb" export "$devinfo/$family" "$die" "$dir" 3>&1 > "$dir/stdout.json" |
        "$scanner" "$bits" --fixed "$dir/fixed.tsv" "${args[@]}" > "$dir/candidates.tsv"
    rm -- "$dir/edges.csv" "$dir/icname.csv"
}

scan cuda3 cycloneiii 5616644 chain-5-8
scan cycloneive5 cycloneive 19736550 host chain-3-4
scan cycloneive6 cycloneive 28307712 input-bank0 input-bank1
awk 'FNR != 1 || NR == 1' \
    "$output"/{cuda3,cycloneive5,cycloneive6}/candidates.tsv > "$output/candidates.tsv"

