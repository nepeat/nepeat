#!/bin/sh
# EMMA_DEBUG_CMD for live-emma-reaction, without Python: the same drawing as
# debug_emmanet.sh through emmanet-rt (ONNX Runtime, CUDA). Models load per call;
# for warm models inside the service set EMMA_DEBUG_MODELS instead.
# usage: debug_emmanet_rt.sh SOURCE_VIDEO OUTPUT_MP4
set -eu
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
models=${EMMANET_MODELS:-$here/../../emmanet/data/onnx}
exec "${EMMANET_RT:-emmanet-rt}" annotate "$1" "$2" --models "$models"
