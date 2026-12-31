# Working on papers

Read the README section for the subject, not the whole file. Start with the
`binventory-change` skill and run `node ../binventory/dev/ship.ts status --papers` here.

## Where to look

`crates/papers/src/main.rs` selects the service or command. Paths below are relative to
that directory on the server and to `web/src/client` on the screen.

| Subject | Server | Screen |
| --- | --- | --- |
| Sign-in, connections, assistants | `api/mod.rs`, `api/site.rs`, `api/mcp.rs`, crate `sign-in` | `connections`, `settings` |
| Add a file or photos | `api/uploads`, `api/file_in.rs`, `files.rs` | `add`, `camera`, `drafts`, `upload` |
| Reading and scans | `reader.rs`, crate `page-reader`, `records/read.rs`, `records/tiles.rs`, `records/scans.rs` | `viewer`, `pages`, `page-text` |
| Guesses, bills, pay and rereads | `tagger/rules`, `tagger/haiku`, `api/reread.rs`, crate `claude-budget` | `paper`, `bill`, `paystub`, `reread` |
| Library, timeline and search | `api/catalog.rs`, `api/search.rs`, `api/search.sql` | `library`, `asking`, `timeline`, `rules` |
| Unsure, corrections and undo | `api/decisions.rs`, `records/store.rs` | `review`, `decisions` |
| Split, join, removal, versions | `api/arrange.rs`, `records/arranged.rs`, `retention.rs`, `api/versions.rs` | `arrange`, `versions` |
| Privacy and redaction | `api/redaction.rs`, `api/files.rs` | `cover`, `covered-page` |
| Jobs and health | `records/mod.rs`, crate `job-queue`, `api/admin` | `admin` |

`app.tsx` composes the desk. Back and addresses live in `history.ts`, scroll restoration
in `positions.ts`, global shortcuts in `hooks.ts`. `server.ts` caches requests made via
`api.ts`. The contract is `api/API.md` and `web/src/shared/types.ts` from this directory.
Rust HTTP tests append real responses to those types; keep the development mock in sync.
`crates/papers/src/wire.rs` defines messages between the internal services, not the browser API.

## Traps and checks

- The browser talks to the API, never directly to records. Give both the same `PAPERS_HOME`.
  Never expose `PAPERS_LOCAL=1` or use real documents in tests or pictures.
- A filing is not a source file. Check both ordinary and arranged papers; they store
  guesses differently. Preserve corrections, undo, shared originals and page coordinates.
- A retry may follow a lost response. Reuse upload jobs and keep repeated writes safe.
  Do not run repairs, purge or data conversions as part of a rollout.
- Test Back through dialogs and search, focus after close, and scrolling in both layouts.
  Do not put covered text in addresses. Check the real API when a mock might hide a mismatch.
- Server: use a disposable PostgreSQL `TEST_DATABASE_URL` and `python3 dev/pr_tests.py --run`.
  On 10gbps put `CARGO_TARGET_DIR` and scratch under `/dev/shm/<thread>`. Migrations
  live in `crates/papers/migrations`, are never edited after release and ship alone.
- Web: in `web`, run `pnpm install --frozen-lockfile`, then `pnpm run check`.
  Browser tests live in `test`; `dev/affected.ts` selects them. Add picture steps in
  `dev/tours.ts` and use `pnpm exec tsx dev/shots.ts --help` to see the choices.
  Inspect before and after in both themes, starting with the closed phone.
- Shared controls, styles and the picture runner live in `../frontend`; changes there
  reach binventory too. Ship with `aislop/ship/run` from master, not by editing a pin.
