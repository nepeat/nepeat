# Papers screen API v1

Run `papers api` on its own listener beside `records`, `reader` and `tagger`. Compose exposes it on loopback port 17082. Requests without a session get 401, and without the settings under "Signing in" in the README it is closed to everybody. For an isolated local test only, `PAPERS_LOCAL=1` opens one `PAPERS_HOME` (default `home`); `PAPERS_ZONE` is an IANA zone, default `America/Los_Angeles`. Never expose this mode to a network. Do not proxy the records listener to the browser.

The API and records services use the same `DATABASE_URL`, `READER_URL` and file settings. For a local directory, create `PAPERS_FOLDER` before starting both services. For an S3-compatible claim, set `BUCKET_HOST`, `BUCKET_PORT` (443 for HTTPS, otherwise HTTP), `BUCKET_NAME`, `BUCKET_REGION` (default `us-east-1`), `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. The bucket must support conditional create (`If-None-Match: *`). An original is published only when complete. The same content is stored once, and the same home gets its existing card back. After a paper was split or joined, that is every card with a page of the file. A paper in Deleted comes back with its corrections when its file comes again, also after the 30 days. Uploading identical bytes into another home shares the reading, not the filename or any decision.

File batches are limited to 95 MB (95,000,000 bytes) including the form. Use optional `starts` (a text field containing a JSON array) to mark new letters between photos. Numbers are one-based, strictly increasing, from 2 through the file count. A PDF always stands alone. Each photo keeps its original bytes; a group also becomes one PDF. The batch keeps input order even if a later paper is ready first. All files are kept or none: a store that is off answers 503, and the sender still has them. A job fails when a file was refused twice by the reader, and its error names the file.

**Photos.** `Paper.photos` lists one-based photo pages in the current order, also after a split or join. Omit it for ordinary PDFs. Show search and field locations on the scan, not the original photo. MCP `page_picture` returns the scan; `original_file` with a `page` from `read_paper.photos` gives a ticket for that photo instead of the whole document.

In browser uploads an `original` photo field immediately following a reduced JPEG `file` supplies the unchanged bytes for viewing and download. It does not count as another page. A group uses the JPEG in its assembled PDF. A single photo keeps only the original. The 95 MB limit includes both.

After upgrading all readers, `papers again photos` with the records service's settings re-reads pre-scan photos and refreshes affected active arrangements. The usual tagging costs apply. It checks the stored bytes, not just the name `scan.pdf`. It leaves ordinary PDFs and corrections alone. For old groups that kept only a PDF, it recovers embedded JPEGs unchanged. Where the old file kept only pixels it names the recovered image `recovered-N.png`; the original encoding, transparency and metadata are unavailable. Uploading the same group again replaces these recovered copies with the actual files.

`cargo test --workspace --locked` needs `TEST_DATABASE_URL` and the reader models. It writes `target/answers.ts` and `target/arrangements.ts` from real HTTP responses and the screen types (`web/src/shared/types.ts` when present, otherwise the copy here). Check with `npm exec --yes --package typescript@5.9.3 -- tsc --noEmit --strict target/answers.ts target/arrangements.ts`. The optional `measure_search` test uses an invented corpus in `PAPERS_CORPUS` with `key.json`, `questions.json`, `filler.json` and `pages/<file>.p<n>.txt`. Use a disposable database.

**2026-12-29 update:** ordered multi-file uploads with multiple results (`papers`), original download, optional detail lines and chapters. Omit `ends`, `lines`, `editions` and `chapters` until available.

Same origin, `/api/v1` prefix. JSON in both directions except files and empty responses. See [types.ts](types.ts) for all bodies. Omit optional properties when unknown. IDs, revisions and tokens are opaque URL-safe strings issued by Papers. No storage-provider identifiers, links, keys or redirects. Scope everything (including images and jobs) to the signed-in home; private/no-store. Errors: `Failure`, including 400 invalid, 401 sign in, 404 gone, 409 stale, 413 too large, 415 unsupported.

| Request | Response |
| --- | --- |
| GET `/catalog` | 200 `Catalog`: all cards, no page text; household-local today; Unsure in review order, unseen dot and its watermark |
| GET `/redaction` | 200 `{profile, revision, rules, level, gamification, appearance}` for this signed-in person only |
| PUT `/redaction` | Same fields except `level`. 200 updated settings, 409 on a different login or stale revision |
| POST `/redaction` | `{level}` from `/unlock/5`, `/unlock/10`, `/unlock/15`, `/unlock/20` or `/unlock/25`. 200 `{before}`. Only raises this person's level |
| GET `/papers/{id}/pages/{n}/layout?size=full` | Base64 JPEG `image` paired with the page’s `lines` (text, fractional letter edges and normalized quadrilaterals). `size` is `thumb` or `full`. Add `&original=true` to locate text on the uncropped original photo instead. Old v1/v2 readings retain their original coordinate space. Missing or unusable layout returns 503, never a bare picture. |
| GET `/admin` | `Admin`: service and queue status, Claude usage in USD, paper counts, sessions and connections |
| POST `/admin/action` | `AdminEnd` → `{ count: number }`, or `AdminJob` → `AdminEstimate`. Omit `expected` for a preview, send the preview count to start. Omit `id` for all papers on `read` or `tag` only. |
| GET `/papers/{id}` | 200 `Paper`: effective values, alternatives, chapters, bill lines and optional `reread` |
| POST `/papers/{id}/reread` without body | 202 `Reread`: start a Sonnet scan of a complete paper or return the current run or used try. Poll detail until `done` or `failed`. Only `failed` with `used: false` allows another try. |
| GET `/papers/{id}/original` | 200 untouched file, original Content-Type and Content-Disposition: attachment with safe filename and UTF-8 filename*. For a paper assembled from photos, return the assembled document as filed |
| GET `/papers/{id}/pages/{n}?size=thumb` or `size=full` | 200 JPEG of the page as read. Add `&original=true` for the uncropped photo. Page numbers start at 1 |
| GET `/papers/{id}/pages/{n}/original` | 200 photo attachment with its filename and media type, or 404 for a non-photo page |
| POST `/search` with `Query` | 200 `Results`: interpreted heading, literal words to mark, ranked hits and near misses with `off` explaining the difference |
| POST `/seen` with `Seen` | 204, acknowledge through that watermark only |
| POST `/papers/{id}/changes` with `Change` | 200 `Changed` |
| POST `/arrange` with `Arrange` | 200 `Arranged`: undo token and resulting active cards in order (empty for delete) |
| GET `/deleted` | 200 `Deleted[]`, restorable papers only, newest deletion first |
| POST `/undo/{token}` without body | 204, restore the prior decision (including unconfirmed guesses and queue membership). Again 204 without a change when it is undone already |
| POST `/uploads` multipart, repeated `file` fields (one or more, JPEG, PNG, WebP or PDF) in capture order | 202 `Upload`; one job per batch. Keep each PDF intact; group consecutive photos into papers on the server |
| GET `/uploads/{job}` | 200 `Upload`; poll once a second to done (at least one card) or failed (error required). `papers` includes every card available so far in input order, including successes on partial failure |
| GET `/auth/connections` (not under `/api/v1`) | 200 `Connection[]`, the assistants that a person of this home has connected |
| POST `/auth/connections/{id}/end` | 204; 404 when it has ended |

**Dates.** `date`, `due` and `ends`, including corrections, use `YYYY-MM-DD`, `YYYY-MM` or `YYYY` at the printed precision. A month follows its days and a year follows its months. Ahead uses the last day of a partial deadline without showing a made-up day. For exchange rates, use the end of the period, or today in the current period. `today`, rate days, activity dates and range bounds remain whole days.

**Catalog.** The client sorts ISO dates newest first, derives Ahead from future due/end dates and shelves from manuals, datasheets, references and undated cards by thing tag, repeated maker, then kind. Include dated companions on thing shelves. Null date alone is normal; only explicit `unsure` keys get a question. `plain` means a text-only first page; the client draws a cover only for manuals and datasheets. Group editions on one card, primary first; edition IDs work on page requests. `ready` of `pages` is reading progress. Return a card as soon as the first page is available. Search matches catalog IDs; return passages in relevance order only for matches inside the paper, including the corresponding page and locations, and matched bill lines separately.

**Reference.** Shelve rate sheets, price lists, standards, public guides, blank forms and worked examples in Library even when dated. Their date can be the effective day. Example amounts, due dates and lines are not charges or questions.

**Decisions.** `box` = left, top, width, height as fractions of the displayed page. Sure is 0–1. `found` has a value; `missing` expects one, `none` does not. Absent fields have no reading. Accept by sending the current value and place; manual entries have null place. Null value explicitly means none. Skip removes the paper permanently from the queue, not the question from the card. Reject stale revisions and undo that would overwrite a newer decision. Re-fetch catalog, open detail and active search after writes.

**Postcards.** Optional reading and correction keys: `recipient` (including a DECT number), `message` (multiline text), `event`, `tracking`. `sender` is FROM. Only detail includes the full message. An unsent postcard can have none of these.

**Money.** ISO code immediately followed by signed decimal in major units (`USD28.40`, `EUR-2.00`, `JPY570`). `amount` is the total; lines are extended amounts in that currency, adjustments included once, no subtotal. An inferred amount is a guess marked unsure. Empty lines mean total only. Optional estimate is USD at USD/unit on `day`, last available rate on or before the paper date (store it), or today for a bill still due. No invented fallback rate.

**Paystubs.** `Paystub` cards use `date` for the pay date, `amount` for net pay and `gross` for gross pay. All three can be corrected. Only detail includes the optional `paystub`: `start` and `end` are optional pay period days, `adp` identifies the format, and `rows` contains `earnings`, `statutory`, `other`, `benefits` and `payments` groups. Each row has `group` and `name`. Optional `hours` and hourly `rate` are plain decimal strings; rates are in major units and may have more than two decimal places. Optional `current` and `ytd` are Money, with negative deductions and positive payments. `failed` lists checks that did not pass in order: `hours`, `gross`, `deductions`, `payments`; empty when proved. Rows are not correction keys. The catalog's `queue` has at most one key of a paystub at a time; `unsure` has all of them.

**Description.** `Paper.description` is the home's Markdown, absent when empty and never included on catalog cards. Send `{ "action": "describe", "revision": "…", "description": "…" }` as a change (up to 20,000 UTF-16 units, no NUL, blank clears it). Like other decisions it has undo and revision checks. It never changes the summary, corrections, page text or review queue. `Hit.inDescription` marks a match without inventing a page. On split it follows `keep`; on join both descriptions are kept in `papers` order, separated by a blank line. A joined description over the limit can still be edited without making it longer.

## Redaction

The browser applies these rules for shoulder privacy. The server never applies them to stored documents, downloads, search, or connected programs. A new login gets `rules: null` (the client's SSN and card examples), while `[]` explicitly removes all rules. A rule has `kind` (`name`, `text` or `pattern`), `label`, `enabled`, `text`, optional `replacement` and optional `alone` (also match a first name alone). There are at most 32 rules. The master switch is local to this login on this device and starts off. The local rule copy is discarded on sign-out.

`appearance` is null for defaults or `{look, amount, speed, blur, back}`. Plain blur is always available. Paws, Stardust, Twinkle, Fog and Glitter unlock at levels 5, 10, 15, 20 and 25. Links are an honor system, not proof of level. `gamification: false` makes all looks available without changing the earned level. `back` is 2 or 4 seconds or 0 for the next tap.

## Arranging papers

- **Next letter:** optional multipart text field `starts`, a JSON array of strictly increasing **one-based file numbers** at which another letter starts, excluding 1. `[3]` with five photos means pages 1–2 and 3–5. A PDF always stands alone. Reject out-of-range starts; default `[]`.
- **Split:** `paper` identifies the input and revision. `starts` is a nonempty list of strictly increasing **one-based page numbers** from 2 through the last page; `[3,6]` creates three papers. `keep` is the one-based output number that inherits corrections without a page. Located corrections follow their pages, with page numbers remapped.
- **Join:** two distinct input revisions, `order` contains every page of each exactly once, in desired order (`{id,page}` uses the old ID and one-based page). The first listed paper in `papers` wins conflicting corrected fields; retain both histories, never replace a correction with a guess. Page order does not change precedence.
- **Originals:** keep source bytes immutable. On derived papers, return `sources` in page order, one `{id,name}` per contributing original. Each is downloadable via `/papers/{id}/original` even if its source card was superseded. Do not show superseded cards in Deleted. Search, highlights and Unsure refer to the new papers and their new page numbers.
- **Delete / restore:** remove from all active views. Keep the paper with corrections for 30 days. `expires` is the first local day it cannot be restored. Restore with the revision from `/deleted`. A source still used by another paper must not be purged.
- **Atomicity:** validate all revisions, membership and page numbers before changing anything. Use the existing `POST /undo/{token}` to reverse the entire action, restoring identities, corrections and review state. Return 409 rather than overwriting a subsequent edit to any affected paper; expired restores and undo after expiry cannot revive removed data. Refresh lists and detail after a change.

Only fully read papers can be split or joined. A derived paper has no newly encoded original: download its sources. The restoration deadline is enforced on reads, restore and undo. Expiry does not destroy stored bytes or history.
