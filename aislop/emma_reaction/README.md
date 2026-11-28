# live emma reaction

A Rust listener turns a UniFi Protect animal alarm from one camera (chosen by
its MAC in `EMMA_CAMERA_MAC`) into an animated Discord embed. The embed uses the
existing webhook avatar, a blue accent, the title **live emma reaction!**, and
the original alarm timestamp. Live alarms use the plain embed even in the TEST channel. Set `EMMA_MODE=refire`
only on a listener dedicated to replaying recordings.

## Run locally

The listener reads `.env` in its working directory. For a fresh checkout, copy
`.env.example` to `.env`, set the recorder address, Protect key and Discord
webhook.
Keep this file private (`chmod 600 .env`). The working copy has the TEST channel configured.

```sh
nix run .
```

In Protect Alarm Manager, select the **Animal** trigger on this camera and add
a custom **POST** webhook using the default alarm payload. Set the destination to
`http://HOST:8787/protect` with the listener's reachable address. This endpoint accepts unauthenticated POSTs. The local default binds to loopback. To accept Protect's
requests, set `EMMA_LISTEN` to the listener host's LAN address and port or use
an HTTPS reverse proxy. Restrict direct HTTP to the trusted LAN.
[UniFi webhook format](https://help.ui.com/hc/en-us/articles/25478744592023-Send-UniFi-Protect-Alerts-to-Web-Services-using-Webhooks)

The webhook accepts an animal or cat trigger with any device value, including a missing one.
The listener accepts JSON bodies up to 8 MiB, including extra Protect metadata.
Every accepted alarm clips that camera's feed. At startup the service finds the camera by MAC and requests its high RTSPS
stream, enabling that quality if necessary. FFmpeg keeps the last 180 video
segments (about six minutes on this camera) locally. Allow enough time for
one second of pre-roll after startup or reconnection. Animal clips start
one second before the POST body's millisecond `timestamp` and always run through six seconds
after it. The listener then waits for up to `EMMA_MAX_POST_MS` (default 15000) of footage after the
alarm and keeps the longest whole-second length that still fits the upload budget at full size and
frame rate at WebP quality `EMMA_EXTEND_QUALITY` (default 75). A busy scene stays at seven seconds;
a quiet one runs longer. The wait and the extra encoding pass delay the post. Set
`EMMA_MAX_POST_MS=6000` for fixed seven-second clips. If a rule fires late, this is relative to the alarm time.

With `EMMA_DEBUG_MODELS` set, each reaction is followed by a second message titled
**debug emma reaction!** showing the same clip with the [emmanet](../emmanet) boxes and Emma
highlighted, drawn in process (below). A failed debug clip is logged and does not affect the reaction.
Keep the recorder and listener clocks synchronized. `GET /healthz` checks the HTTP listener.

### Debug drawing (emmanet-rt, in process)

This is the way to draw the debug clip. `crates/emmanet-rt` runs emmanet without Python: the detector, the identity model and
SAM 2.1 as ONNX graphs on ONNX Runtime's CUDA execution provider, exported by
`aislop/emmanet` into `data/onnx/` together with `spec.json`, which holds every number the
runtime uses (letterbox, NMS, crop rule, thresholds, tracker, colours, ...). Set
`EMMA_DEBUG_MODELS=/path/to/emmanet/data/onnx` and the listener loads the four models at
startup, keeps them warm and draws each debug clip in process (one clip at a time, on a
blocking thread). After a clip the unused GPU arena is handed back; the loaded sessions keep
about 1.1 GB of VRAM while idle. `EMMA_DEBUG_DET=fp32` picks `det_v2.onnx` instead of the
default FP16 detector (`det_v2_fp16.onnx`, which matches infer.py's FP16 boxes more closely).
Only the shown part is drawn: from the clip's start, and the drawing stops at the length the
reaction chose as soon as it is known, so `debug.mp4` starts at the clip and the WebP pieces read
it from 0. It runs at the footage's measured frame rate (MPEG-TS segments of a camera that drops
frames on a 24 fps grid say 24 where there are 20), so the debug clip keeps the reaction's timeline.

Faster engines, off by default (spec 0.4.0's optional graphs; each passes the parity test):
`EMMA_DEBUG_SAM=fp16` loads the FP16 SAM encoder, `EMMA_DEBUG_ID=fp16` the FP16 identity graph,
and `EMMA_DEBUG_TRT_CACHE=DIR` runs the SAM encoder on ONNX Runtime's TensorRT execution provider
with its engine cached in `DIR` (a state directory such as `~/.cache/live-emma-reaction/trt`, not
the repository). Together they make the debug drawing about 3-4x faster on a shared GPU and cut its
peak VRAM from ~5.8 GB to ~2.0 GB (idle ~1.2 GB). TensorRT 11 builds strongly typed, so the
encoder is FP16 only with `EMMA_DEBUG_SAM=fp16`. The first start without a cached engine builds
it (~2 min on a busy GPU, ~1.7 GB VRAM) before the models count as loaded; the plain reaction never
waits for it. The cache directory is keyed by the ONNX Runtime library's store path and the model
file, so an ORT/TensorRT/CUDA update or a new model builds afresh and older engines of that model
are deleted; remove the directory to force a rebuild.
If the directory, ONNX Runtime or the GPU is missing, the listener logs
`debug models disabled: <reason>` and falls back to `EMMA_DEBUG_CMD` (or no debug clip); the
plain reaction never depends on them. ONNX Runtime is loaded at run time from
`ORT_DYLIB_PATH`, which the package wrapper and the dev shell point at nixpkgs' CUDA build.

Fallback only: when `EMMA_DEBUG_MODELS` is unset or its models fail to load, the listener runs
`EMMA_DEBUG_CMD SOURCE OUTPUT` instead, if set. `scripts/debug_emmanet_rt.sh` is such a command
(emmanet-rt, models loaded per call) and `scripts/debug_emmanet.sh` the old Python one (an
emmanet checkout, its Python dev shell and a GPU). Neither is needed with `EMMA_DEBUG_MODELS`;
once the `EMMA_DEBUG_CMD` fallback is removed from the listener, both scripts are dead.

The CLI does the same from the command line:

```sh
emmanet-rt annotate SOURCE OUTPUT --models DIR        # one debug clip
emmanet-rt image a.png b.png --out DIR --models DIR    # stills: annotated png, masks, JSON
emmanet-rt probe MODEL.onnx [--cpu] [--strict]         # where ORT puts the nodes, timing
```
Every model load logs ORT's node placement (CUDA vs CPU; shape ops go
to the CPU on purpose), and any spec value that had to fall back to a built-in default.

Parity with emmanet's Python pipeline is a test: `cargo test --release -p emmanet-rt --test parity
-- --nocapture` compares against `data/onnx/fixtures` (53 stills and a 200-frame clip) and
writes the measured distributions to `target/tmp/parity.json`; it is skipped when the
directory is absent (as in the Nix sandbox). `EMMANET_ONNX_DIR`, `EMMANET_RT_CPU=1`,
`EMMANET_RT_DET=fp32`, `EMMANET_RT_SAM=fp16`, `EMMANET_RT_ID=fp16` and
`EMMANET_RT_TRT_CACHE=DIR` change what it runs (the CLI reads the same variables, or
`--sam-fp16`, `--id-fp16`, `--trt-cache DIR`).

The encoder fits the image within 1920×1080 without upscaling, caps the frame rate at 24 fps, and
searches for the highest WebP quality that fits the upload budget. A difficult
clip can go down to quality 50 before losing frame rate, then resolution.
The default budget is 10 MiB. Set `DISCORD_UPLOAD_BYTES` to the limit of the
destination channel if different. Clips have no audio. Live requests return
202 while encoding continues. Up to eight jobs can hold clips and two encode
at once. A full queue returns 503. Duplicate IDs (or timestamps for alarms
without IDs) are suppressed in memory. An animal trigger with the exact Protect
Test button placeholder `eventId: "testEventId"` bypasses deduplication and
posts a labeled camera preview each time. Check the journal for delivery failures.
Protect's `animal` label covers more than cats; the live service follows that
trigger. Visual verification was used for the historical test posts.

## Protect access

The API key on this setup can read camera information, subscribe to new
detection events, and request the high stream. Generate keys at
[UniFi Site Manager](https://unifi.ui.com/). A minimal read-only check is:

```sh
source .env
curl --fail --silent --show-error \
  --header "X-API-Key: $PROTECT_APIKEY" \
  "https://$PROTECT_IP/proxy/protect/integration/v1/meta/info"
```

Use a trusted recorder certificate for production. This recorder currently has a
self-signed certificate. The local `PROTECT_INSECURE=1` skips verification for
the local Protect API and RTSPS stream. For the curl example, supply `--cacert` with your trusted
certificate or use `--insecure` for a trusted-LAN test.

The public integration API lists a live event subscription. Historical search and
recording export use separate session-authenticated endpoints. The live service
uses just the integration key. [Protect API](https://developer.ui.com/protect)

## Replay and test

```sh
nix develop
cargo test            # the whole workspace; parity runs when ../emmanet/data/onnx exists
cargo test --test smoke -- --nocapture   # only the end-to-end test
cargo clippy --workspace --all-targets
cargo build
```

`tests/smoke.rs` starts the actual listener (refire and live mode) on synthetic 60 fps video,
sends it Alarm Manager POSTs and checks what reaches a local fake Discord multipart receiver:
the 1920×1080 canvas, the frame count and cap, the 7 s duration, the TEST labels, duplicate
suppression, the Protect Test placeholder and irrelevant trigger handling. `tests/tools.rs`
runs `emma-tool` on synthetic exports. Both use only loopback and need `ffmpeg` on PATH; without
it they print SKIP, except under `EMMA_TEST_FFMPEG=require`, which `nix build` sets (its check
phase runs them with FFmpeg). The listener under test gets a clean environment and a working
directory without `.env`, so it never reaches Protect, Discord or the GPU.

To replay archived Protect events, set `PROTECT_USER` and `PROTECT_PASS` in
`.env` to a console user that may view recordings (give it no more than that),
or set `PROTECT_COOKIE` to a session Cookie header. Run these commands in a
shell with the `.env` variables exported, and choose a new directory outside
the repository. Archive endpoints can vary with Protect firmware. `emma-tool` (in the package and
`target/*/emma-tool`) reads credentials only from the environment and never prints or writes
them; it logs in once per run and does not retry a refused login. Output directories must not
exist and are created with mode 0700.

```sh
source .env
emma-tool history                                      # animal events of the last week: ID and start
emma-tool history --event EVENT_ID --out /private/path/to/review
```

`--event` exports the event's video (from 3 s before to 8 s after it) as `review.mp4`, copies it
to `0.ts` with a `live.m3u8` dated from the end of the export (an `EMMA_BUFFER`), and writes the
Alarm Manager POST as `alarm.json`. An export that does not reach the pre-roll is refused.
A longer continuous export (e.g. downloaded from Protect) becomes an `EMMA_BUFFER` with

```sh
emma-tool export-buffer EXPORT.mp4 --start 2026-11-26T19:10:00-08:00 --out /private/path/to/buffer
```

where `--start` is the wall-clock time of the export's first frame, with its UTC offset.

Watch `review.mp4` to confirm a cat is visible. Start a separate test listener
with the exported clip and POST its matching alarm:

```sh
EMMA_MODE=refire EMMA_BUFFER=/private/path/to/review EMMA_LISTEN=127.0.0.1:8788 nix run .
# From another shell with .env sourced:
curl --fail-with-body --json @/private/path/to/review/alarm.json \
  "http://127.0.0.1:8788/protect"
```

The response is Discord's message ID. Refire mode waits for the encode and upload.

## systemd user service

At production cutover, build the package, install the secret configuration, and
set the production webhook, LAN listen address and `EMMA_MODE=live` in the
installed environment file. The flake output includes the user unit and wraps
the binary with its FFmpeg dependency.

```sh
install -d -m 700 ~/.config/live-emma-reaction ~/.local/share/live-emma-reaction
install -d ~/.config/systemd/user
nix build -o ~/.local/share/live-emma-reaction/package
install -m 600 .env ~/.config/live-emma-reaction/.env
ln -sfn ~/.local/share/live-emma-reaction/package/share/systemd/user/live-emma-reaction.service \
  ~/.config/systemd/user/live-emma-reaction.service
# After configuring the production destination and Protect alarm:
systemctl --user daemon-reload
systemctl --user stop live-emma-reaction-test.service  # if the temporary TEST listener is running
systemctl --user enable --now live-emma-reaction
journalctl --user -u live-emma-reaction -f
```

For startup before login, the account needs systemd user lingering enabled.
