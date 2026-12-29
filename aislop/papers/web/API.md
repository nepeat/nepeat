# Papers screen API v1

**2026-12-29 update:** ordered multi-file uploads with multiple results (`papers`), original download, optional detail lines and chapters. Omit `ends`, `lines`, `editions` and `chapters` until available.

Same origin, `/api/v1` prefix. JSON in both directions except files and empty responses. See [types.ts](src/shared/types.ts) for all bodies. Omit optional properties when unknown. IDs, revisions and tokens are opaque URL-safe strings issued by Papers. No storage-provider identifiers, links, keys or redirects. Scope everything (including images and jobs) to the signed-in home; private/no-store. Errors: `Failure`, including 400 invalid, 401 sign in, 404 gone, 409 stale or already undone, 413 too large, 415 unsupported.

| Request | Response |
| --- | --- |
| GET `/catalog` | 200 `Catalog`: all cards, no page text; household-local today; Unsure in review order, unseen dot and its watermark |
| GET `/papers/{id}` | 200 `Paper`: effective values, alternatives, chapters, bill lines |
| GET `/papers/{id}/original` | 200 untouched file, original Content-Type and Content-Disposition: attachment with safe filename and UTF-8 filename*. For a paper assembled from photos, return the assembled document as filed |
| GET `/papers/{id}/pages/{n}?size=thumb` or `size=full` | 200 image, upright, uncropped, same aspect ratio; page numbers start at 1 |
| GET `/search?q=…` | 200 `Results`: interpreted heading, literal words to mark, ranked hits and near misses with `off` explaining the difference |
| POST `/seen` with `Seen` | 204, acknowledge through that watermark only |
| POST `/papers/{id}/changes` with `Change` | 200 `Changed` |
| POST `/undo/{token}` without body | 204, restore the prior decision (including unconfirmed guesses and queue membership) |
| POST `/uploads` multipart, repeated `file` fields (one or more, JPEG, PNG or PDF) in capture order | 202 `Upload`; one job per batch. Keep each PDF intact; group consecutive photos into papers on the server |
| GET `/uploads/{job}` | 200 `Upload`; poll once a second to done (at least one card) or failed (error required). `papers` includes every card available so far in input order, including successes on partial failure |

**Catalog.** The client sorts ISO `YYYY-MM-DD` days, newest first, derives Ahead from future due/end dates and shelves from undated cards by thing tag, repeated maker, then kind. Include dated companions on thing shelves. Null date alone is normal; only explicit `unsure` keys get a question. `plain` means a text-only first page; the client draws a cover only for manuals and datasheets. Group editions on one card, primary first; edition IDs work on page requests. `ready` of `pages` is reading progress. Return a card as soon as the first page is available. Search matches catalog IDs; return passages in relevance order only for matches inside the paper, including the corresponding page and locations, and matched bill lines separately.

**Decisions.** `box` = left, top, width, height as fractions of the displayed page. Sure is 0–1. `found` has a value; `missing` expects one, `none` does not. Absent fields have no reading. Accept by sending the current value and place; manual entries have null place. Null value explicitly means none. Skip removes the paper permanently from the queue, not the question from the card. Reject stale revisions and undo that would overwrite a newer decision. Re-fetch catalog, open detail and active search after writes.

**What the client relies on.** A 4xx means that nothing was changed. After a 5xx, a broken connection or 20 seconds without an answer (uploads have no limit) it takes the outcome as unknown, loads again and shows what the server has. So an upload can arrive twice: the same files in the same order must return the same papers, assembled photos included. A new `revision` only follows a new value or decision, not reading progress. Search returns the best hits, not thousands. The catalog is loaded after each decision, so compress it.

**Money.** ISO code immediately followed by signed decimal in major units (`USD28.40`, `EUR-2.00`, `JPY570`). `amount` is the total; lines are extended amounts in that currency, adjustments included once, no subtotal. An inferred amount is a guess marked unsure. Empty lines mean total only. Optional estimate is USD at USD/unit on `day`, last available rate on or before the paper date (store it), or today for a bill still due. No invented fallback rate.
