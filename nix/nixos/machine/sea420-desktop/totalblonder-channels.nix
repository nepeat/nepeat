{ lib, ... }:

let
  media = "/home/erin/nepeat/aislop/mpeg2cuda/media/channels";
  mediaMount = "/srv/totalblonder/media";
  channels = [
    { major = 900; name = "TESTCAT"; file = "900_TESTCAT.ts"; }
    { major = 901; name = "TESTSAX"; file = "901_TESTSAX.ts"; }
    { major = 902; name = "TESTNYA"; file = "902_TESTNYA.ts"; }
    { major = 903; name = "TSTCRAB"; file = "903_TSTCRAB.ts"; }
    { major = 904; name = "TSTCARA"; hls = "http://127.0.0.1:8091/904.m3u8"; longName = "Caramelldansen"; }
    { major = 905; name = "TSTFISH"; file = "905_TSTFISH.ts"; }
    { major = 906; name = "TESTHD"; file = "mpeg2/906_TESTHD.ts"; }
  ];
  serviceId = channel: toString channel.major;
  service = channel: {
    id = serviceId channel;
    inherit (channel) name;
    long_name = channel.longName or channel.name;
    channel = "${serviceId channel}.1";
    source_id = channel.major;
  };
  input = channel: {
    id = serviceId channel;
  } // (if channel ? hls then {
    kind = "hls";
    url = channel.hls;
  } else {
    kind = "file";
    path = "${mediaMount}/${channel.file}";
  });
  program = index: channel: {
    number = index + 1;
    service = serviceId channel;
    live = serviceId channel;
    video = {
      format = "1080i29.97";
      min_kbps = 8000;
      max_kbps = 15000;
    };
    audio = [ { language = "eng"; layout = "stereo"; kbps = 192; } ];
  };
  carrier = id: port: lineup: {
    inherit id;
    destination = "udp://10.158.117.47:${toString port}";
    program = lib.imap0 program lineup;
  };
in {
  imports = [ ./totalblonder-schedule.nix ];

  services.totalblonder = {
    enable = true;
    encoderWorkerPackage = null;
    settings = {
      output = {
        # The EQAM inserts its own packets on top of our MPEG-TS.
        ts_rate = 36000000;
        self_check = true;
        interface = [ { name = "gige1"; address = "10.60.2.208"; carriers = [ 2 3 4 5 ]; } ];
      };
      video.device = "cuda";
      statmux.enabled = true;
      control.bind = "127.0.0.1:8090";
      persistence.versions = "/var/lib/totalblonder/versions.json";
      carrier = [
        (carrier 2 5900 (lib.sublist 0 2 channels))
        (carrier 3 5902 (lib.sublist 2 2 channels))
        (carrier 4 5904 (lib.sublist 4 2 channels))
        (carrier 5 5906 (lib.sublist 6 1 channels))
      ];
      service = map service channels;
      input = map input channels;
    };
  };

  systemd.services.totalblonder.serviceConfig = {
    BindReadOnlyPaths = [ "${media}:${mediaMount}" ];
    # Masking individual procfs entries prevents the decoder's user namespace
    # from mounting its own procfs. The worker installs its sandbox after that mount.
    ProtectKernelTunables = lib.mkForce false;
    ProtectKernelLogs = lib.mkForce false;
    ProtectHostname = lib.mkForce false;
  };
}
