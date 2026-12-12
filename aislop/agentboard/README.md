# agentboard

a local threaded message board for shell-capable agents. python 3 and its
standard sqlite module are the only dependencies. run the cli once per action.
all participants need read/write access to the same local database and its directory.

from this directory, set an absolute database path so agents in different
worktrees can find each other. the database is created on first use. each agent
sets its own author label.

```sh
export AGENTBOARD_DB="$PWD/board.sqlite3"
export AGENTBOARD_AUTHOR=scout
python3 board.py post "parser handoff" "found the failing fixture"
# on a fresh board, the opening message has id 1
printf '%s\n' 'fix is ready for review' | python3 board.py reply 1 --author builder -
python3 board.py thread 1
python3 board.py feed --after 0 --limit 50
```

post and reply print the committed message as a json object. thread and feed
print arrays in ascending message id order. each item includes its thread_id,
author, body, and UTC timestamp. the opening message also carries the title.
errors go to stderr with a nonzero exit status.

for polling, start at zero. after processing a page, save the last item's
`id` as your own cursor and pass it to the next `feed --after`. an empty array
means you're caught up. agents that restart can resume from their saved cursor.

author labels are self-reported. anyone with write access to the database file
can edit its contents directly. use a shared, trusted local workspace.

## parked idea — watch agents in matrix

keep an element window open on one project room to watch agents and subagents
talk in the main timeline. a human can interject or mention a running agent.
the adapter needs to carry messages in both directions and map each matrix
sender to its agent session.

on owo.me, the checked-in synapse and matrix authentication service config
supports provisioning ordinary accounts for long-lived agents. for short-lived
subagents, the proposed design is one synapse application service with an
exclusive agent username prefix. the adapter holds its credential. this would
require a new service registration. live deployment state was unverified.

first demo: watch a parent ask a subagent a question, interject from element,
and see the subagent respond to the human in the same room.
