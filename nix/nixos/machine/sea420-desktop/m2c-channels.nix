# The mpeg2cuda test channels (aislop/mpeg2cuda) streamed to the EQAM-420B,
# one supervised sender per channel so a crash or a network blip only costs
# that channel a few seconds.
#
# Each unit runs `scripts/channels.sh run <ch> <eqam>` straight out of the
# checkout: lineup.tsv, the sources under media/ and the FFmpeg build
# (build/ffmpeg) all live there and change while the project is worked on.
# Restart=always with no start limit keeps a unit retrying forever, e.g.
# through a long network outage or while a source file is unavailable.
#
#   sudo systemctl stop m2c-channels.target      # all senders
#   sudo systemctl restart m2c-channel-906       # one
#   aislop/mpeg2cuda/scripts/channels.sh status  # speed per channel
{ config, lib, pkgs, ... }:

let
  repo = "/home/erin/nepeat/aislop/mpeg2cuda";
  # EQAM GigE data port (renumbered from 10.60.30.47 on 2026-10-20); its slots
  # expect UDP from this host on 5900 + ch - 900
  eqam = "10.158.117.47";
  # must match media/channels/lineup.tsv and the EQAM slot plan
  # (scripts/eqam_channels.py)
  # 907 TEST264 and 908 TEST265 retired 2026-11-23
  channels = [ 900 901 902 903 904 905 906 ];

  tsduckGit = import ../../../../aislop/mpeg2cuda/nix/tsduck.nix { inherit pkgs; };

  # Encoding and mux settings, passed to scripts/channels.sh (its own defaults
  # only matter for manual runs). The EQAM-420B is in MPTS mode (one transport
  # stream per QAM) since 2026-11-23, so channels sharing a QAM are muxed on
  # this host: each "secondary:primary" pair is merged by TSDuck into one
  # two-program stream at PAIR_MUXRATE (QAM256 Annex B carries 38.81 Mb/s).
  encoding = {
    VBITRATE = "8M";            # MPEG-2 1080i video (mezz, raw-mpeg2)
    MUXRATE = "9M";             # SPTS mux rate for those
    PAIR_MUXRATE = "19M";       # two MPEG-2 channels in one QAM
    MPTS_PAIRS = "901:900 903:902 905:904";
    MPTS_PORT_BASE = "7900";    # secondaries -> 127.0.0.1:7900+ch-900
    H264_BITRATE = "5M";        # 907 TEST264 (NVENC H.264)
    H264_MUXRATE = "6M";
    H264_VAR_BITRATE = "4M";    # 908 TEST265 (HEVC) and other variants
    H264_VAR_MUXRATE = "5M";
    # program guide: channel 904-1 always shows this as on now ("Title|Description")
    EPG_904 = "Caramelldansen|by The Carmella Girls";  # per-play titles: raw/carmelldansen/*.ts.epg
    # Limit how far ahead of decode time the remuxer delivers video.
    MUXDELAY_904 = "0.16";
    # 904 plays the Carmelldansen videos instead of its lineup source: English
    # and Swedish in turn, the Christmas version all of December. The files
    # are MPEG-2 1080i 8 Mb/s (mpeg2_cuda -field_weave 1) + AC-3, so they fit
    # the normal pair mux rate. They were H.264 Main 1080p59.94 8 Mb/s (encoded
    # once from the downloads in raw/carmelldansen/src/; kept in
    # raw/carmelldansen/h264/), re-encoded 2026-12-01 because the Samsung TV
    # would not play H.264.
    PLAYLIST_904 = "raw/carmelldansen/en.ts raw/carmelldansen/se.ts";
    PLAYLIST_904_12 = "raw/carmelldansen/xmas.ts";
  };

  sender = ch: lib.nameValuePair "m2c-channel-${toString ch}" {
    description = "mpeg2cuda test channel ${toString ch} to the EQAM";
    wantedBy = [ "m2c-channels.target" ];
    partOf = [ "m2c-channels.target" ];
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    # util-linux for the encode cache lock and tsduck for the MPTS pairs
    path = with pkgs; [ bash coreutils gnugrep findutils fontconfig util-linux tsduckGit ];
    environment = encoding // { PORT_BASE = "5900"; };
    unitConfig = {
      RequiresMountsFor = repo;
      StartLimitIntervalSec = 0;
    };
    serviceConfig = {
      User = "erin";
      Group = "users";
      ExecStart = "${repo}/scripts/channels.sh run ${toString ch} ${eqam}";
      Restart = "always";
      RestartSec = 5;
      # a global OOM (big nix builds, no swap) should pick a compiler first
      OOMScoreAdjust = -500;
    };
  };
in
lib.mkIf (!(config.services.totalblonder.enable or false)) {
  systemd.targets.m2c-channels = {
    description = "mpeg2cuda test channels to the EQAM";
    wantedBy = [ "multi-user.target" ];
  };

  systemd.services = lib.listToAttrs (map sender channels);
}
