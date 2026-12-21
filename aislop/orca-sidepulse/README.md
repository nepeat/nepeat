# SidePulse Bridge for Orca

The Mac-side worker reads terminal and chat agent status from this Mac's local
Orca host and from every paired Orca server. It refreshes on Orca status events
and polls every eight seconds as a fallback. It reports only a scoped state and
a generic title to the SidePulse service, so the shared renderer maps working
agents to the scrolling rainbow.

SidePulse drives the entire card using your chosen animation profile, brightness,
and priority rules. In the default profile, active work rolls the scrolling
rainbow, requests and errors pulse amber, and a fresh completion shows green. A
lost connection clears that server's displayed activity. Completions older than
20 minutes are ignored.

Requires the macOS Orca app at `/Applications/Orca.app` (1.4.283 or later) and a
running SidePulse service with the `sidepulse report` command. The bridge checks
the official per-user SidePulse install paths and standard CLI locations.
The Orca status item shows the number of hosts (this Mac plus paired servers) and
reported sessions.

Install this folder through Orca Settings → Plugins or the CLI:

```sh
/Applications/Orca.app/Contents/Resources/bin/orca plugin install "$PWD" --environment local --json
```

Orca returns a fingerprint for approving the trusted worker. Rerun the install
with the exact approval command Orca prints.
