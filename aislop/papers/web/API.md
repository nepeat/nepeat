# Papers screen API v1

**2026-12-29 second update — arranging papers:** `POST /arrange`, `GET /deleted`, undo across papers, optional `Paper.sources` and optional multipart `starts` for Next letter. See the rules below.

**2026-12-29 update:** ordered multi-file uploads with multiple results (`papers`), original download, optional detail lines and chapters. Omit `ends`, `lines`, `editions` and `chapters` until available.

Same origin, `/api/v1` prefix. JSON in both directions except files and empty responses. See [types.ts](src/shared/types.ts) for all bodies. Omit optional properties when unknown. IDs, revisions and tokens are opaque URL-safe strings issued by Papers. No storage-provider identifiers, links, keys or redirects. Scope everything (including images and jobs) to the signed-in home; private/no-store. Errors: `Failure`, including 400 invalid, 401 sign in, 404 gone, 409 stale, 413 too large, 415 unsupported.

| Request | Response |
| --- | --- |
| GET `/catalog` | 200 `Catalog`: all cards, no page text; household-local today; Unsure in review order, unseen flag and its watermark |
| GET `/admin` | `Admin`: service and queue status, Claude usage in USD, paper counts, sessions and connections |
| POST `/admin/action` | `AdminEnd` → `{ count: number }`, or `AdminJob` → `AdminEstimate`. Omit `expected` for a preview, send the preview count to start. Omit `id` for all papers on `read` or `tag` only. |
| GET, PUT `/redaction` | Read or replace the signed-in person's rules and appearance. [Personal settings](../api/API.md#redaction) |
| GET `/papers/{id}/pages/{n}/layout?size=full` | 200 `{image, lines}`: base64 JPEG paired with its line quadrilaterals, text and fractional character edges. Use `size=thumb` for small pictures and `&original=true` for uncropped photo coordinates. `lines` is empty when the page was read and has no text, and absent while it is not read or when reading it failed. Then the picture has nothing to cover. 503 when there is no picture. |
| GET `/papers/{id}/pages/{n}/layout?size=full&image=false` | 200 `{lines}`: only the text and its places, to four decimals, for selecting and marking text over the picture. 400 with `original=true`, because the lines of a photo are not kept |
| GET `/papers/{id}/pages` | 200 `Pages`: for each page in order `{ratio}`, its width by its height, or null while it is not read. `?text=true` adds `lines`, the same texts in the same order as in `layout`, so that the whole paper can be searched before its pages are loaded |
| GET `/papers/{id}` | 200 `Paper`: effective values, alternatives, chapters, bill lines, optional `reread` and `photos` |
| POST `/papers/{id}/reread` without body | 202 `Reread`: **Reparse**: ask Sonnet to read the paper again |
| POST `/papers/{id}/inventory` with `{household?}` | 200 `Inventory`: sent to inventory as the paper is now. 400 unless it is a Bill or Receipt, 409 with `households` when one has to be chosen, 403 when the person has none there, 503 when inventory does not answer. Sending again corrects what waits and leaves alone what an order has |
| GET `/papers/{id}/inventory` | 200 `Inventory`: what became of it there. 404 without an inventory; then `Catalog.inventory` is false |
| GET `/papers/{id}/original` | 200 untouched file, original Content-Type and Content-Disposition: attachment with safe filename and UTF-8 filename*. For a paper assembled from photos, return the assembled document as filed |
| GET `/papers/{id}/pages/{n}?size=thumb` or `size=full` | 200 page image (the scan for a photo); page numbers start at 1 |
| GET `/papers/{id}/pages/{n}?size=full&original=true` | 200 original photo for viewing |
| GET `/papers/{id}/pages/{n}/original` | 200 unaltered photo file, with original Content-Type and attachment headers as for the whole paper |
| POST `/search` with `Query` | 200 `Results`: interpreted heading, literal words to mark, up to 100 ranked hits, the IDs of the other matches in `rest`, and near misses with `off` explaining the difference |
| POST `/seen` with `Seen` | 204, acknowledge through that watermark only |
| POST `/papers/{id}/changes` with `Change` | 200 `Changed` |
| POST `/arrange` with `Arrange` | 200 `Arranged`: undo token and resulting active cards in order (empty for delete) |
| GET `/deleted` | 200 `Deleted[]`, restorable papers only, newest deletion first |
| POST `/undo/{token}` without body | 204, restore the prior decision (including unconfirmed guesses and queue membership). Again 204 without a change when it is undone already |
| POST `/uploads` multipart, repeated `file` fields (one or more, JPEG, PNG or PDF) in capture order | 202 `Upload`; one job per batch. Keep each PDF intact; group consecutive photos into papers on the server |
| GET `/uploads/{job}` | 200 `Upload`; poll once a second to done (at least one card) or failed (error required). `papers` includes every card available so far in input order, including successes on partial failure |

**Dates.** `date`, `due` and `ends`, including corrections, use `YYYY-MM-DD`, `YYYY-MM` or `YYYY` at the printed precision. A month follows its days and a year follows its months. Ahead uses the last day of a partial deadline without showing a made-up day. For exchange rates, use the end of the period, or today in the current period. `today`, rate days, activity dates and range bounds remain whole days.

**Added.** A card without a date has `added`, the household-local day its original was uploaded (for a joined paper the first of them). Place it by that day wherever papers are placed by date, among the dated ones: order, months, years, date filters and searches for a time. Show it as "Added" and never as the date. `date` stays null, asks nothing and can be corrected, and `added` is gone once there is a date.

**Catalog.** The client sorts ISO dates newest first and derives Ahead from future due/end dates. Every card stands on one Library shelf, by thing tag, repeated maker, then kind, newest first. Null date alone is normal; only explicit `unsure` keys get a question. `plain` means a text-only first page; the client draws a cover only for manuals and datasheets. Group editions on one card, primary first; edition IDs work on page requests. `ready` of `pages` is reading progress. Return a card as soon as the first page is available. Search matches catalog IDs; return passages in relevance order only for matches inside the paper, including the corresponding page and locations, and matched bill lines separately.

**Description.** `Paper.description` is the home's Markdown, absent when empty and never included on catalog cards. Send `{ "action": "describe", "revision": "…", "description": "…" }` as a change (up to 20,000 UTF-16 units, no NUL, blank clears it). Like other decisions it has undo and revision checks. It never changes the summary, corrections, page text or review queue. `Hit.inDescription` marks a match without inventing a page. On split it follows `keep`; on join both descriptions are kept in `papers` order, separated by a blank line. A joined description over the limit can still be edited without making it longer.

**Reference.** For rate sheets, price lists, standards, public guides, blank forms and worked examples. Their date can be the effective day. Example amounts, due dates and lines are not charges or questions.

**Unreadable originals.** When reading fails repeatedly before the first page, return an undated card with the filename as title, kind `Unreadable`, and `pages` and `ready` both zero. It can be described, downloaded, deleted and restored, not corrected or arranged. A zero-page card does not count as a successful upload.

**Reparse.** Only for complete papers (`ready` = `pages` > 0), once per paper per model. Repeating the POST during a run or after a used try returns 202 with the current `Reread` without starting another. Only detail carries `reread`. While `state` is `running`, poll detail once a second, including after reopening a paper. Refresh the catalog, detail and active search when it settles. `day` is a `YYYY-MM-DD` day. For `done`, `changes` lists short labels to display as given (e.g. `Title`, `Date: 2026-11-08?`, `Amount: USD14.88`, `Bill lines`, `Search text`); absent or empty means nothing changed. For `failed`, show `error` and allow another try only if `used` is false. A reread changes guesses, never corrections.

**Unsure.** Count distinct paper IDs in `queue`, in first-question order. Highlight the count for `unseen`. Cards with nonempty `unsure` and no question in `queue` are skipped; show those after the queue, uncounted. After resolving a question advance to the following paper, wrapping to the start of the queue. A paper with other questions stays in the list.

**Photo pages.** `photos` on a paper detail lists the one-based page numbers with an original photo, including single photos and groups. After splitting or joining, use the resulting paper's ID and page numbers, not its sources. Omit `photos` when there are none. Text locations refer to the scan, never to the original photo.

**Photos in parts.** Send the photos of one paper unchanged. Over 30 MB they go in several requests, together up to 95 MB, without PDFs or `starts`: `more=true` in all but the last and `more=false` in that, `first` with the one-based number of the first photo, and the `job` of the first answer in the others. Each answer is an `Upload` in state `waiting`. Sending a part again changes nothing, so go on with the first one that has no answer. A 404 means that the upload is unknown: start again.

**Long page.** For 2–10 overlapping photos of one page in any order, send `long_page=true` as a text field with the unchanged photos as `file`, no PDFs or `starts`. They can come in parts too. The answer does not wait for the join. `Upload.joined` comes with the papers: true on success, false if the photos were kept as separate pages, and absent for ordinary uploads. On a paper with `joined: true`, `photos` lists original photo indexes in page then upload order. `photoPages` gives the corresponding scan page numbers. The first photo keeps its page number, with extras numbered after the last page: `photos: [1,3,2]`, `photoPages: [1,1,2]`. Use the photo index for both original endpoints, and the page number for the scan.

**Decisions.** `box` = left, top, width, height as fractions of the displayed page. Sure is 0–1. `found` has a value; `missing` expects one, `none` does not. Absent fields have no reading. Accept by sending the current value and place; manual entries have null place. Null value explicitly means none. Skip removes the paper from the queue, not the question from the card. Reject stale revisions and undo that would overwrite a newer decision. Re-fetch catalog, open detail and active search after writes.

**What the client relies on.** A 4xx means that nothing was changed. After a 5xx, a broken connection or 20 seconds without an answer (uploads have no limit) it takes the outcome as unknown, loads again and shows what the server has. So an upload can arrive twice: the same files in the same order must return the same papers, assembled photos included. A new `revision` only follows a new value or decision, not reading progress. Search returns the best hits, not thousands, and only the IDs of the rest. The catalog is loaded after each decision, so compress it.

**Postcards.** Optional reading and correction keys: `recipient` (including a DECT number), `message` (multiline text), `event`, `tracking`. `sender` is FROM. Only detail includes the full message. An unsent postcard can have none of these.

After a reread keep earlier guesses and their page locations in `choices` when they differ from the current value. Keep the earlier bill lines if no bill was found. A missing value opens an empty editor without focusing it. An untouched editor does not hold a resolved question open.

**Money.** ISO code immediately followed by signed decimal in major units (`USD28.40`, `EUR-2.00`, `JPY570`). `amount` is the total; lines are extended amounts in that currency, adjustments included once, no subtotal. An inferred amount is a guess marked unsure. Empty lines mean total only. Optional estimate is USD at USD/unit on `day`, last available rate on or before the paper date (store it), or today for a bill still due. No invented fallback rate.

**Photos.** `Photo` is a picture that is not a document. It has a title, a summary and usually nothing else, no key in `unsure`, and stands with the other undated papers in Library.

**Paystubs.** `Paystub` cards use `date` for the pay date, `amount` for net pay and `gross` for gross pay. All three can be corrected. Only detail includes the optional `paystub`: `start` and `end` are optional pay period days, `adp` identifies the format, and `rows` contains `earnings`, `statutory`, `other`, `benefits` and `payments` groups. Each row has `group` and `name`. Optional `hours` and hourly `rate` are plain decimal strings; rates are in major units and may have more than two decimal places. Optional `current` and `ytd` are Money, with negative deductions and positive payments. `failed` lists checks that did not pass in order: `hours`, `gross`, `deductions`, `payments`; empty when proved. Rows are not correction keys. The catalog's `queue` has at most one key of a paystub at a time; `unsure` has all of them.

## Arranging papers

- **Next letter:** optional multipart text field `starts`, a JSON array of strictly increasing **one-based file numbers** at which another letter starts, excluding 1. `[3]` with five photos means pages 1–2 and 3–5. A PDF always stands alone. Reject out-of-range starts; default `[]`.
- **Split:** `paper` identifies the input and revision. `starts` is a nonempty list of strictly increasing **one-based page numbers** from 2 through the last page; `[3,6]` creates three papers. `keep` is the one-based output number that inherits corrections without a page. Located corrections follow their pages, with page numbers remapped.
- **Join:** two distinct input revisions, `order` contains every page of each exactly once, in desired order (`{id,page}` uses the old ID and one-based page). The first listed paper in `papers` wins conflicting corrected fields; retain both histories, never replace a correction with a guess. Page order does not change precedence.
- **Originals:** keep source bytes immutable. On derived papers, return `sources` in page order, one `{id,name}` per contributing original. Each is downloadable via `/papers/{id}/original` even if its source card was superseded. Do not show superseded cards in Deleted. Search, highlights and Unsure refer to the new papers and their new page numbers.
- **Delete / restore:** remove from all active views. Keep the paper with corrections for 30 days. `expires` is the first local day it cannot be restored. Restore with the revision from `/deleted`. A source still used by another paper must not be purged.
- **Atomicity:** validate all revisions, membership and page numbers before changing anything. Use the existing `POST /undo/{token}` to reverse the entire action, restoring identities, corrections and review state. Return 409 rather than overwriting a subsequent edit to any affected paper; expired restores and undo after expiry cannot revive removed data. Refresh lists and detail after a change.
