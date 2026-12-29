# papers

Takes household papers in, reads and tags them, and keeps the originals and everything that was found, guessed and
corrected. There are no screens yet.

```mermaid
flowchart LR
  person((file)) --> records
  records -- original --> files[(file store)]
  records -- file --> reader -- "text and places" --> records
  records -- "first pages" --> tagger -- guesses --> records
  records --- database[(PostgreSQL)]
```

| Part | What it does |
| --- | --- |
| `papers records` | Takes a file in, keeps it once, and has it read and tagged by jobs that survive a restart. Keeps every reading, guess and correction with the version that made it. |
| `papers reader` | A file goes in, lines of text with their place on the page come out. PP-OCRv6 small on ONNX Runtime. A PDF page with a good text layer is not read again. It keeps nothing. |
| `papers tagger` | Guesses and itemized bills from the first five pages. Claude Haiku 5.5 when configured, otherwise local rules. Only the spending ledger is kept by this service. |

The services speak plain HTTP, and [`wire.rs`](crates/papers/src/wire.rs) is all of it. Another reader or tagger only has
to answer `/healthz` and `/look` with `/read`, or `/tag`. Originals go through [`files.rs`](crates/papers/src/files.rs),
under the SHA-256 of what is in them.

Three crates have no dependency on papers: [`job-queue`](crates/job-queue), [`page-reader`](crates/page-reader)
and [`claude-budget`](crates/claude-budget) (Messages, workload identity and a monthly spending limit).

## Run it

```sh
cp .env.example .env    # and fill it in
docker compose up --build --detach --wait
```

The records service is on http://127.0.0.1:17081. These requests are for programs and for looking into problems:

| Request, with `Authorization: Bearer $PAPERS_KEY` | |
| --- | --- |
| `POST /papers` | A PDF, JPEG, PNG or WebP as the body, up to 256 MiB. Gives its number. The same file again gives the same number. |
| `GET /papers/{id}` | The values with state, sureness, place, and what a person corrected, and the lines of a bill |
| `GET /papers/{id}/pages/{n}` | The text of a page with the place of every line and letter |
| `PUT /papers/{id}/values/{field}` | A correction: `{"value": "2026-12-17", "place": null}`, or no value for "has none" |
| `GET /problems` | Everything unread, untagged, failing or given up |

A value is `found`, `none` (a manual has no date) or `missing` (there should be one). Only a missing or doubtful value is
unsure.

A bill has its lines in the order of the paper: what was bought, and also discounts, shipping, taxes and fees, each with its
place. Amounts there count the currency's smallest unit, so `2840` is 28.40 dollars and `570` is 570 yen. The paper's own
arithmetic helps to check them: `difference` is how much more the lines come to than the printed total, and when it is not 0,
`unread` has the rows without an amount. No line is made up or changed to fit. The rules never call the lines sure, because
wrong ones can come to the total too. A line keeps its `id` when the paper is read or tagged again.

A bare `$` means the currency in `HOME_CURRENCY` (USD), and `03/04` is the day as it is written there, unless the paper points
to another country: with a currency code, an address, a tax like GST, or its language. A paper that points to two is unsure.

## When something is off

Whoever gets a number for a paper can throw the file away: it is kept, and the job that reads it was noted with it.

| Off | What happens |
| --- | --- |
| Reader or tagger | The paper is taken in. It gets its text and values by itself after the part is back. |
| Database or file store | The paper is refused with an error. What is kept already waits and goes on. |
| Records service | Nothing is taken in. Half-read files go on where they stopped, after a crash within a minute. |

An outage is waited for without an end. A paper that fails by itself is tried five times and then listed as given up. It
gets five new tries when the same file comes again, which also replaces a damaged original, or with `papers again`. A file
with more than eight pages to read from pictures is read in parts, and others get their turn between them.

The reader does its work in a second process. One that takes longer than `READER_SECONDS` (300) for a part, or dies, costs
that part a try and nobody else. Pictures above 600 MB of points and PDFs with more than 5,000 pages are refused.

## Claude

Without credentials, tagging is local. Setting up Claude sends **every paper**, including tax and health
papers, as up to 6,000 characters of numbered text from the first five pages, plus `HOME_CURRENCY`. Not the file
itself.

The [versioned prompt](crates/papers/src/tagger/haiku.txt) treats the paper as untrusted data. The model has no
tools. Its confidence is not requested or used. The tagger checks names, dates and amounts against the reading and the
words beside them (a due day is not the day of the letter, and the one it is sent to is not its sender), keeps locations
from that reading, and flags conflicts with reliable local senders, dates and totals. `ends` is the printed end or
expiry date. The summary and everyday search words are stored with the guesses. Haiku reads the lines of
every bill, receipt and statement. They are marked sure when each name and amount stands in its line, how many and how
much each come to the amount, and all lines come to the printed total. A local breakdown that adds up must agree.

On timeout, refusal, invalid output, rate limit or exhausted budget, the rules supply the values. `tagger.retry` in
the records response means the same job will try again after a minute, after an hour and then ever more seldom, at most a
day apart, without repeating OCR or overwriting corrections. An answer that was paid for and is of no use is asked for
once more and no further. While Claude gives no answer, the papers after the first one do not wait for it: the pause
grows from a minute to an hour. Earlier guesses of Claude stay until it gives new ones. The tagger's log says why an
answer is missing, without a word of the paper.

All tagger replicas use the same PostgreSQL database (`DATABASE_URL`) and `CLAUDE_MONTHLY_BUDGET_CENTS` (500 by
default, UTC calendar months, across all workers). Give them permission to create the `claude_budget` table. Each
call reserves its upper bound first. Reported usage replaces that reservation, even on refusal. When the charge
is unknown, the full reservation counts until next month. Set a limit in Claude Console as well.

### Workload identity on sea1

1. In Claude Console create a workspace for papers and a service account with access to Haiku in that workspace.
   Reuse the cluster's existing Kubernetes OIDC provider. Create a federation rule for audience
   `https://api.anthropic.com` and subject `system:serviceaccount:nepeat-papers:papers-tagger`, scoped to that account
   and workspace. Do not reuse another application's rule or create a static key.
2. The ServiceAccount is `papers-tagger` in namespace `nepeat-papers`. Only the tagger pods need it, and HTTPS to
   `api.anthropic.com`. Put `ANTHROPIC_ORGANIZATION_ID` (UUID), `ANTHROPIC_FEDERATION_RULE_ID` (`fdrl_…`),
   `ANTHROPIC_SERVICE_ACCOUNT_ID` (`svac_…`) and `ANTHROPIC_WORKSPACE_ID` (`wrkspc_…`) into Vault, mount `secret`, path
   `app/papers/claude`. The tagger gets them from the Secret `papers-claude`, and
   `ANTHROPIC_IDENTITY_TOKEN_FILE=/var/run/secrets/anthropic.com/token` from the deployment. Leave `ANTHROPIC_API_KEY`
   unset. These are its pod settings:

```yaml
serviceAccountName: papers-tagger
automountServiceAccountToken: false
volumes:
  - name: anthropic-token
    projected:
      sources:
        - serviceAccountToken:
            audience: https://api.anthropic.com
            expirationSeconds: 600
            path: token
containers:
  - name: papers
    envFrom:
      - secretRef: {name: papers-claude}
    volumeMounts:
      - name: anthropic-token
        mountPath: /var/run/secrets/anthropic.com
        readOnly: true
```

The worker reuses its short-lived access token and rereads the projected file at refresh. A restart within one pod
may have to wait for Kubernetes to rotate a token that has already been exchanged. For local Compose only, opt in
by supplying `PAPERS_ANTHROPIC_API_KEY`. An ambient Anthropic key is not forwarded by Compose.

## After an improvement

Raise the changed version in `reader.rs`, `tagger/mod.rs` or `tagger/haiku.rs`, and then:

```sh
docker compose exec records papers again reading    # or: tagging
docker compose exec records papers measure          # each version against what people corrected
```

Old readings and guesses stay. A correction wins over every guess, also over later ones.

## Test

```sh
sh dev/fetch.sh models
export MODELS_PATH=$PWD/models PDFIUM_PATH=$PWD/models/libpdfium.so ORT_DYLIB_PATH=$PWD/models/libonnxruntime.so
export TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres    # an empty one
cargo test --workspace
cargo test --package papers --test parts -- --ignored --nocapture     # starts everything, takes some minutes
```

The last one puts papers in, switches every part off once, and stops the records service in the middle of a long file.

`papers read FILE` shows what is read and guessed on one file. All papers in `crates/papers/tests/papers` are invented.

## The release image

The Compose integration test builds `papers` and exercises it with one
service down at a time. `sh dev/check-image.sh` starts that same image
on a fresh database and checks monitoring, the production client and
unauthenticated access. When `web/` is present its frozen pnpm build goes
into `/srv/papers`; only `papers api` serves `PAPERS_WEB`, after its own
routes. Do not point this at anything other than public static assets.
Only the Vite output is served, never the development API.

After both jobs pass on a push to master, CI publishes that image as
`ghcr.io/nepeat/nepeat/papers:sha-<full commit>`. Pull requests and manual
runs cannot publish. There is no moving tag. Publishing is not a rollout.

## On an NVIDIA card

Build with `--build-arg FEATURES=cuda` and put the GPU build of ONNX Runtime in place of `libonnxruntime.so`. The reader
then uses the card when it finds one. Not tried yet.
