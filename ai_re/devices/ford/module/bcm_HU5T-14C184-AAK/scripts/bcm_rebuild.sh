#!/usr/bin/env bash
# From ai_re: nix develop -c devices/ford/module/bcm_HU5T-14C184-AAK/scripts/bcm_rebuild.sh  (new project only)
set -euo pipefail
r=$(cd "$(dirname "$0")/.." && pwd); [ ! -e "$r/ghidra/bcm.gpr" ] || { echo exists >&2; exit 1; }
mkdir -p "$r/analysis" "$r/ghidra"
python3 -I "$r/scripts/bcm_unpack.py" "$r/firmware/HU5T-14C184-AAK.vbf" "$r/analysis"
python3 -I "$r/scripts/bcm_patch.py" "$r/analysis/image_10000.bin" "$r/analysis/patched_10000.bin"
ghidra-analyzeHeadless "$r/ghidra" bcm -import "$r/analysis/patched_10000.bin" -processor PowerPC:BE:64:VLE-32addr \
 -loader BinaryLoader -loader-baseAddr 0x10000 -scriptPath "$r/scripts" -preScript BcmPre.java \
 -postScript BcmSeed.java -postScript BcmGaps.java -postScript Dump.java "$r/analysis" -analysisTimeoutPerFile 900 > "$r/analysis/import.txt" 2>&1
