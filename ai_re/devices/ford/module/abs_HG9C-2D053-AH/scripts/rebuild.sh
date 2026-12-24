#!/usr/bin/env bash
# Rebuild the flat image, Ghidra project and dumps: rebuild.sh <new-output-dir>
# Run inside the ai_re devshell. Refuses an existing output dir.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
[ $# = 1 ] || { echo "usage: rebuild.sh <new-output-dir>" >&2; exit 2; }
[ ! -e "$1" ] || { echo "$1 exists" >&2; exit 1; }
mkdir -p "$1"/{ghidra,analysis}; out=$(cd "$1" && pwd)
python3 -I "$here/vbf.py" "$here/../firmware/HG9C-2D053-AH.vbf" "$out/image_20000.bin"
ghidra-analyzeHeadless "$out/ghidra" abs -import "$out/image_20000.bin" \
  -processor PowerPC:BE:64:VLE-32addr -loader BinaryLoader -loader-baseAddr 0x20000 \
  -scriptPath "$here" -preScript Pre.java -postScript Dump.java "$out/analysis" \
  -analysisTimeoutPerFile 900 > "$out/analysis/import.txt" 2>&1
grep -E "seeded|ERROR|succeeded" "$out/analysis/import.txt"
