# papers

Reads and tags household papers, and keeps them in [Paperless-ngx](https://docs.paperless-ngx.com). Paperless stores and
finds. What a paper says, what it is and what a person corrected is ours, in a database of ours, so that Paperless can be
updated or replaced without losing any of it. There are no screens yet.

```mermaid
flowchart LR
  person((upload)) --> paperless[Paperless-ngx]
  paperless -- "plugin: file" --> records
  records -- "text, searchable PDF" --> paperless
  paperless -. "workflow: a paper is in" .-> records
  records -- "values, over REST" --> paperless
  records -- file --> reader -- "text and places" --> records
  records -- "first pages" --> tagger -- guesses --> records
  records --- database[(PostgreSQL)]
```

| Part | What it does |
| --- | --- |
| `papers reader` | A file goes in, lines of text with their place on the page come out. PP-OCRv6 small on ONNX Runtime. A PDF page with a good text layer is not read again. It keeps nothing. |
| `papers tagger` | The first five pages go in, guesses come out, each with how sure it is and where it stands. Rules for now. It keeps nothing. |
| `papers records` | Keeps every reading, guess and correction with the version that made it, and brings Paperless up to date. |
| [`paperless-plugin`](paperless-plugin) | One class inside Paperless that asks the records service for the text. GPL-3.0, everything else is MIT. |

The services speak plain HTTP, and [`wire.rs`](crates/papers/src/wire.rs) is all of it. Another reader or tagger only has
to answer `/healthz` and `/look` with `/read`, or `/tag`.

Three crates know nothing about papers and are there for others too: [`job-queue`](crates/job-queue) (work in PostgreSQL
that is not forgotten), [`page-reader`](crates/page-reader) and [`text-layer`](crates/text-layer) (searchable PDFs).

## Run it

```sh
cp .env.example .env    # and fill it in
docker compose up --build --detach --wait
```

Paperless is on http://127.0.0.1:17080 (user `papers`), the records service on http://127.0.0.1:17081. The records service
makes the custom fields and the workflow that it needs by itself.

| Request, with `Authorization: Bearer $PAPERS_KEY` | |
| --- | --- |
| `GET /papers/{document}` | The values with state, sureness, place, and what a person corrected |
| `GET /papers/{document}/pages/{n}` | The text of a page with the place of every line and letter |
| `PUT /papers/{document}/values/{field}` | A correction: `{"value": "2026-12-17", "place": null}`, or no value for "has none" |
| `GET /problems` | Everything unread, untagged, failing, given up, or refused by Paperless |

A value is `found`, `none` (a manual has no date) or `missing` (there should be one). Only a missing or doubtful value is
unsure. Paperless shows a date in any case, so papers without one have the custom field *Undated* there.

## When something is off

A paper goes into Paperless even when nobody can read it, and stays on the list until it is read and tagged.

| Off | What happens |
| --- | --- |
| Reader, tagger or records | The paper goes in, without what that part would have given. It gets that by itself after the part is back. |
| Our database | The same. In this compose project Paperless uses the same server and refuses uploads with an error meanwhile. |
| Paperless or its broker | The upload fails with an error. Corrections are kept and written later. |

The workflow's call is only a hint. Paperless does not repeat it when nobody answers, so the records service looks through
Paperless every minute, and through all of it every hour. An outage is waited for without an end. A paper that fails by
itself is tried five times and then listed as given up. A file with more than eight pages to read from pictures is read
later in parts, behind the letters.

**Not covered:** a paper that Paperless is just taking in when Paperless itself dies. The file stays in its scratch volume
and `/problems` names it after 35 minutes, but nobody puts it in again. And a value that somebody changes in Paperless in
the same instant in which we write one there: Paperless has no way to write only when nothing changed, so we look right
before it, and what comes in between is lost.

## After an improvement

Raise `VERSION` in `reader.rs` or the one in `tagger/mod.rs`, and then:

```sh
docker compose exec records papers again reading    # or: tagging
docker compose exec records papers measure          # each version against what people corrected
```

Old readings and guesses stay. A correction wins over every guess, also over later ones. It can be made here or in
Paperless: a value there that neither we nor Paperless put in counts as a person's.

## Test

```sh
sh dev/fetch.sh models
export MODELS_PATH=$PWD/models PDFIUM_PATH=$PWD/models/libpdfium.so ORT_DYLIB_PATH=$PWD/models/libonnxruntime.so
export TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres    # an empty one
cargo test --workspace
cargo test --package papers --test paperless -- --ignored --nocapture     # starts everything, takes some minutes
```

The last one starts the pinned Paperless with the plugin, puts papers in, and switches every part off once. Renovate
proposes new versions of Paperless, and this test says whether they still work with us.

`papers read FILE [OUT.pdf]` shows what is read and guessed on one file. All papers in `crates/papers/tests/papers` are
invented.

## On an NVIDIA card

Build with `--build-arg FEATURES=cuda` and put the GPU build of ONNX Runtime in place of `libonnxruntime.so`. The reader
then uses the card when it finds one. Not tried yet.
