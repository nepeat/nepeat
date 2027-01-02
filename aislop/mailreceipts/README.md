# mailreceipts

Finds the receipts in Gmail Takeout mail and files them in [papers](../papers). It reads the `.mbox` files as a
stream, on disk or inside the `.zip` and `.tgz` parts of Takeout, and never writes to them. Everything it learns goes
into an SQLite ledger outside any repository, in `~/.local/share/mailreceipts` or `MAILRECEIPTS_HOME`. Every step can
stop anywhere and be started again.

Mail is untrusted and private. The tool opens no link, runs no attachment and prints only counts while it works. Nothing
about real mail belongs in this folder: the messages in the tests are invented.

## A run

Needs Rust to build, and Chrome or Chromium to print (`CHROME` names another path).

```sh
cargo install --locked --path .
mailreceipts count home ~/Downloads/takeout   # messages per dump, without looking into them
mailreceipts scan home ~/Downloads/takeout    # read each message and judge it with the local rules
mailreceipts decide                           # one outcome for every message
mailreceipts ask                              # Claude Sonnet judges the uncertain ones
mailreceipts check accepted                   # a second opinion on what the rules accepted
mailreceipts sample                           # random messages to compare, in samples/
mailreceipts mark 1234 right                  # note each check, then see `rates`
mailreceipts papers < listed.json             # what papers has, from its list tool
mailreceipts prepare                          # write the files to send
mailreceipts next --pilot                     # the first files, of many vendors and kinds
mailreceipts lists                            # needs_visit.csv, needs_person.csv and in_papers.csv
```

`mailreceipts outcomes` explains the outcomes. `mailreceipts status` counts them per dump and fails if they do not add up
to the number that `count` found.

For another machine, a binary without any library of its own:

```sh
RUSTFLAGS="-C target-feature=+crt-static" cargo build --release --locked --target x86_64-unknown-linux-gnu
```

## Copies

`count` unpacks each `.mbox` once into `copies/` of the ledger folder, packed with zstd in groups of whole messages, with
an index beside it. `scan`, `prepare` and `sample` read that copy on all cores and can go straight to one message. A
dump that changed since it was first read is refused. The folder is private like the ledger, holds all the mail, and can be deleted at any
time: the next step makes it again.

## How it decides

- **Same message.** Two copies with the same Message-ID, sender, date and subject count once, across dumps. Without a
  Message-ID the content counts. A copy outside Spam wins over one in Spam.
- **Sender.** Mail that a Google Group or another account passed on counts for its real sender, from `X-Original-From`,
  `X-Original-Sender` or a name that is an address. Local rules go by the address in `From`.
- **Receipt or not.** [`judge`](src/judge/mod.rs) gives points for words, a labelled total, schema.org order data and
  files, and takes some away for advertising, delivery notices, replies and failed payments. 6 points make a receipt,
  fewer than 3 do not, and the rest is uncertain. Sent mail is never certain. `mailreceipts rule` stores a rule for one
  sender in the ledger, where it stays private.
- **PDFs.** A second process with little time and memory reads them, so a bad file costs one message and not the scan.
- **Uncertain.** `ask` sends Sonnet a trimmed text, without tools. `check` gets a second opinion on messages the rules
  decided, and `decide` follows it, except that an attached invoice with a total stays a receipt. A verdict counts only
  if its total and order number stand in the message. After a second unusable answer the message goes to *needs person*.
  Verdicts are kept with the name of the model, so no message is asked about twice.
- **What to file.** An attached PDF, then the message itself, then an attached picture. The PDF and the picture stay as
  they are. The message is cleaned and printed by Chrome without network or scripts, below its sender, time and subject.
  The same message and Chrome version give the same bytes. A page that lost its total goes to *needs person*.
- **One order, several messages.** The most complete one is filed and the others are linked to it. Refunds are only
  linked to refunds, and payments to payments. Two different totals under one number stay apart,
  because they may be two payments.
- **One payment, two senders.** A shop and a payment service often both write about one payment. They are linked when
  amount, currency and day fit and one names the other, or both name the same order. The message of the shop is filed.
  A shared order number decides before the time between them, and each sender has one message in such a group.
  That of the service is filed when only it has a PDF, or when the shop only asks for the money and attached nothing.

## Sonnet

`ask` and `check` use the API, signed in with `ant auth login --profile mailreceipts`. `--profile` or
`MAILRECEIPTS_PROFILE` names another profile, and without one `ANTHROPIC_API_KEY` counts if it is set. The token stays in
memory. `status` shows what the calls cost, and `--limit 20` stops at 20 dollars. There is no limit otherwise.

`--by claude-code` runs Claude Code instead. It must be signed in with a subscription and gets no tools, no MCP servers,
no settings and an empty folder. `--wait 30` tries again every 30 minutes at its usage limit.

## Filing

The papers MCP gives a single-use address for each file. For each document of `next`, call `add_paper`, then
`printf 'ADDRESS\nAuthorization: Bearer TOKEN' | mailreceipts send DOCUMENT UPLOAD`, wait until `upload_status` is done
and note its paper with `mailreceipts settle DOCUMENT PAPER`. `mailreceipts filed` lists uploads that are still `sending`
after a break: ask `upload_status` about them first, and use `settle DOCUMENT` without a paper only if nothing arrived.
Papers keeps an identical file once in any case. `send` also passes on when the message was sent, as `emailed`. Papers uses
that day for a paper without a date. For a forwarded message it is the day it was forwarded.

`prepare` starts many Chrome processes. On a shared machine give it a unit of its own, because Chrome fails in odd ways
when the processes of a session run out:

```sh
systemd-run --user --unit=mailreceipts -p MemoryMax=8G -p MemorySwapMax=0 mailreceipts prepare
```

## From the Python version

The ledger goes on as it is: messages, verdicts, second opinions, costs, rules and filed papers keep their rows, and no
message is asked about again. Run `count` once per dump to make the copies, then `decide`. Receipts that are filed stay
filed, also when their page would be printed differently now. `scan DUMP PATHS --again` applies the new rules to messages
that were read before. Copy `ledger.sqlite` first, and run only one version at a time.

## Checks

```sh
cargo fmt --check && cargo clippy --all-targets --locked -- --deny warnings && cargo test --locked
```

The test that prints needs Chrome. In a container without user namespaces set `MAILRECEIPTS_NO_SANDBOX=1`, for invented
mail only.
