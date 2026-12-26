# live emma reaction

A Rust listener turns UniFi Protect animal alarms into animated Discord clips from the camera that saw the animal. The embed uses the
existing webhook avatar, a blue accent, the title **live emma reaction!**, and
the original alarm timestamp. Live alarms use the plain embed even in the TEST channel. Set `EMMA_MODE=refire`
only on a listener dedicated to replaying recordings.

## Run locally

The listener reads `.env` in its working directory. For a fresh checkout, copy
`.env.example` to `.env`, set the recorder address, Protect key and Discord
webhook. Set `EMMA_DEPLOYMENT=test` to read `DISCORD_WEBHOOK_TEST`, or
`EMMA_DEPLOYMENT=prod` to read `DISCORD_WEBHOOK_PROD`. Standalone listeners
without a deployment name still read `DISCORD_WEBHOOK`. Keep this file private
(`chmod 600 .env`).

```sh
nix run .
```

To run several cameras on one listener, set the complete pool in its environment
file. For example, using sample MACs for the original camera and the cat bed:

```sh
export EMMA_CAMERA_MACS=02:00:00:00:00:01,02:00:00:00:00:02
```

To add a camera, append its Protect MAC to each instance's pool, restart the
affected listeners, and include it in their Protect alarms' camera scopes.
Cameras within an instance share its listener port, Discord webhook and encoder settings.

In Protect Alarm Manager, select the **Animal** trigger for the chosen cameras and add
a custom **POST** webhook using the default alarm payload. Set the destination to
`http://HOST:8787/protect` with the listener's reachable address. This endpoint accepts unauthenticated POSTs. The local default binds to loopback. To accept Protect's
requests, set `EMMA_LISTEN` to the listener host's LAN address and port or use
an HTTPS reverse proxy. Restrict direct HTTP to the trusted LAN.
[UniFi webhook format](https://help.ui.com/hc/en-us/articles/25478744592023-Send-UniFi-Protect-Alerts-to-Web-Services-using-Webhooks)

With `EMMA_CAMERA_MACS` set, each animal or cat trigger's `device` selects the feed by
MAC. Case, colons and dashes are optional. Missing or unknown devices are skipped,
including on Protect Test previews. A POST with multiple matching cameras clips
each one once, and a POST with no matches returns 204. With the pool variable
unset, the existing `EMMA_CAMERA_MAC` setup still clips its single feed even if
the alarm has a missing or unrelated device.
The listener accepts JSON bodies up to 8 MiB, including extra Protect metadata.
Every accepted alarm clips that camera's feed. At startup the service finds each configured camera by MAC and requests its high RTSPS
stream, enabling that quality if necessary. Each feed reconnects independently.
FFmpeg keeps the last 180 video segments per camera (about six minutes on the original camera). Allow enough time for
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
By default the listener runs inference on every source frame and encodes the debug WebP
at the camera's measured frame rate. Both attachments show the same duration.
For faster inference, set `EMMA_DEBUG_FPS` to a positive integer to sample before
detection, identity scoring and mask generation. Unset it or set it to 0 for full rate.

With a 4 fps cap on an RTX 3090 with ready models, cached TensorRT and already-buffered food-bowl footage,
the complete nine-second debug attachment reached a loopback receiver in **3.10–3.25 s**
across six requests (two fresh listeners). Full-rate debug took 8.98–9.50 s across two
baseline requests. Each sampled animation contained 36 frames. On the infrared replay at an
8.3 MB limit, the seven-second debug WebP was ready in **3.85–3.98 s** and arrived in **5.37–5.51 s**
across six requests. Its plain attachment needed a lower-quality encode to fit. The debug encoder can start as
soon as the duration is known and its upload follows the plain receipt. Plain attachments
matched the full-rate references byte for byte on both cameras. These timings exclude live
footage collection and Discord network latency.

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

A warm 3090 replay of nine seconds from the food-bowl clip (181 frames, 185 cat boxes and
185 masks) used the same weights, cached TensorRT SAM encoder, FP16 identity, 10 MiB budget
and a loopback receiver for both listener builds. Runs were interleaved old/new/new/old.
The plain attachment arrived in 2.21 s before and 2.18 s after. The debug attachment
arrived in 15.52 s before and 14.19 s after. Both WebPs matched byte for byte across all four runs.

| stage in the updated listener | elapsed from replay request |
|---|---|
| plain WebP at quality 75, nine parallel one-second pieces | 0.01–2.00 s |
| annotate and encode the debug MP4, overlapping the plain post | ready at 9.66 s |
| debug WebP at quality 75, over budget | 9.66–11.89 s |
| debug WebP at quality 60, fits | 11.89–14.02 s |
| loopback receiver finishes reading debug attachment | 14.19 s |

Mask drawing fell from 3.39 to 2.06 s. The listener also starts WebP encoding as soon as the
annotated MP4 is complete while the model lock protects GPU arena cleanup. The replay already had
the source footage on disk. Live recording waits, internet latency and Discord processing are
additional. Raw replay and precision measurements are in
`../emmanet/runs/foolers_v3/calico_handoff/performance.json`.

The camera runtime can optionally require two consecutive positive video frames on the same track.
The `tracker.confirm_emma` boolean in the model spec defaults to false. With it enabled a new
positive track first displays the cat label, with its score, then Emma after the next positive
frame. A gap starts confirmation again. Still-image prediction uses the original score directly.
Protect animal events continue to trigger the plain reaction independently of these video labels.

Set `tracker.persist_emma` to `true` in a copy of the model directory's `spec.json` to try
persistent video labels with `emmanet-rt annotate SOURCE OUTPUT --models DIR` or
`EMMA_DEBUG_MODELS=DIR`.
The setting defaults to false. When enabled, it takes precedence over `tracker.confirm_emma`.
The tracker uses the identity cutoff already calibrated for the model.

- A cat earns a persistent label after at least three consecutive above-cutoff crop scores
  spanning half a second. If the rolling score still falls below the cutoff, acquisition
  takes a full second of consecutive positives. At higher frame rates, three very clear
  consecutive views can display the name earlier. Each must score halfway from the cutoff to 1 or higher, and
  the track average must also pass. These early labels expire on a weak view.
- Once confirmed, a cat can keep its name through uncertain views for up to eight seconds
  since its last above-cutoff crop. A crop below `identity.unsure_cut` or a missing identity
  score releases it immediately. The overlay adds `(held)` on an uncertain crop. The
  displayed percentage is still the rolling crop score.
- A held identity follows a box only when the previous track and current detection are each
  other's best spatial match, with IoU at least 0.5 and a lead of at least 0.1 over the
  runner-up on both sides. A confirmed track can bridge a missed observation if at most
  half a second elapses between detections. The overlay draws boxes only on observed frames.
  Each clip starts with fresh tracks.

The listener prepares the next detector batch on the decoder thread. When the in-process
annotation follows an extended 1080p Q75 reaction using at least 90% of the byte budget,
one FFmpeg filter graph can feed both the Q75 probe and a speculative Q60 encoder. The existing
quality search uses the measured sizes and may discard Q60. Ordinary reactions and external
debug commands follow the single-quality search.

A second food-bowl benchmark compared these changes with the preceding build, using the same
loopback receiver, weights and 10 MiB limit. Four listener processes ran in old/new/new/old
order, with two requests each. Model loading and footage collection preceded the measurement.
First debug receipt improved from 14.61 to 12.20 s, repeat receipt from 13.66 to 11.82 s.
Plain repeat receipt was 2.15 s for both. All eight pairs of attachments were byte-identical.
On a separate infrared camera replay at an 8.3 MB cap, the listener picked a seven-second clip;
both attachments matched byte for byte. That single old/new pair took 5.53/5.12 s for plain
and 13.21/12.60 s for debug. Raw timings and the source-level breakdown are in
`../emmanet/runs/foolers_v3/local_accuracy_speed/`.

On repeated CUDA video requests the listener now uses one detector session for full batches
and one for the final short batch. Keeping their real shapes preserves each session's
cuDNN convolution plans between requests. The mask upscaler reuses horizontal blends across
adjacent rows, and Linux FFmpeg pipes request up to 1 MiB for raw RGB frames.

On the same 3090 food-bowl replay the median repeat debug receipt fell from **11.82 to
9.02 s (23.7%)**, across six repeats per build. The annotated MP4 was ready at 6.26 s.
The first request after model load took 12.34/11.95 s (previous/revised); the plain
attachment on repeat took 2.16/2.49 s while annotation ran alongside it. Post-receipt
GPU memory typically rose from 1,252 to 1,316 MiB. Infrared repeat debug receipt fell
from 12.80 to 10.47 s across two repeats per build. Both attachments matched byte for byte
on both cameras, including a switch from bowl to infrared and back in one listener.
Per-request timings, source hashes and attachment hashes are in
`../emmanet/runs/foolers_v3/local_accuracy_speed/debug-replay.json`.

The listener also prepares the full CUDA detector batch while loading the identity and SAM
models. It takes the camera geometry from the most recent closed recorder segment, using a
1920×1080 hint if the buffer is empty. Once the plain encoder selects a duration, the
listener prepares the first partial batch alongside annotation. Real inference uses the
actual decoded frames and dimensions, including when the source ends early.

Fresh-process replays on the same 3090 and cached TensorRT engine measured the following
median seconds from trigger to complete debug attachment at the loopback receiver.

| first event | previous | revised | fresh processes per build |
|---|---:|---:|---:|
| food bowl, models ready | 12.83 | 10.04 | 4 |
| infrared, models ready | 13.31 | 11.26 | 2 |
| food bowl, trigger at HTTP startup | 13.91 | 11.67 | 2 |

On the food-bowl ready trials, model readiness took 1.35/2.16 s and the plain attachment
took 2.17/2.39 s. A separate run sampled process GPU memory every 150 ms. Startup peaked
at 1,148/1,520 MiB and the first request at 2,428/2,262 MiB. Both WebPs matched their
references across the camera replays. Per-request timings and hashes are in
`../emmanet/runs/foolers_v3/local_accuracy_speed/first-debug-replay.json`.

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

The plain encoder fits the image within 1920×1080 without upscaling and caps playback at 24 fps.
It can reduce WebP quality to 50, then frame rate and resolution to fit the upload budget.
Debug encoding keeps its frame rate throughout. It lowers quality and then tries
720p or 360p as needed. If none
fits, the listener logs the debug failure and still delivers the plain clip.
The default budget is 10 MiB. Set `DISCORD_UPLOAD_BYTES` to the limit of the
destination channel if different. Clips have no audio. Live requests return
202 while encoding continues. Up to eight jobs can hold clips and two encode
at once. A full queue returns 503. Duplicate IDs (or timestamps for alarms
without IDs) are suppressed per camera in memory. An animal trigger with the exact Protect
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

For tagged-clip regressions, run `cargo test --release --locked --workspace tagged_tests -- --nocapture`.
The synthetic clip needs only FFmpeg. Two moving cats have different identity scores,
detector confidences and track IDs. The test decodes the final WebP and checks the text
and colour on each cat on every frame, including when the detector ordering reverses.

The camera replay uses the labeled walk in `../emmanet/data/onnx/fixtures/clip`.
It checks the seven-second window starting at 2 s, sampled at 4 fps. The expected
Emma boxes and scores are pinned in `tests/fixtures/emma-walk.json`. Boxes and the two
mask checkpoints require 75% intersection-over-union. Scores can vary by 0.08 and the
entry/exit samples have a grace interval. The same track ID must follow Emma through the
positive interval. The decoded WebP must show her caption there and keep the empty
intervals clear. One caption is also compared to an independent annotated image with
a four-pixel alignment allowance.

The camera replay skips when the default models are absent. Set `EMMANET_ONNX_DIR`
explicitly to require it, including when testing candidate weights against the reference
footage. It honors the device and precision settings used by the parity test above.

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

With a pool, set `EMMA_CAMERA_MAC` to select one camera for `emma-tool history`.
For a multi-camera replay, set `EMMA_BUFFER` to a directory with one subdirectory
per MAC (uppercase without separators), each containing its own `live.m3u8` and segments.
For the single-export example below, leave `EMMA_CAMERA_MACS` unset in the replay
listener's environment and its `.env`.

Watch `review.mp4` to confirm a cat is visible. Start a separate test listener
with the exported clip and POST its matching alarm:

```sh
EMMA_MODE=refire EMMA_BUFFER=/private/path/to/review EMMA_LISTEN=127.0.0.1:8788 nix run .
# From another shell with .env sourced:
curl --fail-with-body --json @/private/path/to/review/alarm.json \
  "http://127.0.0.1:8788/protect"
```

The response is Discord's message ID. Refire mode waits for the encode and upload.

## Backfill missed events

`emma-tool backfill` delivers recorded animal events that the listener missed. It reads the
events and their footage from the recorder's archive, so it needs `PROTECT_USER` and
`PROTECT_PASS` (or `PROTECT_COOKIE`) for an account that may view the cameras and play back
their recordings. It stops with an error if the account cannot view one of them, because the
recorder answers such a search with an empty list. Run it with the instance's environment:

```sh
set -a
source /private/path/to/protect-account.env    # PROTECT_USER, PROTECT_PASS
source ~/.config/live-emma-reaction/prod/.env  # cameras, recorder, webhook
set +a
export EMMA_DEPLOYMENT=prod
export EMMA_DELIVERED=~/.local/state/live-emma-reaction-prod/delivered.jsonl
range="--from 2026-11-26T19:10:00-08:00 --to 2026-11-27T08:00:00-08:00"
nice emma-tool backfill $range                   # dry run: the events, and counts per day and camera
nice emma-tool backfill $range --gap 180         # thinned out: per camera, one event in 3 hours
nice emma-tool backfill $range --post --limit 1  # the oldest one; check it in the channel
nice emma-tool backfill $range --post            # the rest
```

Keep the same range and `--gap` from one run to the next, so that each run picks the same events.

The clips are cut and encoded like live ones, without debug clips, and posted oldest first.
Each embed carries the time of the event and a small **backfill** note.

`EMMA_DELIVERED` names the record of what the instance has posted. The systemd service sets it,
and the listener and backfills both append to it, so an event that was delivered live or by an
earlier backfill is not posted again. Clips posted before the listener had this record are not
in it: choose a range that leaves them out. One backfill runs at a time per record.

- Discord's rate limits are waited out.
- An event without usable footage is reported and skipped. The next run tries it again.
- If Discord refuses a post, the run stops. The next run continues with that event.
- If the connection breaks during an upload, the clip may be in the channel already. The run
  stops, and later runs skip that event. If it is not in the channel, delete its last line from
  the record to have it posted.

## systemd user services

`live-emma-reaction@prod` and `live-emma-reaction@test` run independently.
Each has its own package symlink, private configuration, recorder buffers and
listener. Put a mode-0600 `.env` in each instance's configuration directory.
Both need their camera pool, Protect integration key and `EMMA_MODE=live`.

| instance | `EMMA_LISTEN` | alarm webhook | Discord variable | clips |
| --- | --- | --- | --- | --- |
| prod | `0.0.0.0:8788` | `http://10.60.2.209:8788/protect` | `DISCORD_WEBHOOK_PROD` | plain |
| test | `0.0.0.0:8787` | `http://10.60.2.209:8787/protect` | `DISCORD_WEBHOOK_TEST` | plain and debug |

Set `EMMA_LISTEN` for that instance and configure
`EMMA_DEBUG_MODELS` only in test. In Protect Alarm Manager, point **live emma reaction**
and **test emma reaction** at their respective listeners using a custom POST to
`/protect` on the same two-camera animal scope. Allow the recorder through the
host firewall on both ports.

`EMMA_LISTEN` can name one address of the host, or `0.0.0.0` for all of them. A listener on one
address keeps running when that address leaves the host, but receives nothing. It then logs
`listen address ... is gone from this host: alarms cannot arrive`. On `0.0.0.0`, make sure the
firewall lets only the recorder in, on VPN interfaces too. The alarms still name one address, so
reserve it for the host in DHCP.

```sh
for instance in prod test; do
  install -d -m 700 ~/.config/live-emma-reaction/"$instance" ~/.local/share/live-emma-reaction/"$instance"
  nix build -o ~/.local/share/live-emma-reaction/"$instance"/package
done
install -d ~/.config/systemd/user
install -m 644 ~/.local/share/live-emma-reaction/test/package/share/systemd/user/live-emma-reaction@.service \
  ~/.config/systemd/user/
systemctl --user daemon-reload
# Once the per-instance .env files are ready, retire an existing singleton on 8787.
systemctl --user disable --now live-emma-reaction.service  # when migrating
systemctl --user enable --now live-emma-reaction@{prod,test}.service
```

For startup before login, the account needs systemd user lingering enabled.
