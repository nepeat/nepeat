#!/bin/sh
# EMMA_DEBUG_CMD for live-emma-reaction: draw emmanet's boxes on a clip and
# paint Emma yellow (segmentation), so you know you can interact with her.
# usage: debug_emmanet.sh SOURCE_VIDEO OUTPUT_MP4
# The output has one frame per source frame, so it keeps the source's timeline.
set -eu
PATH=/run/current-system/sw/bin:$PATH
src=$1 out=$2
emmanet=${EMMANET_DIR:-$(cd "$(dirname "$(readlink -f "$0")")/../../emmanet" && pwd)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$emmanet"
${NIX:-/run/current-system/sw/bin/nix} develop --accept-flake-config -c \
  python -m emmanet.infer "$src" --highlight --out "$work" >&2
mv "$work/$(basename "${src%.*}")_annotated.mp4" "$out"
