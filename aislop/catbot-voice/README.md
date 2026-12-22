# catbot voice

a typescript voice bot for discord channel `1576746845470990527` on
sea420-desktop. discord sends the configured user's audio to a local livekit
room. a second participant answers with openai realtime when an api key is configured, or publishes the incoming audio back in echo mode. the bot
plays the returned track in discord. use headphones to avoid acoustic feedback.

## local configuration

edit `.env` in this directory. it is private to your user and ignored by git.
set `DISCORD_BOT_TOKEN` to catbot's existing bot token and
`DISCORD_CONTROLLER_ID` to your own numeric discord user id. the channel and
local livekit credentials are already set on sea420-desktop. for spoken replies, set `OPENAI_API_KEY` in the same file and restart the service.
the default is `gpt-realtime-2.1`; `OPENAI_REALTIME_MODEL` overrides it.
openai realtime handles the controller's audio and voices replies in a playful catgirl
style. after three quiet seconds waiting on sol, catbot can play a short recorded hum.
for longer requests, the same realtime model speaks short first-person updates in marin’s voice based on
sol’s public commentary, provider-generated reasoning summaries when available, plan steps, or tool status.
the pinned Codex adapter labels summary events at their source. unmarked thinking and opaque redactions
are skipped. while you’re quiet, catbot checks roughly every ten seconds and gives a brief waiting
update after about twenty to thirty seconds without news. the final answer comes through the same call.
the API key is billed to its API organization. caller transcription uses `gpt-4o-mini-transcribe` on the same API account. use `CATBOT_VOICE_MODE=echo` for the audio diagnostic.

catbot joins quietly. casual conversation and playful sounds stay in the realtime audio session.
for quick questions like “how much ram is available?” and “how many sessions are
open?”, realtime reads the host directly and gives the number first. “free” normally
means the memory available to applications, including reclaimable cache. asking
for completely unused ram gives the kernel's free-memory reading.
if speech detection misses a short sound from the controller, catbot briefly buffers the clip
in memory and lets realtime hear it with computer tools disabled for that reply.
when realtime understands a request but is unsure of the answer or how to carry it out, it consults sol across all topics.
explicit requests for sol, verification, and computer work also go to the persistent sol session with
the request, relevant audio context, and up to eight recent text messages. sol runs `gpt-6.2-sol` at low reasoning effort
through the local Codex ACP adapter, using the host user's Codex login. say “let opus drive”, “switch the voice model to astra”, or “who’s driving?” during a call.
a request for a harness alone selects opus for claude and sol for codex. a one-off
assignment such as “have opus review this diff” launches a worker. switches take effect
after the harness confirms the model. each model resumes its own thread when selected
again. the active selection, watches and focus persist across calls and service restarts.
the first request to a new driver includes the last eight available dialogue messages at switch time, a brief spoken-context summary when needed, and the current call context. every execution turn identifies the Discord caller, the active model and its desktop role. pending handoffs survive restart with local transcripts enabled and stay in memory when transcript logging is off. realtime keeps speaking
in the same voice. claude uses the local claude agent acp adapter and the host claude login.
the active driver can use
the local orca CLI to manage coding sessions when asked. leaving closes the
realtime call. catbot connects the saved execution driver on the first execution
request, or when you switch drivers. a handshake can take up to twenty seconds.
once connected, the driver stays attached across hangups and resumes its saved
thread on first use after a restart. catbot stores the active model, pending model handoff and per-model ACP thread pointers in
`<controller-workspace-hash>.voice.sqlite` under `$XDG_STATE_HOME/catbot-voice`
(default `~/.local/state/catbot-voice/`). the scope includes the controller and
`CATBOT_WORKSPACE` (default `~/nepeat`). the first open imports existing
`.driver` and `.thread` files in a single transaction. after commit, catbot
removes the legacy `.driver` file that could contain a handoff. watches and focus
continue to use the adjacent `.watches.sqlite` database.

with local transcripts enabled, catbot saves the last eight completed caller
and assistant messages (up to 750 characters each). when the daemon reconnects
to the same Discord voice session, realtime quietly receives those messages
before the next utterance. a new caller session or channel starts fresh.
turning off local transcripts clears the saved dialogue and pending handoff
on the next open. the checkpoint contains text only. live audio reconnects,
and an interrupted tool request requires checking its outcome before retrying.
the host Codex CLI on sea420-desktop lives at `/etc/profiles/per-user/erin/bin/codex`.

ask “when does my next codex reset credit expire?” or “when do codex and claude
reset?” catbot reads the signed-in CLIs directly. it can give dates for automatic
usage-window resets and for individual codex credits. checking them does not
spend a credit or start a model turn in either subscription.

### asking catbot to look at one still

start the request with **“catbot, share one image with openai”** and name the image
in the same utterance. for example, “catbot, share one image with openai and
tell me which line peaks first in the plot sol just generated.” this authorizes
sending that still to openai for this reply. everyone in the discord channel can
hear the answer. the discord/livekit bridge continues carrying audio in both directions.

catbot checks the controller's final transcription against the current audio item
and the realtime `ask_sol` call. the tool's `requestStill` flag alone grants
nothing. sol receives the caller's transcribed selection and one local upload
slot. a new utterance, hangup, disconnect, tool cancellation, or two-minute
deadline revokes the grant. each fresh sol prompt can accept one still. steering
an already running sol turn and asynchronous session watches carry text only.

#### local helper invocation

sol receives a private named pipe in its workspace. to send the caller-selected PNG
or JPEG, sol sets `image` to that file and `pipe` to the granted pipe, then runs
`timeout 10 dd if="$image" of="$pipe" conv=nocreat status=none`. this works with
the existing codex sandbox. the pipe carries bytes in memory and accepts one writer.
catbot validates the still before attaching it and removes the pipe and its private
directory when the turn ends. the workspace must be writable to create the pipe.

the same grant also contains structured socket metadata. a trusted helper
running as the same unix user in the same filesystem namespace can use the
provided `socket` value as `$socket`. set `$image` to the **caller-selected** local
file and set `$mime` to `image/png` or `image/jpeg`. if the selection is unclear,
ask the caller. complete the upload before returning the normal text answer.

```sh
curl --disable --noproxy '*' --unix-socket "$socket" --max-time 10 \
  --fail --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  --request PUT --header "Content-Type: $mime" --data-binary "@$image" \
  http://localhost/still
```

a 204 means catbot validated and staged the image locally. the helper returns a
text fallback even after a 204. catbot sends the image only after sol successfully
finishes its own turn. the endpoint uses a random mode-0700 directory, a unix
socket, a required content length and one in-memory slot. the bridge never opens
a path or fetches a URL found in model text. the same unix account is the trust
boundary. remote helpers, other users and shared hosting are outside this implementation.

the stage accepts a single PNG or JPEG up to 4 MiB, 8 million pixels and 4096
pixels per side. it decodes and re-encodes the pixels as a metadata-free JPEG
up to 1600 pixels per side. catbot removes the socket at turn completion or
revocation. a process crash can leave a directory or pipe entry on disk.
image bytes stay out of ACP prompts, progress, tool results and local transcripts
when using this protocol. the helper should keep binary data out of its own logs.

#### realtime support and ordering

the installed `@livekit/agents` and `@livekit/agents-plugin-openai` are both
`1.11.0`, with `openai` locked at `6.49.0`. the plugin re-exports the agents
OpenAI realtime websocket adapter. its model type accepts the configured
`gpt-realtime-2.1` string and its user-message type accepts `input_image`.
openai lists image input and audio output for this exact model. the realtime
protocol takes a PNG or JPEG data URI in the image part.
[model capabilities](https://developers.openai.com/api/docs/models/gpt-realtime-2.1) ·
[realtime user items](https://developers.openai.com/api/reference/resources/realtime/server-events)

1. the filler scope finishes. catbot sends one `conversation.item.create` user
   message containing the normalized `input_image` over the active realtime socket.
2. catbot waits up to three seconds for `conversation.item.added` (or the older
   `created` spelling) with its exact item ID. only an acknowledgement yields
   `image: attached`. invalid, missing or rejected input yields the helper text
   with `image: unavailable`.
3. livekit commits the text-only `function_call_output` and schedules the
   usual `response.create`. interruption stays with the existing speech handle.
   catbot requests deletion of the image item on completion or revocation and
   keeps only a text label in the SDK's reconnect history. deletion concerns
   conversation context and does not establish a provider retention policy.

image handoff requires caller transcription, the verified model, the standard
openai endpoint, and realtime wire debugging disabled. other configurations
keep the voice and text paths. a missing or late final transcript can therefore
produce a text fallback. existing calls without an attachment still return
the ordinary `{ reply }` tool result.

run `npm run build` followed by `node --test test/*.test.mjs` for local
verification. the still tests use generated pixels, a mock ACP helper and
a loopback websocket in place of openai. `nix-build --no-out-link` checks the
service package without updating the checkout's service executable link.

### local work monitor

from this project directory run `./result/bin/catbot-voice watch`. leave the
terminal open or attach it in tmux. the window refreshes every three seconds
and shows the selected driver, the last execution request’s actual destination
or attempted handoff, its receipt, the latest public update available, and every
listed agent catbot started.
redirecting the command prints a single snapshot. the monitor reads local
state and the Orca roster. it can run between voice calls.

implicit follow-ups use the focus, recently announced session, or sole watched
session captured when the caller started speaking. a later focus change cannot
redirect that follow-up. an ambiguous or missing destination requires a name.

### session watches and routing

when a request amounts to a new project, sol launches a persistent orca session in the current
workspace and submits the project brief. codex is the default, and you can ask for claude.
say “have luna review this diff” or “ask opus to design the importer.” catbot uses the
chosen model for the new worker and reports the selection from orca's provider hook
when available. codex choices are astra (6.2), sol (6.2), and luna (6). claude choices
are mythos or fable (5.2), opus or sonnet (5.6, or 5.5 by number), and haiku (5.5). the execution driver defaults to low-effort sol. a model name alone is enough to select its provider. a spoken
version or provider (“claude opus 5.5”) selects that exact model; a version or
provider that does not match is refused with a question, never swapped for another model.
the realtime layer passes the named worker to sol as a separate `worker` field, and
caller transcription gets the worker names as a vocabulary hint.
without a named workspace, orca picks the workspace containing the tool's current
directory. a spoken workspace name is resolved before launch: the current workspace
(or the registered worktree containing it) wins, any other name must match exactly
one live orca workspace, and an unknown or ambiguous name is asked about instead of launched.
new projects open as native orca chats, in the background of their workspace.
follow-ups reach a chat by session id with `orca agent send`. they queue behind its
current turn, or steer that turn when you ask to redirect it. terminal agents only
accept orchestration mail from a live orca terminal, so a follow-up to one from the
headless service reports that it is unavailable and sends nothing. catbot never types
into the pane or borrows another sender. a successful send is reported as queued or
steered, not as read. if orca falls back to a terminal for a launch, the receipt says so.

one request can start several agents: “have opus fix the parser and luna write the
docs.” each assignment gets its own worker, workspace and launch id. a retry replays
the same launch, and reusing an assignment number for other work is refused. when a
request starts several agents none of them takes the focus, so name the one you mean.
at most six agents started by voice run at once. `CATBOT_MAX_AGENTS` changes the
limit, and finished agents do not count. the orca CLI cannot close a chat, so close
finished tabs in orca.

ask “what’s everyone doing?” at any time. realtime reads the roster directly, even
while sol is busy, and starts with any agent that needs you.

separate requests take turns with the driver and each gets its own answer. a
correction to the running request steers it. after eight seconds a request moves to
the background so you can keep talking, and its result is spoken when the call is
idle. image requests stay in the foreground.

catbot gives it a short title and focuses it for voice follow-ups when watches are active.
spoken launch confirmations use the friendly model name and checkout name.
ask for the full path or exact model id when you need to copy it.
an unrelated new project gets its own session. follow-ups continue in the existing one.

on the first voice connection catbot quietly records the local Orca sessions already
open. it discovers new sessions and checks for changes every five seconds while you
are in voice. it announces sessions that become blocked, waiting, or done. say
“focus the compiler session” to hear brief public reply excerpts, state changes and periodic check-ins while it is working.
“run the tests again” goes to the focused session. “what changed?” reads its status.
a clearly named session or reference to a specific update takes precedence. without
focus, a single recent announcement or a sole watched session can resolve a follow-up.
catbot asks when the destination is ambiguous.

say “rename the focused session to catbot voice” to update its Orca title.
focus and watches follow the session ID through a rename. a split terminal uses a
pane title where the Orca host supports it.

focus, muted sessions and the last delivered state live in a private SQLite file
beside the voice state database. after a restart or rejoin, catbot compares the new
snapshot with that state and reports relevant changes when you are quiet. a watch
can recover the latest state seen by Orca. intermediate transitions between
snapshots may pass unheard. an announcement interrupted before its checkpoint can
be repeated. a session that becomes blocked or waiting is announced first, after three
quiet seconds. other updates wait for twelve seconds of quiet after either
side speaks, share a sentence where they can, and include the public result of agents catbot started, while the roster and opted-in milestones continue to be checked.
say “mute that session”, “clear focus”, “stop watching”, or “watch
all sessions again” to change the saved settings.

each voice call writes a private, timestamped JSONL text file under
`~/.local/state/catbot-voice/transcripts/<controller-and-workspace-hash>/`
(or under `$XDG_STATE_HOME`). each line records the time, source, and text.
`caller` is the final input transcription, `voice` is the reply transcript,
and `sol_request` and `sol_reply` show requests and results. `sol_context` records the text background passed on escalation. `sol_progress` records the text selected for a spoken status update.
for sol progress and proactive watch notices, the realtime call receives a response-specific
input containing only the status line, with tools disabled for that utterance. normal turns use the call history.
interrupted voice replies are marked. sol can search previous calls here on request.
set `CATBOT_TRANSCRIPTS=0` in `.env` to disable the local call log. caller
transcription then runs only for a call approved for channel posting. realtime still hears audio.

### posting a call transcript in discord

channel posting defaults to off. people who can read the voice channel’s attached chat can read
the posted dialogue, including after the call. only the controller’s microphone
is transcribed. anything the caller says or catbot speaks may be sensitive.

| `CATBOT_CHANNEL_TRANSCRIPTS` in the worker environment | posting behavior |
| --- | --- |
| unset, `off`, or unrecognized | disabled |
| `end` | opt in per call to post after disconnecting |
| `live` | opt in per call to end-of-call or live updates |
| `auto-end` | automatically post at hangup when the controller joins the configured channel from outside voice in that guild. live updates and spoken readouts remain per-call choices |
| `auto-live` | automatically post finalized lines to the voice channel’s chat as they arrive during the call. use `next end` for a single end-only call |

automatic posting starts on a fresh controller join. after a graceful worker restart,
auto-live can resume new lines for the same previously enabled Discord voice session.
the private, single-use handoff expires after two minutes and contains no dialogue. to override automatic posting
or opt in manually, send one of the following messages in the configured
voice channel’s own text chat while catbot and the controller are disconnected
from voice in that guild. select the actual bot mention in Discord.

- `@Catbot transcript next end` authorizes a single end-of-call transcript.
- `@Catbot transcript next live` authorizes live posting for the next call.
- append ` spoken` to either choice to hear that call’s approved project
  milestones when both the caller and catbot are idle. readouts default to off.
- `@Catbot transcript off` stops the current transcript. before joining, it skips
  the next automatic transcript or cancels a manual choice.

the worker listens for these exact new messages while running. an edit, spoken
instruction, message in another channel, or message from another user cannot
enable posting. commands are silent. joining consumes the choice. a move,
gateway disconnect or worker restart clears it. echo mode has no transcripts.
these commands use the guild messages intent and Discord’s bot-mention
exception for message content. [Discord gateway intents](https://docs.discord.com/developers/events/gateway#message-content-intent)

dialogue lines carry their finalization time in UTC and a `Main / <Discord display name>` or
`Main / Catbot` label. project milestones use `Spawned / <project name>` and
the UTC time the worker observed the event.
the caller label uses their server display name, with their username or “Caller” as a fallback.
live mode queues each finalized line immediately. lines already waiting when a
send starts can share one message. a normal
hangup flushes the unsent tail once. both modes serialize messages and split
long turns at 2,000 UTF-16 units including repeated labels and formatting.
mentions and link previews are disabled. [Discord message fields](https://docs.discord.com/developers/resources/message#create-message)

delivery uses new messages (HTTP POST). editing a previous message would
reparse its mentions and require a separate edit request. the worker gives
each create a nonce for duplicate protection and lets discord.js handle route
buckets and Discord’s `Retry-After` on 429. Discord rate limits and permission checks can delay delivery. revocation aborts queued writes.
[Discord editing rules](https://docs.discord.com/developers/resources/message#edit-message) · [Discord rate limits](https://docs.discord.com/developers/topics/rate-limits)

the worker checks the exact guild voice channel, its text-send capability and
the bot member’s effective **view channel, connect, speak and send messages**
permissions at call start and before each message. permission loss, a failed
lookup or send, a voice move, or an unexpected disconnect discards pending
text for that call. messages already accepted by Discord can remain visible.
there is no alternate destination or replay. [Discord permissions](https://docs.discord.com/developers/topics/permissions)

the public buffer takes successful final caller transcriptions and completed
audio replies committed by LiveKit. interrupted replies, recorded filler cues,
and events arriving after hangup are omitted. the bridge cannot establish a
word-level cutoff or confirm what each listener heard. Sol requests, context,
tool arguments, results, errors and private JSONL files are never sources for
posting. credential cues and recognizable key formats suppress the whole
dialogue line. an unlabeled secret spoken as ordinary words can still appear
in the transcript. each batch is kept in memory. exceeding 65,536 buffered UTF-16 units
or 8,192 distinct dialogue items stops posting for the call.

#### milestones from spawned projects

an opted-in call registers its own Sol launch operation IDs in the private
watch database. the launch tool must confirm a stable Orca session ID from
that operation’s receipt, or resolve one unique receipt pane. catbot uses
the confirmed short public project name, with a numbered fallback for a
missing or unsuitable name. titles from the roster never authorize a project.
registration covers up to 128 Sol requests per call and expires on hangup.
a process crash can leave unused receipt rows in the private database. a new
call generates fresh operation IDs.

the launch brief tells the child how to explicitly share a milestone. its
entire latest public assistant message must be `<voice-milestone OPERATION CODE>`
for that launch. supported codes are `plan-ready`, `implementation-ready`,
`checks-passed`, `needs-input`, and `complete`. each selects a fixed public
sentence, once per operation, session and code. these are the project’s own
reports. catbot never quotes free-form child text or reads project history
for this feature. the existing Orca roster hook is sampled every two seconds.
a marker replaced between polls can be missed.

the transcript keeps every observed milestone. optional speech keeps only
the newest pending one per session and uses the same event ID. the readout
is interruptible, and its speech handle prevents a second dialogue entry.
on a transcript call these scoped updates replace automatic roster-wide
watch announcements. caller-directed conversation with Sol still works.

for a fresh checkout, create the file with private permissions and generate
a different local livekit secret:

```sh
(umask 077; sed "s/^LIVEKIT_API_SECRET=$/LIVEKIT_API_SECRET=$(openssl rand -hex 32)/" .env.example > .env)
```

## run

from this directory:

```sh
nix-build
result/bin/catbot-voice smoke
result/bin/catbot-voice discord
```

each invocation starts a local livekit server for its lifetime. run one mode
at a time. signaling and media use loopback ports 17880–17882. the nix source
includes only the typescript, compiler configuration, npm manifests and
livekit configuration. the private dotenv file stays outside the store.

catbot needs view channel, connect and speak permissions. while this bridge is
running, join the configured channel with the controller account to start a call.
it also checks who is present on startup. it subscribes only to the controller;
everyone in the channel can hear playback. leaving tears down the session.
the bridge uses guild and voice state intents, plus guild messages when channel
posting is available. it registers no slash commands.

discord gives a bot identity one voice connection per guild. this bridge skips
a bot already connected to voice when it tries to join. avoid using catbot's
other voice features during a test; two independent clients can race to join.
text commands can continue in the original bot process.

## user service

the optional systemd user unit targets this checkout on sea420-desktop. after
`nix-build`, link it once and start the test:

```sh
systemctl --user link "$PWD/catbot-voice.service"
systemctl --user start catbot-voice
journalctl --user -u catbot-voice -f
```

use `systemctl --user stop catbot-voice` to release the channel. after editing
dotenv, restart the service to load the new settings.
