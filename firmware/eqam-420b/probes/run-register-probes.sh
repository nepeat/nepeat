#!/usr/bin/env bash
set -euo pipefail
for directory in "$@"; do
    (
        cd "$directory"
        echo "building $directory"
        for step in map fit asm; do
            "quartus_$step" top > "$step.txt" 2>&1 || { tail -40 "$step.txt" >&2; exit 1; }
        done
        quartus_cdb top --back_annotate=routing > cdb.txt 2>&1 || { tail -40 cdb.txt >&2; exit 1; }
        quartus_eda top --simulation --tool=modelsim --format=verilog > eda.txt 2>&1 ||
            { tail -40 eda.txt >&2; exit 1; }
    )
done
