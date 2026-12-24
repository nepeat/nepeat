#!/bin/bash
# bfsession's supervisor with a fake bfctl: no card, its own tmux server.
set -u
cd "$(dirname "$0")/.."
command -v tmux >/dev/null || { echo "bfsession: skipped (no tmux)"; exit 0; }

T=$(mktemp -d)
export TMUX_TMPDIR="$T" BFSESSION=bfsession-test BFSTATE="$T/state" BFCTL="$T/bfctl" BFCARD=0
unset TMUX
trap 'tmux kill-server 2>/dev/null; rm -rf "$T"' EXIT

# The console fails at once until $T/stay exists, then runs until Ctrl-] q.
cat > "$BFCTL" <<'F'
#!/bin/bash
dir=$(dirname "$0")
[ "$1" = console ] || exit 2
echo run >> "$dir/runs"
[ -f "$dir/stay" ] || exit 1
stty raw -echo
while IFS= read -r -n1 c; do [ "$c" = q ] && break; done
stty sane
F
chmod +x "$BFCTL"

fail() { echo "FAIL $*"; tmux capture-pane -p -t "$BFSESSION" | grep .; exit 1; }
runs() { cat "$T/runs" 2>/dev/null | wc -l; }
now() { cat "$BFSTATE/current" 2>/dev/null; }
until_ok() { local i; for i in $(seq 100); do "$@" && return 0; sleep 0.1; done; return 1; }
waiting() { [ "$(now)" = waiting ]; }
in_console() { [ "$(now)" = console ]; }
dead() { [ "$(tmux display-message -p -t "$BFSESSION" '#{pane_dead}')" = 1 ]; }
more_than() { [ "$(runs)" -gt "$1" ]; }

host/bfsession start >/dev/null || fail "start"

# Ctrl-C while it waits to restart the console must not end the supervisor.
until_ok waiting || fail "the console was not restarted with a delay"
n=$(runs)
tmux send-keys -t "$BFSESSION" C-c
until_ok more_than "$n" || fail "Ctrl-C during the restart delay ended the supervisor"
dead && fail "the pane died"

# 'stop' still ends it, from the delay and from a running console.
until_ok waiting || fail "no second delay"
host/bfsession stop >/dev/null
until_ok dead || fail "stop did not end it during the delay"

touch "$T/stay"
host/bfsession start >/dev/null || fail "start again"
until_ok in_console || fail "no console after start"
sleep 0.5
host/bfsession stop >/dev/null
until_ok dead || fail "stop did not end a running console"
[ "$(tmux display-message -p -t "$BFSESSION" '#{pane_dead_status}')" = 0 ] || fail "stop exited with an error"
echo "bfsession: ok"
