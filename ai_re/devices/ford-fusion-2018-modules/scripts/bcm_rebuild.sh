#!/usr/bin/env bash
# From ai_re: nix develop -c devices/ford-fusion-2018-modules/scripts/bcm_rebuild.sh  (new project only)
set -euo pipefail
r=$(cd "$(dirname "$0")/.." && pwd); [ ! -e "$r/ghidra/bcm.gpr" ] || { echo exists >&2; exit 1; }
mkdir -p "$r/analysis/bcm" "$r/ghidra"
python3 -I "$r/scripts/bcm_unpack.py" "$r/firmware/HU5T-14C184-AAK/HU5T-14C184-AAK.vbf" "$r/analysis/bcm"
python3 -I "$r/scripts/bcm_patch.py" "$r/analysis/bcm/image_10000.bin" "$r/analysis/bcm/patched_10000.bin"
ghidra-analyzeHeadless "$r/ghidra" bcm -import "$r/analysis/bcm/patched_10000.bin" -processor PowerPC:BE:64:VLE-32addr \
 -loader BinaryLoader -loader-baseAddr 0x10000 -scriptPath "$r/scripts" -preScript BcmPre.java \
 -postScript BcmSeed.java -postScript BcmGaps.java -postScript Dump.java "$r/analysis/bcm" -analysisTimeoutPerFile 900 > "$r/analysis/bcm/import.txt" 2>&1
