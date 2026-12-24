#!/usr/bin/env bash
# Rebuild the flat image, Ghidra project and dumps from the two Ford VBFs.
#   nix develop <ai_re> -c scripts/rebuild.sh <new-output-dir>
# Needs firmware/HG9C-14D003-AB.VBF and firmware/HG9C-14D007-ED.vbf.
# Refuses an existing output dir, so it cannot overwrite an annotated project.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); fw=$here/../firmware
[ $# = 1 ] || { echo "usage: rebuild.sh <new-output-dir>" >&2; exit 2; }
[ ! -e "$1" ] || { echo "$1 exists" >&2; exit 1; }
mkdir -p "$1"/{ghidra,analysis}; out=$(cd "$1" && pwd)
python3 -I "$here/vbf.py" "$out/image_f000.bin" "$fw/HG9C-14D003-AB.VBF" "$fw/HG9C-14D007-ED.vbf"
ghidra-analyzeHeadless "$out/ghidra" eps -import "$out/image_f000.bin" \
  -processor V850:LE:32:default -loader BinaryLoader -loader-baseAddr 0xf000 \
  -scriptPath "$here" -preScript Pre.java -analysisTimeoutPerFile 300 > "$out/analysis/import.txt" 2>&1
ghidra-analyzeHeadless "$out/ghidra" eps -process image_f000.bin -noanalysis \
  -scriptPath "$here" -postScript Seed.java -postScript Dump.java "$out/analysis" > "$out/analysis/dump.txt" 2>&1
grep "Seed.java> seeded" "$out/analysis/dump.txt"
