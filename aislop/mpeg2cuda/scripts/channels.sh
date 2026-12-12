#!/usr/bin/env bash
# Run the test channels from media/channels/lineup.tsv as looping live streams.
#
#   scripts/channels.sh start [dest]   dest: IP of the EQAM GigE port, or "null"
#   scripts/channels.sh stop
#   scripts/channels.sh status
#   scripts/channels.sh preencode [CH...]  build the lineup cache ahead of playout
#   scripts/channels.sh run CH [dest]  one channel in the foreground (exec), for
#                                      systemd: m2c-channel-CH.service on
#                                      sea420-desktop (nix/nixos/machine/
#                                      sea420-desktop/m2c-channels.nix)
#
# Channel NNN is sent to udp://<dest>:<PORT_BASE + NNN - 900> as an SPTS with
# program number NNN. lineup.tsv's mode column picks the pipeline (mezz,
# raw-mpeg2, raw-h264); ONLY="906 907" limits start/stop to those channels. Env: PORT_BASE (5900), VBITRATE (8M), MUXRATE (9M),
# COPIES (1; >1 duplicates each channel for stress tests, null dest only).
# UDP output is paced just above MUXRATE (ffmpeg udp bitrate/burst_bits) so
# the EQAM sees a smooth stream instead of one burst per picture.
#
# MPTS pairs (2026-11-23): the EQAM runs in MPTS mode, one transport stream per
# QAM, so channels that share a QAM are muxed here (MPTS_INTO). In `run` (what
# the systemd units use) with a real dest, a secondary channel (901/903/905) sends its SPTS to 127.0.0.1 on
# MPTS_PORT_BASE + ch - 900 with its PIDs moved to 0x200/0x201/0x202, and its
# primary (900/902/904) muxes at PAIR_MUXRATE into TSDuck (tsp -I fork), which
# merges the secondary in (PAT/SDT merged, PCRs restamped), paces by PCR and
# sends the two-program MPTS to the primary's EQAM port. With dest "null" both
# run as plain SPTS. MPTS_PAIRS="901:900 903:902" overrides the pairing
# ("secondary:primary", empty = no muxing). tsp comes from PATH: the flake's
# dev shell has it, and the systemd units (m2c-channels.nix) put tsduck on
# their PATH; TSP=/path/to/tsp overrides.
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
F="${FFMPEG:-$root/build/ffmpeg/ffmpeg}"   # or the flake's: FFMPEG=$(nix build .#ffmpeg --print-out-paths)/bin/ffmpeg
run="${M2C_RUN:-$root/out/channels}"; mkdir -p "$run" || exit 1   # pid/log dir
# Encoding settings below are defaults for manual runs; the systemd units set
# them from m2c-channels.nix.
export LD_LIBRARY_PATH=/run/opengl-driver/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
PORT_BASE=${PORT_BASE:-5900}; VBITRATE=${VBITRATE:-8M}; MUXRATE=${MUXRATE:-9M}
COPIES=${COPIES:-1}
declare -A MPTS_INTO=()
for _p in ${MPTS_PAIRS-901:900 903:902 905:904}; do MPTS_INTO[${_p%%:*}]=${_p##*:}; done
MPTS_PORT_BASE=${MPTS_PORT_BASE:-7900}
PAIR_MUXRATE=${PAIR_MUXRATE:-19M}   # QAM256 (Annex B) carries 38.81 Mb/s
TSP=${TSP:-$(command -v tsp || true)}
sysff=/etc/profiles/per-user/erin/bin/ffmpeg
pmt_pid=0x100 es_pid=0x101
# ffmpeg reads in real time (-re) only when it sends by itself; into tsp it
# runs free and the regulator's constant bitrate is the only clock
rt=(-re -readrate_initial_burst 0)

# Pick the pipeline for one lineup row (ch name mode source overlay): sets the
# caller's source, encoder arguments and mux rate.
setup() {
  local ch=$1 name=$2 mode=${3:-mezz} source=${4:-} overlay=${5:-}
  src= vopts=() vin=(-hwaccel cuda -hwaccel_output_format cuda) mrate=$MUXRATE ff=$F
  aopts=(-c:a ac3 -b:a 192k -ar 48000 -ac 2) tlimit=() label= label_text=
  local raw="$root/media/channels/raw/${source:-${ch}_${name}}"
  local h264v="${H264_VAR_BITRATE:-4M}"
  local dt= font fs=40 pad=96
  case $mode in
    raw-h264|h264-b0|h264-main|h264-720|x264|h265)
      # drawtext needs the system FFmpeg (libfreetype).
      font="$root/media/fonts/LiberationSans-Bold.ttf"
      [[ -f $font ]] || font=$(fc-match -f '%{file}' 'Liberation Sans:bold' 2>/dev/null)
      printf -v label_text '%s-1  %s\n%s' "$ch" "$name" "$overlay"
      local label_hash
      label_hash=$(printf '%s' "$label_text" | sha256sum) || return 1
      label="$run/${ch}-${label_hash%% *}.txt"
      # Keep the overlay inside the 5% overscan-safe area.
      [[ $mode == h264-720 ]] && { fs=27; pad=64; }
      dt="drawtext=fontfile=$font:textfile=$label:fontsize=$fs:fontcolor=white:line_spacing=10:box=1:boxcolor=black@0.65:boxborderw=14:x=$pad:y=$pad"
      ;;
  esac
  # labelled channels decode on NVDEC into system memory: hwdownload ->
  # drawtext -> hwupload_cuda dies with ENOSYS when -stream_loop wraps
  # (ffmpeg 7.1), and the 1080p source needs no GPU scaling anyway
  local vin_sw=(-hwaccel cuda)
  case $mode in
    mezz)
      # pre-built 1080 H.264 source -> MPEG-2 1080i (PsF for progressive)
      src="$root/media/channels/${ch}_${name}.ts"
      vopts=(-c:v mpeg2_cuda -b:v "$VBITRATE" -g 15) ;;
    raw-mpeg2)
      # original download, everything on the GPU: NVDEC, scale_cuda,
      # 60p -> 59.94p, and mpeg2_cuda weaves frame pairs into 1080i fields
      src=$(ls "$raw".* 2>/dev/null | head -1)
      vopts=(-vf "fps=60000/1001,scale_cuda=1920:1080:interp_algo=lanczos"
             -c:v mpeg2_cuda -field_weave 1 -b:v "$VBITRATE" -g 15) ;;
    raw-h264)
      # cable-style H.264 for the TV test: 1080p29.97 High@4.0 CBR, 1 s
      # GOPs (NVDEC -> drawtext -> NVENC). No B-frames as references and
      # no CBR filler NAL units (older cable/ATSC H.264 decoders handle
      # neither well; the TS mux pads with null packets instead); AUDs are
      # inserted by h264_metadata.
      src=$(ls "$raw".* 2>/dev/null | head -1)
      mrate=${H264_MUXRATE:-6M}
      ff=$sysff; vin=("${vin_sw[@]}")
      vopts=(-vf "fps=30000/1001,scale=1920:1080:flags=lanczos,format=nv12,$dt"
             -c:v h264_nvenc -preset p5 -profile:v high -level 4.0 -rc cbr
             -b:v "${H264_BITRATE:-5M}" -maxrate "${H264_BITRATE:-5M}" -bufsize "${H264_BITRATE:-5M}"
             -g 30 -bf 2 -b_ref_mode disabled -spatial-aq 1 -forced-idr 1 -aud 0
             -bsf:v "filter_units=remove_types=12,h264_metadata=aud=insert") ;;
    # --- temporary H.264 TV-compatibility variants (6M video, 8M mux) ---
    h264-b0|h264-main|h264-720)
      src=$(ls "$raw".* 2>/dev/null | head -1)
      mrate=${H264_VAR_MUXRATE:-5M}
      local prof=high fps=30000/1001 size=1920:1080 gop=30
      [[ $mode == h264-main ]] && prof=main
      [[ $mode == h264-720 ]] && { fps=60000/1001; size=1280:720; gop=60; }
      ff=$sysff; vin=("${vin_sw[@]}")
      vopts=(-vf "fps=$fps,scale=$size:flags=lanczos,format=nv12,$dt"
             -c:v h264_nvenc -preset p5 -profile:v "$prof" -level 4.0 -rc cbr
             -b:v "$h264v" -maxrate "$h264v" -bufsize "$h264v"
             -g "$gop" -bf 0 -refs 1 -spatial-aq 1 -forced-idr 1 -aud 0
             -bsf:v "filter_units=remove_types=12,h264_metadata=aud=insert") ;;
    x264)
      # libx264 on the CPU (system ffmpeg), same structure as 907
      src=$(ls "$raw".* 2>/dev/null | head -1)
      mrate=${H264_VAR_MUXRATE:-5M}
      # NVDEC decode, libx264 (veryfast) on the CPU
      ff=$sysff; vin=("${vin_sw[@]}")
      vopts=(-vf "fps=30000/1001,scale=1920:1080:flags=lanczos,format=yuv420p,$dt"
             -c:v libx264 -preset veryfast -profile:v high -level 4.0
             -b:v "$h264v" -maxrate "$h264v" -bufsize "$h264v"
             -x264-params "nal-hrd=cbr:force-cfr=1:keyint=30:min-keyint=30:scenecut=0:bframes=2:b-pyramid=none:ref=3:aud=1") ;;
    h265)
      # does the EQAM / TV accept HEVC (stream_type 0x24) at all? NVENC Main
      # 1080p29.97 CBR, no B-frames, AUDs, no filler NAL units (type 38)
      src=$(ls "$raw".* 2>/dev/null | head -1)
      mrate=${H264_VAR_MUXRATE:-5M}
      ff=$sysff; vin=("${vin_sw[@]}")
      vopts=(-vf "fps=30000/1001,scale=1920:1080:flags=lanczos,format=nv12,$dt"
             -c:v hevc_nvenc -preset p5 -profile:v main -level 4.1 -tier main -rc cbr
             -b:v "$h264v" -maxrate "$h264v" -bufsize "$h264v"
             -g 30 -bf 0 -forced-idr 1 -aud 1 -bsf:v filter_units=remove_types=38) ;;
    *) echo "unknown mode $mode for $ch"; return 1 ;;
  esac
}

# The output URL for channel $1 at mux rate $2.
output() {
  local port=$((PORT_BASE + $1 - 900)) rate
  [[ $dest == null ]] && { echo /dev/null; return; }
  # pace 3% above the mux rate with a 20 s FIFO: after any stall -re
  # catches up at 1.05x, and a pacer at exactly the mux rate never
  # drains that backlog; once it passes the FIFO (default 2.7 s at
  # 16M) udp_write fails with a misleading ENOMEM and the sender exits
  rate=$(numfmt --from=si "$2")
  echo "udp://$dest:$port?pkt_size=1316&bitrate=$((rate * 103 / 100))&burst_bits=$((7 * 188 * 8))&fifo_size=$((rate * 20 / 8 / 188))"
}

# argv for one sender of channel $1 ($2 = name) to $3, after setup
sender() {
  local delay_var="MUXDELAY_$1"
  local -a timing=()
  [[ -z ${!delay_var:-} ]] || timing=(-muxdelay "${!delay_var}")
  cmd=("$ff" -hide_banner -nostdin -y -loglevel warning -stats
    "${rt[@]}" -stream_loop -1 "${vin[@]}" -i "$src"
    -map 0:v:0 -map 0:a:0 "${vopts[@]}" "${aopts[@]}" "${tlimit[@]}"
    -f mpegts -muxrate "$mrate" -pcr_period 20 "${timing[@]}"
    -mpegts_service_id "$1" -mpegts_pmt_start_pid "$pmt_pid" -mpegts_start_pid "$es_pid"
    -metadata service_name="$2" -metadata service_provider="mpeg2cuda"
    "$3")
}

lineup() { grep -v '^#' "$root/media/channels/lineup.tsv"; }

# Playout loops a cached encode using stream copy. start/run build missing
# or stale files; preencode can build them ahead of time (FORCE=1 rebuilds).
# PREENCODED=0 explicitly enables live encoding for benchmarks.
pre_dir="$root/media/channels/mpeg2"
PREENCODED=${PREENCODED:-1}

write_label() {
  [[ -z $label || -s $label ]] && return 0
  local tmp
  tmp=$(mktemp "$label.XXXXXX") || return 1
  if printf '%s' "$label_text" > "$tmp" && mv -f "$tmp" "$label"; then return 0; fi
  rm -f "$tmp"
  return 1
}

# Sets cached_src to the finished encode. Preserve the existing CPU MPEG-2
# profile and use the lineup's configured encoder for the other modes.
preencode_one() {
  local base="$pre_dir/${1}_${2}" enc=$ff vf rate key
  local input_opts=("${vin[@]}") video_opts=("${vopts[@]}") flags=+cgop field=()
  if [[ $mode == mezz || $mode == raw-mpeg2 ]]; then
    enc=$sysff
    input_opts=()
    rate=$(numfmt --from=si "$VBITRATE") || return 1
    vf="scale=1920:1080:flags=lanczos,format=yuv420p"
    if [[ $mode == raw-mpeg2 ]]; then
      vf="fps=60000/1001,$vf,tinterlace=mode=interleave_top"
      flags=+cgop+ilme+ildct field=(-top 1 -alternate_scan 1)
    fi
    video_opts=(-vf "$vf" -c:v mpeg2video -profile:v main -level:v high -flags "$flags" "${field[@]}"
                -b:v "$rate" -minrate "$rate" -maxrate "$rate" -bufsize "$((rate / 2))"
                -g 15 -bf 2 -sc_threshold 1000000000)
  fi
  # Key by the encode settings, excluding the runtime path of the label.
  key=$(printf '%s\0' "$mode" "$src" "$label_text" "${input_opts[@]}" \
    "${video_opts[@]/textfile=$label:/textfile=:}" "${aopts[@]}" | sha256sum) || return 1
  cached_src="$base.${key%% *}.ts"
  [[ -s $cached_src && $cached_src -nt $src && ${FORCE:-0} != 1 ]] && return 0
  # Reuse the existing unkeyed encodes of the default 8 Mb/s lineup.
  if [[ ! -e $cached_src && ${FORCE:-0} != 1 && ${rate:-} == 8000000 && -z $source &&
        -s $base.ts && $base.ts -nt $src ]]; then
    cached_src="$base.ts"
    return 0
  fi
  mkdir -p "$pre_dir" || return 1
  (
    local flock_cmd
    flock_cmd=$(command -v flock || printf '%s' /run/current-system/sw/bin/flock)
    "$flock_cmd" -x 9 || exit 1
    [[ -s $cached_src && $cached_src -nt $src && ${FORCE:-0} != 1 ]] && exit 0
    write_label || exit 1
    local tmp stamp
    stamp=$(stat -Lc '%d:%i:%s:%y:%z' -- "$src") || exit 1
    tmp=$(mktemp "$cached_src.part.XXXXXX") || exit 1
    trap 'rm -f "$tmp"' EXIT
    trap 'exit 1' HUP INT TERM
    echo "pre-encoding $1 $2: $src -> $cached_src"
    "${PRE_FFMPEG:-$enc}" -hide_banner -nostdin -y -loglevel warning -stats -xerror \
      "${input_opts[@]}" -i "$src" -map 0:v:0 -map 0:a:0 "${video_opts[@]}" "${aopts[@]}" \
      -f mpegts -mpegts_service_id "$1" "$tmp" || exit 1
    [[ -s $tmp ]] || exit 1
    [[ $(stat -Lc '%d:%i:%s:%y:%z' -- "$src") == "$stamp" ]] || {
      echo "source changed during the encode: $src" >&2; exit 1;
    }
    mv -f "$tmp" "$cached_src"
  ) 9>"$cached_src.lock"
}

prepare_playout() {
  local cached_src
  [[ -s $src ]] || { echo "missing source for $1 $2" >&2; return 1; }
  [[ $PREENCODED == 0 ]] && { write_label; return; }
  preencode_one "$1" "$2" || { echo "pre-encode failed for $1 $2" >&2; return 1; }
  src=$cached_src vin=() vopts=(-c:v copy) aopts=(-c:a copy) ff=$F
}

# ATSC program guide (2026-11-23): EPG_<ch>="Title|Description" (set in
# m2c-channels.nix) turns on PSIP for the QAM carrying channel <ch>. The unit
# that sends a QAM's stream builds a CVCT for every program in it (<ch>-1,
# source_id <ch>) and runs scripts/psip_tables.py for the rest: for its own
# channel with a playlist, one EIT event per play (title/description from
# "<file>.epg" = "Title|Description", else EPG_<ch>), computed from the
# playout start and the files' exact durations for 27 hours ahead (EIT-0..8,
# ETT-0..8); for other programs with EPG_<ch>, one long "on now" event; and an
# STT every second. tsp injects them into the stuffing (MGT/CVCT/STT 0x1FFB,
# EIT-k 0x1D00+k, ETT-k 0x1E00+k) and reloads them when they change.
# Sets psip=().
xml_esc() { local s=${1//&/'&amp;'}; s=${s//</'&lt;'}; s=${s//>/'&gt;'}; printf '%s' "${s//\"/'&quot;'}"; }
psip=()
psip_start() {   # $1 = ch that sends to the EQAM, $2 = its MPTS partner or ""
  local d="$run/psip-$1" p v any="" c n url lineup_mode rest
  local progs=("$1"); [[ -n $2 ]] && progs+=("$2")
  for p in "${progs[@]}"; do v="EPG_$p"; [[ -n ${!v:-} ]] && any=1; done
  [[ -n $any ]] || return 0
  command -v tstabcomp >/dev/null || { echo "no tstabcomp on PATH, no program guide"; return 0; }
  rm -rf "$d"; mkdir -p "$d"
  local hdr='<?xml version="1.0" encoding="UTF-8"?>'
  # CVCT: the first program uses PIDs 0x100-0x102, the merged one 0x200-0x202
  {
    echo "$hdr"; echo '<tsduck>'; echo '  <CVCT version="0" transport_stream_id="1">'
    local base=1
    for p in "${progs[@]}"; do
      while IFS=$'\t' read -r c n url lineup_mode rest; do
        [[ $c == "$p" ]] && break
      done < <(lineup)
      printf '    <channel short_name="%s" major_channel_number="%d" minor_channel_number="1" modulation_mode="256-QAM" channel_TSID="1" program_number="%d" service_type="dtv" source_id="%d">\n' \
        "$(xml_esc "${n:0:7}")" "$p" "$p" "$p"
      printf '      <service_location_descriptor PCR_PID="0x%d01">\n' "$base"
      printf '        <component stream_type="%s" elementary_PID="0x%d01"/>\n' "$(vtype_for "$p" "$lineup_mode")" "$base"
      printf '        <component stream_type="0x81" elementary_PID="0x%d02" ISO_639_language_code="eng"/>\n' "$base"
      echo '      </service_location_descriptor>'; echo '    </channel>'
      base=2
    done
    echo '  </CVCT>'; echo '</tsduck>'
  } > "$d/cvct.xml"
  tstabcomp -o "$d/cvct.bin" "$d/cvct.xml" >/dev/null || { echo "bad CVCT, no program guide"; return 0; }

  # EIT/ETT/MGT/STT kept current by psip_tables.py (STT every second; the
  # schedule rebuilt as the 3-hour slots roll over); it dies with the unit
  # (same cgroup). run_one writes $d/t0 (playout start, ms) just before tsp.
  "${PYTHON:-/etc/profiles/per-user/erin/bin/python3}" -I "$root/scripts/psip_tables.py" \
    --dir "$d" --media "$root/media/channels" --local "$1" --progs "${progs[*]}" \
    --tstabcomp "$(command -v tstabcomp)" \
    --ffprobe "${FFPROBE:-/etc/profiles/per-user/erin/bin/ffprobe}" "${playlist_args[@]}" \
    >>"$run/psip-$1.log" 2>&1 &
  for _ in $(seq 1 40); do [[ -s $d/mgt.xml && -s $d/stt.xml ]] && break; sleep 0.5; done
  psip=(-P inject --pid 0x1FFB --bitrate 40000 --poll-files "$d/mgt.xml=150" "$d/cvct.xml=400" "$d/stt.xml=1000"
        -P inject --pid 0x1D00 --bitrate 80000 --poll-files "$d/eit0.xml=500"
        -P inject --pid 0x1E00 --bitrate 60000 --poll-files "$d/ett0.xml=1000")
  local k
  for k in 1 2 3 4 5 6 7 8; do
    psip+=(-P inject --pid "$(printf '0x1D%02X' "$k")" --bitrate 20000 --poll-files "$d/eit$k.xml=3000"
           -P inject --pid "$(printf '0x1E%02X' "$k")" --bitrate 20000 --poll-files "$d/ett$k.xml=3000")
  done
  echo "program guide for ${progs[*]} in $d"
}

# Playlists (2026-11-23): PLAYLIST_<ch>="a.ts b.ts" plays those files in turn,
# forever, instead of the channel's lineup source; PLAYLIST_<ch>_<MM> (month
# 01-12) replaces it during that month. Paths are relative to media/channels/
# unless absolute. The files must already be TS with MPEG-2 or H.264 video and
# AC-3 audio, all in one identical format (they are only remuxed, -c copy);
# the CVCT's stream_type follows the codec of the first file. ffmpeg stops at the next
# month boundary so systemd restarts the unit into that month's list.
playlist_plan() {
  "${PYTHON:-/etc/profiles/per-user/erin/bin/python3}" -I "$root/scripts/playlist_plan.py" "$1" \
    "$root/media/channels" "${FFPROBE:-/etc/profiles/per-user/erin/bin/ffprobe}" "${@:2}"
}

vtype_for() {
  local c
  c=$(playlist_plan "$1" --codec) || c=$2
  case $c in
    h264|raw-h264|h264-b0|h264-main|h264-720|x264) echo 0x1B ;;
    hevc|h265) echo 0x24 ;;
    *) echo 0x02 ;;
  esac
}

use_playlist() {
  local prefix="$run/playlist-$1" next
  next=$(playlist_plan "$1" --prefix "$prefix") || return $?
  playlist_args=(--playlist "$prefix.json")
  src="$prefix.ffconcat" vin=(-f concat -safe 0) vopts=(-c:v copy) aopts=(-c:a copy)
  tlimit=(-t $(( next - $(date +%s) )))
  echo "playing $src until $(date -d "@$next" '+%F %T')"
}

preencode() {
  local ch name _ mode source overlay src vopts vin aopts tlimit mrate ff label label_text cached_src
  local failed=0
  while IFS=$'\t' read -r ch name _ mode source overlay; do
    [[ $# -gt 0 && " $* " != *" $ch "* ]] && continue
    if ! setup "$ch" "$name" "$mode" "$source" "$overlay" || [[ ! -s $src ]]; then
      echo "cannot pre-encode $ch $name: source or mode unavailable" >&2
      failed=1
      continue
    fi
    preencode_one "$ch" "$name" || { echo "pre-encode failed for $ch $name" >&2; failed=1; }
  done < <(lineup)
  return "$failed"
}

# the systemd units own the senders when they are installed and running
units_active() { systemctl is-active --quiet m2c-channels.target 2>/dev/null; }

start() {
  local dest=${1:-null}
  local ch name _ mode source overlay src vopts vin aopts tlimit mrate ff label label_text cmd out c tag
  local failed=0
  if units_active; then
    echo "m2c-channels.target is active (systemd runs the senders); use systemctl"; return 1
  fi
  while IFS=$'\t' read -r ch name _ mode source overlay; do
    [[ -n ${ONLY:-} && " $ONLY " != *" $ch "* ]] && continue
    if ! setup "$ch" "$name" "$mode" "$source" "$overlay" || ! prepare_playout "$ch" "$name"; then
      failed=1
      continue
    fi
    out=$(output "$ch" "$mrate")
    for c in $(seq 1 "$COPIES"); do
      tag="${ch}_${name}_$c"
      sender "$ch" "$name" "$out"
      nohup "${cmd[@]}" >"$run/$tag.log" 2>&1 &
      echo $! > "$run/$tag.pid"
      echo "started $tag -> $out (pid $!)"
    done
  done < <(lineup)
  return "$failed"
}

# One channel in the foreground for a supervisor: the previous run's log is
# kept as .log.prev so a crash's last words survive the restart.
run_one() {
  local want=$1 dest=${2:-null} ch name _ mode source overlay
  local src vopts vin aopts tlimit mrate ff label label_text cmd out tag
  local playlist_status=0
  local -a playlist_args=()
  while IFS=$'\t' read -r ch name _ mode source overlay; do
    [[ $ch == "$want" ]] && break
  done < <(lineup)
  [[ $ch == "$want" ]] || { echo "channel $want not in lineup.tsv"; exit 1; }
  setup "$ch" "$name" "$mode" "$source" "$overlay" || exit 1
  use_playlist "$ch" || playlist_status=$?
  case $playlist_status in
    0) ;;
    1) prepare_playout "$ch" "$name" || exit 1 ;;
    *) exit 1 ;;
  esac
  tag="${ch}_${name}_1"
  [[ -e $run/$tag.log ]] && mv -f "$run/$tag.log" "$run/$tag.log.prev"
  echo $$ > "$run/$tag.pid"

  local into=${MPTS_INTO[$ch]:-} partner="" k
  for k in "${!MPTS_INTO[@]}"; do [[ ${MPTS_INTO[$k]} == "$ch" ]] && partner=$k; done
  [[ $dest == null ]] && into="" partner=""

  if [[ $dest == null ]]; then
    out=$(output "$ch" "$mrate")
    sender "$ch" "$name" "$out"
    echo "running $tag -> $out (pid $$)"
    exec "${cmd[@]}" >"$run/$tag.log" 2>&1
  fi

  # Real destinations: ffmpeg writes a CBR TS (its PCRs match packet positions
  # exactly) into tsp, which sends it at exactly the mux rate. The EQAM in MPTS
  # mode passes timing through to the TVs, so arrival time has to follow the
  # PCRs: ffmpeg's own UDP pacer measured 30 ms rms / 170 ms p-p of PCR
  # arrival jitter plus ~1 ms/s of drift from -re running 0.1% fast, and
  # regulate --pcr-synchronous still 16 ms rms; regulate --bitrate with -re
  # still leaked the surplus as a sawtooth of early bursts at every GOP. So
  # ffmpeg runs without -re here: tsp pulls at exactly the mux rate and the
  # pipe's backpressure holds ffmpeg to it.
  rt=()
  [[ -n $TSP && -x $TSP ]] || { echo "no tsp on PATH (use the flake's dev shell, or set TSP)"; exit 1; }
  local target merge=() ffcmd rate note=""
  if [[ -n $into ]]; then
    # secondary: SPTS to the primary's merger on localhost, PIDs out of its way
    pmt_pid=0x200 es_pid=0x201
    target="127.0.0.1:$((MPTS_PORT_BASE + ch - 900))"
    note=" (merged into $into's MPTS)"
  else
    target="$dest:$((PORT_BASE + ch - 900))"
  fi
  if [[ -n $partner ]]; then
    # primary: mux with room for the partner and merge it into the stuffing
    # (PAT/SDT merged, its PCRs restamped to their new positions)
    local pv="PAIR_MUXRATE_$ch"
    mrate=${!pv:-$PAIR_MUXRATE}   # per-pair override, e.g. PAIR_MUXRATE_904
    merge=(-P merge "exec '$TSP' -I ip --local-address 127.0.0.1 $((MPTS_PORT_BASE + partner - 900))")
    note=" (MPTS with $partner)"
  fi
  [[ -z $into ]] && psip_start "$ch" "$partner"
  rate=$(numfmt --from=si "$mrate") || exit 1
  sender "$ch" "$name" pipe:1
  printf -v ffcmd '%q ' "${cmd[@]}"
  echo "running $tag -> udp://$target at $mrate CBR$note"
  # the guide's schedule is anchored here: tsp sends at exactly the mux rate
  # from its first packet, so play N starts at t0 + the lengths before it
  [[ ${#psip[@]} -gt 0 ]] && date +%s%3N > "$run/psip-$ch/t0"
  # tsp is the unit's main process; when it exits, systemd kills the
  # ffmpeg it forked (KillMode=control-group) and restarts the unit
  exec "$TSP" ${TSP_BUF:---buffer-size-mb 8} -b "$rate" \
    -I fork "exec $ffcmd 2>>'$run/$tag.log'" \
    "${merge[@]}" "${psip[@]}" \
    -P regulate --bitrate "$rate" --packet-burst "${REG_BURST:-7}" \
    -O ip "$target" --packet-burst 7 --enforce-burst \
    2>"$run/${tag}.tsp.log"
}

stop() {
  if units_active; then
    echo "m2c-channels.target is active; stop with: sudo systemctl stop m2c-channels.target"; return 1
  fi
  for p in "$run"/*.pid; do
    [[ -e $p ]] || continue
    [[ -n ${ONLY:-} && " $ONLY " != *" $(basename "$p" | cut -d_ -f1) "* ]] && continue
    kill "$(cat "$p")" 2>/dev/null && echo "stopped $(basename "$p" .pid)"
    rm -f "$p"
  done
}

status() {
  for p in "$run"/*.pid; do
    [[ -e $p ]] || continue
    local tag; tag=$(basename "$p" .pid)
    if kill -0 "$(cat "$p")" 2>/dev/null; then
      printf '%-22s up    %s\n' "$tag" "$(tr '\r' '\n' < "$run/$tag.log" | grep -aoE 'speed= *[0-9.]+x' | tail -1)"
    else
      printf '%-22s DOWN  %s\n' "$tag" "$(tail -c 200 "$run/$tag.log" | tr '\r\n' '  ')"
    fi
  done
}

case ${1:-} in
  start) start "${2:-null}" ;;
  stop) stop ;;
  status) status ;;
  run) [[ -n ${2:-} ]] || { echo "usage: $0 run CH [dest|null]"; exit 1; }; run_one "$2" "${3:-null}" ;;
  preencode) shift; preencode "$@" ;;
  *) echo "usage: $0 start [dest|null] | stop | status | run CH [dest|null] | preencode [CH...]"; exit 1 ;;
esac
