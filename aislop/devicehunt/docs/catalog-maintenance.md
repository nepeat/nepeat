# catalog maintenance

all commands run from the project directory with the project direnv `python3`.
new captures, migrations and rebuilds are candidates until independently reviewed;
these commands do not promote or replace the authoritative catalog.

## versioned capture staging

`sync` retains the original source selectors (`--devicecode`, `--onie`,
`--edgecore`, `--edgecore-eol`, `--fcc-grantees`, `--bahrain`, `--anatel`,
`--ieee`). the base preset still contains SONiC, ONL and the Oracle/vendor indexes.
it now captures into a **new** version directory through `capture.Collector` and
the existing evidence archive. it never opens the catalog, invokes an importer,
replaces a prior capture, or edits the reviewed import manifest.

freeze a preset without opening an archive or making requests:

```sh
python3 -m devicehunt sync --devicecode --write-plan research/sync-plan-DATE.json
```

ONIE and Edge-Core presets require their existing saved tree/sitemaps/notice index
under `data/raw/` to enumerate a finite URL set before capture. when an index is
unavailable, capture its explicit URL with a small plan first, review it, then
prepare the complete finite plan. a refreshed index that introduces URLs outside
the plan stops offline bundle assembly; it never extends the crawl automatically.
all source collectors' original parsing and completeness checks still apply.

an explicit plan can be as small as:

```json
{
  "schema_version": 1,
  "max_bytes": 8000000,
  "captures": [
    {"url": "https://sonic-net.github.io/SONiC/Supported-Devices-and-Platforms.html", "path": "sonic.html"}
  ],
  "imports": [{"source": "sonic", "path": "sonic.html"}]
}
```

`max_bytes` is the per-request bound. `prior_failures` may carry existing saved
outcome rows (`url`, `status` and/or `error`); existing archive safety restrictions
also apply. repeated URLs with different filenames have distinct observation
scopes, retaining before/after consistency checks.

saved-only staging is the default (no requests):

```sh
python3 -m devicehunt sync --plan research/sync-plan-DATE.json --output data/raw/sync-DATE-offline
```

a live invocation uses an existing ready archive and operational state. for the
one-capture example above, this explicit command allocates a matching one-request
account, synchronizes its archive safety authority and activates that finite plan:

```sh
python3 -m devicehunt sync --plan research/sync-plan-DATE.json \
  --output data/raw/sync-DATE --budget 1 --account-id sync-DATE --prepare-account
```

for a larger plan, choose its request budget explicitly. each dispatch reserves
`max_bytes + 1` bytes against the account. omit `--prepare-account` when reusing
already allocated/activated matching authority. the command never initializes a
lost archive or operational authority, clears a denial, or resumes throttled work.
`--refresh` requests a new observation while preserving earlier bytes and receipts.

`sync-candidate.json` records outcomes, capture hashes, generated complete bundles,
and proposed offline imports. missing/denied/throttled inputs leave it incomplete,
with no proposed imports. exit status 2 means captures remain unavailable. review
successful candidates against the [evidence policy](evidence-policy.md), then use
the existing [exclusive integration workflow](agent-workflow.md). a capture receipt
or a ready bundle does not constitute source acceptance.

## deterministic displays and explicit migration

new catalogs use schema 30. every source record stores its original literal
brand, model, revision, title and kind in `record_displays`. a device's display
selects the current record with the lowest binary `(source_id, source_key,
record_id)` ordering. this is a stable presentation choice; it gives no source
extra evidentiary weight and merges no roles or claims. a source refresh updates
its display literals, and removing the selected record selects the next source.

existing schema-29 catalogs remain readable. writable opens refuse an implicit
upgrade because heterogeneous historical raw rows cannot reliably reconstruct
all source titles/kinds. `Catalog(..., schema_version=29)` is reserved for explicit
legacy replay. old reviewed manifests without `catalog_schema_version` continue
to rebuild schema 29 into new paths, preserving their original display behavior.

migrate by replaying the reviewed manifest into entirely new files:

```sh
python3 -m devicehunt --db data/devices.sqlite migrate-display \
  --manifest data/import-manifest.json \
  --destination data/devices-display-candidate-DATE.sqlite \
  --output-manifest data/import-manifest-display-candidate-DATE.json \
  --audit research/display-migration-DATE.json
```

the catalog must be quiescent (no SQLite sidecars). all output files must be new,
with existing parent directories; the new manifest stays beside the old manifest
so its pinned relative inputs resolve identically. the migration validates source
hashes, replays offline, checks every registered table, integrity and foreign keys,
and preserves the owned baseline summary. only device display fields, derived
device FTS content and the new per-record display table may change. original
records, raw rows, roles, facts and identifiers must compare equal. the migration
refuses extra historical evidence absent from the manifest instead of dropping it.
the source database and original manifest remain unchanged.

the migrated manifest declares `catalog_schema_version: 30`; rebuilding it again
must compare exactly with the candidate:

```sh
python3 -m devicehunt --db data/display-rebuilt-DATE.sqlite rebuild \
  --manifest data/import-manifest-display-candidate-DATE.json
PYTHONPATH=. python3 scripts/compare_rebuild.py data/display-rebuilt-DATE.sqlite \
  --database data/devices-display-candidate-DATE.sqlite --output-prefix display-DATE
```

SQLite 3.37+ with FTS5 is required for table inventory metadata. unknown ordinary
tables fail acceptance, including names beginning with an FTS table's prefix;
only SQLite-declared shadow tables are excluded. acceptance checks also execute
under optimized Python (`-O`).

## pending breadth helper review

the unexecuted 2026-10-14 breadth helpers now use explicit acceptance checks.
byte-identical originals and their hashes are retained under
[the pre-change helper archive](history/2026-12-01-before-acceptance-checks/integration-breadth/original-sha256.json).
the former reviews/hash pins do **not** accept these modified helpers or a
schema-30 integration. the production changes invalidate the old code freeze.
retain all original source inputs and proof artifacts, then obtain a new code
freeze, stage/rebuild results and independent helper/data acceptance before any
promotion. no pending batch was staged or promoted by this maintenance work.

## verification

run the complete offline Python suite and browser-report tests after schema or
import-routing changes:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
node --test tests/report.test.cjs
```

fixtures use temporary paths; network transports are mocked. keep the actual
reviewed-manifest replay in a new temporary destination and compare it separately;
unit tests do not establish the populated catalog's migration acceptance.
