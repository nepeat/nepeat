# mailreceipts

Finds the receipts in Gmail Takeout mail and files them in [papers](../papers). It reads the `.mbox` files as a
stream, on disk or inside the `.zip` and `.tgz` parts of Takeout, and never writes to them. Everything it learns goes
into an SQLite ledger outside any repository, in `~/.local/share/mailreceipts` or `MAILRECEIPTS_HOME`. Every step can
stop anywhere and be started again.

Mail is untrusted and private. The tool opens no link, runs no attachment and prints only counts while it works. Nothing
about real mail belongs in this folder: the messages in the tests are invented.

## A run

Needs Python 3.12, [uv](https://docs.astral.sh/uv/) and Chrome or Chromium (`CHROME` names another path).

```sh
uv run mailreceipts count home ~/Downloads/takeout   # messages per dump, without looking into them
uv run mailreceipts scan home ~/Downloads/takeout    # read each message and judge it with the local rules
uv run mailreceipts decide                           # one outcome for every message
uv run mailreceipts ask --wait 30                    # Claude Code judges the uncertain ones
uv run mailreceipts sample                           # random messages to compare, in samples/
uv run mailreceipts mark 1234 right                  # note each check, then see `rates`
uv run mailreceipts papers < listed.json             # what papers has, from its list tool
uv run mailreceipts prepare                          # write the files to send
uv run mailreceipts next --pilot                     # the first files, of many vendors and kinds
uv run mailreceipts lists                            # needs_visit.csv, needs_person.csv and in_papers.csv
```

`mailreceipts outcomes` explains the outcomes. `mailreceipts status` counts them per dump and fails if they do not add up
to the number that `count` found.

## How it decides

- **Same message.** Two copies with the same Message-ID, sender, date and subject count once, across dumps. Without a
  Message-ID the content counts. A copy outside Spam wins over one in Spam.
- **Receipt or not.** [`judge.py`](mailreceipts/judge.py) gives points for words, a labelled total, schema.org order data
  and files, and takes some away for advertising, delivery notices and failed payments. 6 points make a receipt, fewer
  than 3 do not, and the rest is uncertain. Sent mail is never certain. `mailreceipts rule` stores a rule for one sender in
  the ledger, where it stays private.
- **Uncertain.** `ask` sends Sonnet a trimmed text, without tools. When `ant auth login --profile mailreceipts` is signed
  in it uses the API, and `status` shows what that cost. Otherwise it runs Claude Code, which must be signed in with a subscription and
  gets no MCP servers, no settings and an empty folder. `check` gets a second opinion on messages the rules
  decided, and `decide` follows it, except that an attached invoice with a total stays a receipt.
  A verdict counts only if its total and order
  number stand in the message. After a second unusable answer the message goes to *needs person*. Verdicts are kept with
  the name of the model, so no message is asked about twice.
- **What to file.** An attached PDF, then the message itself, then an attached picture. The PDF and the picture stay as they are.
  The message is cleaned and printed by Chrome without network or scripts, below its sender, date and subject. The same
  message and Chrome version give the same bytes. A page that lost its total goes to *needs person*.
- **One order, several messages.** The most complete one is filed and the others are linked to it. Refunds stay apart,
  and so do two different totals under one number, because they may be two payments.

## Filing

The papers MCP gives a single-use address for each file. For each document of `next`, call `add_paper`, then
`printf 'ADDRESS\nAuthorization: Bearer TOKEN' | mailreceipts send DOCUMENT UPLOAD`, wait until `upload_status` is done and note its paper with
`mailreceipts settle DOCUMENT PAPER`. `mailreceipts filed` lists uploads that are still `sending` after a break: ask
`upload_status` about them first, and use `settle DOCUMENT` without a paper only if nothing arrived. Papers keeps an
identical file once in any case.

## Checks

```sh
uv run ruff check . && uv run ruff format --check . && uv run pytest
```

The test that prints needs Chrome. In a container without user namespaces set `MAILRECEIPTS_NO_SANDBOX=1`, for invented mail only.
