# papers

Takes papers in, reads and tags them, and keeps the originals and everything that was found, guessed and
corrected. The [screens](web/README.md) also keep a searchable Markdown description for each paper in a space, such as a home or a hackerspace.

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
| `papers tagger` | Guesses and itemized bills from the first five pages. Claude Haiku 5.5 when configured, otherwise local rules. On request, Sonnet 5.6 reads the first three page pictures. Only the spending ledger is kept by this service. |

The services speak plain HTTP, and [`wire.rs`](crates/papers/src/wire.rs) is all of it. Another reader or tagger only has
to answer `/healthz` and `/look` with `/read`, or `/tag`. Originals go through [`files.rs`](crates/papers/src/files.rs),
under the SHA-256 of what is in them.

The reader uses separate processes for open pages, thumbnails and background work. Ordinary PDF pictures use just
PDFium, without loading the OCR models. The API keeps recent pictures in memory. At idle it also makes one thumbnail
per original, starting with newly read first pages and then working backwards. This is optional: a missing or stale
thumbnail is drawn on demand. The cached JPEG is checked against the source and scan layout. It never replaces the
visibility or session checks, the current text positions or the covers drawn by the browser.

These derivatives live in `thumbnails/` in the bucket, or beside the local file as `.thumb`. They use the original's
generation and go away with it. They are rebuildable and not part of the file backup.

Four crates have no dependency on papers: [`job-queue`](crates/job-queue), [`page-reader`](crates/page-reader),
[`sign-in`](crates/sign-in) and [`claude-budget`](crates/claude-budget) (Messages, workload identity and a monthly
spending limit).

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
wrong ones can come to the total too. Lines that add up neither prove a doubtful total nor put a verified total in Unsure.
Payments and subtotals appear below the total with their own prices and places. Neither counts as a charge.
On text receipts a matching printed total or payment label can verify the amount even if the only line repeats it.
If a purchase is split into several orders, the tagger adds the printed final totals only when it finds one for each
order in the same currency. The sum is inferred and stays in Unsure. A payment sent is positive when its receipt
names the payee and confirms the amount debited; refunds keep their printed sign.
When the lines of a bill or receipt leave out a quarter of the total or more, the
total is a question in Unsure until somebody confirms it. A line keeps its `id` when the paper is read or tagged again.

A bare `$` means the currency in `HOME_CURRENCY` (USD), and `03/04` is the day as it is written there, unless the paper points
to another country: with a currency code, an address, a tax like GST, or its language. A paper that points to two is unsure.

## Papers from another archive

`papers file-in FILE...` sends files the way the screens do, with the same checks, and needs the settings of `papers api`. It
runs without a sign-in, because whoever can start it has the database already, and opens no port. Each file waits until the
one before is read and tagged, so papers that somebody adds meanwhile are not held up. The log has the number of each paper
and the SHA-256 of its file, and no names. A file that was there already stays one paper, so a run that broke off can be
started again.

For a file that came in an email, put `--emailed WHEN` before it, with the day (`2026-12-03`) or the time of its `Date` header
with the zone (`2026-12-03T18:05:00-08:00`), which becomes the day in `PAPERS_ZONE`. It counts for the one file behind it.
That day is kept apart from the date on the paper: it places a paper that has none, and never replaces one.

To take back a wrong batch, use the API settings and only the full hashes of files that batch added:

```sh
papers delete "$hash_a" "$hash_b"                  # preview filing numbers and reasons for skips
papers delete "$hash_a" "$hash_b" --apply PREVIEW  # replace PREVIEW with the value printed above
```

Check the numbers first. A hash identifies a file, not a batch. Only active originals in `PAPERS_HOME` with a single
upload recorded as new qualify. Repeated uploads (including retries), unknown upload history, shared files, grouped
photos, papers not yet in the library, split or joined papers and linked versions are skipped. A changed selection or
revision stops the whole operation. Restore individual papers from **Deleted** before normal permanent removal.
This command never purges files.

## Correct a paper

With the API settings, `papers correct PAPER amount|kind VALUE` previews a single change in `PAPERS_HOME`.
Use the number in the paper's address. The preview shows private values; keep it and the undo token out of shared logs.

```sh
papers correct 18 amount EUR9.80
papers correct 18 amount EUR9.80 --apply PREVIEW
papers correct 18 kind Receipt
```

Replace `PREVIEW` with the token just printed. A different paper, revision, field or value needs a new preview.
The command opens no port and uses the screen's decision and undo history. The last change can be reversed with
`POST /api/v1/undo/{token}` while signed in. Changing a total does not correct its lines.

For several corrections at once, pipe a JSON array into `papers correct --batch`. Each entry needs the filing
number, the full SHA-256 of the original and the fields to change (`kind`, `amount`, `date`, `sender`,
`due`, `ends`, `maker`, `model`, `title` or `summary`):

```json
[{"paper":18,"sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "changes":[{"field":"kind","present":"Letter","value":"Payment"}]}]
```

Use `present: null` for a missing value, standard names for kinds and an empty array for a check only.
Use active, unpaired originals, not splits or joins. The preview lists each paper, its kind, questions, skip
state, planned fields and a digest of amount, date, sender, title and lines. A field already corrected or
different from `present` is skipped. Repeat the same input with `--apply PREVIEW`. All originals and revisions
must still match. `papers correct --undo-batch PREVIEW` reverses the batch together without disturbing edits
to other fields. An intervening correction to the same field stops the whole undo.
Neither command asks the tagger.

To confirm an open question, set `present` and `value` to the same printed value and add `"confirm":true`
to that change. This keeps the place on the page. Without this flag a matching value still does nothing.
For one questioned bill line use `"changes":[],"line":{"key":"line:42","present":"EUR1.00","value":"EUR-1.00"}`.
To set apart printed payments or overlapping totals on a bill with a line question, use
`"changes":[],"noncharges":[{"key":"line:42","present":"EUR1.00","kind":"payment","quote":"Paid by card 1.00"}]`.
Use `subtotal` for a group or included tax already counted elsewhere. Check the meaning against the original
before applying: the command checks each exact quote on the line's page, not what the words mean.
It keeps each amount and location. A changed, missing or corrected target skips the entire bill.
The whole bill must then add up to its total in one currency. Neither mode accepts a skipped question or
overwrites a correction. For a page without text, `(umask 077; papers correct --inspect-page PAPER PAGE > page.jpg)`
writes the visible page to a new file. Use a private directory and unused filename. Count from one and
delete the file after review.

To check a selection first, pipe a JSON array of filing numbers into `papers correct --inspect-batch`.
The read-only report includes original hashes, revisions, totals, line amounts, the time of the current
total correction and the last total or line decision (including undo). It counts papers and questions in
Unsure and fingerprints the other catalog cards and each selected paper's non-line fields. Keep it private.

For a refund, use `"changes":[],"flip_lines":true` on its entry. This reverses every nonzero line amount
including discounts, fees and tax, only when the result matches the negative total exactly in its currency.
A missing amount, a previous line correction or a mismatch leaves the whole bill alone. The preview names
each affected line or the reason for skipping the bill. Check the history and revisions before applying.

To say when the emails of papers that are already here were sent, pipe `[{"sha256":"…","emailed":"2026-12-03"}]` into
`papers correct --emailed`. The preview lists only papers that would look different and counts the rest. A paper that has
such a day keeps it, and the command stops if any date would change. Save it with `--apply PREVIEW`.
It prints what `papers correct --undo-emailed BATCH` needs to take those days out again. A day that an upload of the same file
has brought stays.

**Payment** covers paying off a credit card and moving money between your own accounts, including a brokerage.
Completed wires and bank loan payment notices retain their existing treatment. A payment to a vendor is a
Receipt, including a clinic payment plan, rent, insurance or an automatic payment to a utility.
Its date is the local day of the notice, not the day the money was posted or processed.
An invoice stays a Bill even when paid, and an account overview stays a Statement.

## Phone photos

The app sends at most 30 MB at once, unless a single file is larger, because Cloudflare ends a request after about 125
seconds. The photos of a larger letter, and of a long page, come in several requests of one upload, unchanged and
together at most 95 MB. `papers records` makes the paper once all are here. After a broken connection the app goes on
with the part that is missing. Sending the same photos again in one request or in several gives the same paper.

For a long receipt, choose **Long page** instead of adding another page. Keep both long edges in view and overlap
about a third of each shot with the last. The guide shows the previous end. The browser requests the back camera
and the largest still it can take, otherwise it saves the video frame. Use **Phone camera** for fine print when the
stream is soft, or **Choose photos** for pictures already taken. Review, retake or remove shots before sending.

The photos are joined behind the answer, as a job of `papers records` that waits for a reader that is off. The reader
takes one photo after the other: it follows the two sides, corrects perspective and light, turns a strip that is
upside down and reads its rows. Two strips belong together only when every row that both should show is there on both,
with the same numbers, and when there is no second way to lay them over each other. Only rows that a photo cuts off at
its end may differ, and one row in sixteen, for letters that were misread. The cut goes through blank paper between
two rows that follow each other on both strips, so no row is lost or doubled. A photo that shows nothing new is left
out. In all other cases, such as a gap, fewer than four common rows, photos of two receipts, many equal rows, words
beside the strip or a result over 24,000 pixels tall, the photos stay separate pages in upload order. Originals remain
available either way. Photos on both sides of a gap that end and begin with exactly the same rows cannot be told from
an overlap.

The joined file is one JPEG, 1,344 pixels wide. The viewer keeps that width, and the reader cuts near whitespace
into non-overlapping sections for OCR, mapping rows and highlights back to one page. **Photos** lists its originals.
The ordinary text limit for Haiku still applies. On a single tall page, **Reparse** sends up to
three consecutive sections as one page instead of shrinking the whole receipt into one picture. The integration
test uses scaled versions of the invented North Pier photos from `web/dev/receipt.ts`.

The page viewer opens on **Scan**. **Original** shows the camera view; the download beside it gets the original file,
also for one page of a group or of a rearranged paper. Downloading a whole group still gives its assembled PDF.

The reader does this after filing, and draws the same view on demand. On a 720-pixel proof it looks for the edges of the
paper and projects its four corners to a rectangle with a narrow margin. An edge counts when the light
shows it, or when U²-Net (small, Apache 2.0, 4.6 MB, on this machine) sees the paper end there and the light does not
contradict. Where a paper leaves the photo, the photo's border takes the place of the edge. The photo stays whole when
the model sees paper outside, or when more than a few words lie there, as with two papers in one photo. A small spill
in the model's outline is allowed when all four edges show a strong transition to a darker background. If no outline
passes, the reader tries the model again with darker shadows. It checks the edges against the original light. This
second outline needs four strong edges, a clear mask, and agreement with the first mask except for dark background.
It must contain every corner of every detected line of text and uses only a straight perspective correction. It estimates
illumination from the lighter pixels near each point, and leaves color prints and dark cards as they are. It doesn't
fill in missing print. A fold with no effect on the visible outline, a hard shadow or a bright reflection can remain.
Ordinary PDFs bypass this path.

Only a matching curve along opposite edges can suggest a bend. The reader tries a smooth bow only if it aligns the
print better than both the photo and the rectangle. It must also preserve confident words and score at least as well
on both readings. Otherwise the scan stays rectangular.

The reader compares the text on the scan with the text inside the page on the original, favoring the original on a
close call. It maps the locations into the scan before tagging. Neither the scan nor the extra reading is sent to a new
service. Only one reading goes to the configured tagger as before.

Version 5 keeps the previous rendering for version 3 and 4 readings. With the records settings and all readers upgraded,
`papers again scans 7 12` previews a selection of active, unshared photo papers by filing ID without printing their text
or saving anything. Append `--apply` to recompute and save the selection together. This does not retag: saved corrections
and places move with the page, and the previous text stays unless the new reading includes it at equal or better
confidence. An unmappable place stops the whole selection. `papers again scans 7 12 --undo` restores the previous
readings and positions if nothing has changed since. Neither operation changes original files or restitches long pages.
Deploy the compatibility build (writes version 4, reads both) to all services before enabling version 5 writes.
Once any version 5 reading exists, roll back only to that compatibility build, never to an earlier reader.

A page can be photographed upside down or sideways. A model says which way up it is, and is sometimes wrong. When the
letters of a page make no sense (less than 0.87 sure on average, where a good reading has over 0.9 and one upside down at
most 0.8), the page is also read the other way up and the better reading counts. Good readings cost no extra time.
`papers again garbled` lists the saved pages that make no sense, and has the reader show what a new reading would give.
It needs the records settings and the upgraded reader, prints no text and saves nothing. `papers again garbled 12 34`
then has these papers read again. Lines beside an answer of Sonnet that miss the total are made again from the new text,
without asking Claude for them. A new reading of a file is tagged by Haiku as usual.

PDF reader version 6 counts the combined area of scanner strips on pages with fewer than 300 non-space characters.
The strips must cover over 70% of the page and fill over 95% of their bounding rectangle, so separated photos and
logos do not count as a single scan.
Photo readings and their saved views stay on version 5. With the records settings and all readers upgraded, run
`papers again tiles` to list active papers where the strips were skipped. The preview only reads originals and prints
the count, paper numbers and command. `papers again tiles --apply 12 34` requires the exact numbers from a fresh preview.
It queues the affected source files and their arrangements, including any other papers sharing those sources.
Normal tagging costs apply.

After migration `0011` and once all readers are on version 3, run `papers again photos` once with the records settings.
It recovers old grouped photos, then queues old photo readings and affected arrangements, not scanner PDFs. Until a photo
is read again it is shown as it was taken, because its places were found on it. Places of corrections, bill lines and
Sonnet's answers move along to the scan, so a corrected line stays the same line. Normal tagging costs apply.

A JPEG embedded in an old group comes back unchanged; if only the pixels survived, the recovered file is a PNG. A
browser reduction made before this release cannot be undone. For a rollback keep the migration in the build: older SQLx
binaries reject unknown applied migrations. Restore the old reader and re-read affected photos before relying on
locations in the old view.

`python dev/phone.py /tmp/photos` (NumPy, Pillow, OpenCV and DejaVu Sans Mono) draws invented test receipts, with a
page mask and exact text beside each photo. `papers read FILE` uses the same reader and local rules as the service.

## Signing in

`papers api` is closed to everybody until it knows who may come in. [`sign-in`](crates/sign-in) is its door: Google says
who somebody is, a list says who may come in, and a session of our own remembers it for 30 days. Everything is behind it,
also pages, pictures, originals and uploads. In front of it are only `/healthz`, the pages for signing in under `/auth/`,
and how an assistant introduces itself (`/.well-known/oauth-…`, `/oauth/register`, `/oauth/token`).

| Setting | Value |
| --- | --- |
| `PUBLIC_URL` | Where people open it, such as `https://papers.example.com`, without a path |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | A client of the type **Web application** in the Google Cloud console, with the redirect URI `PUBLIC_URL/auth/callback` |
| `SIGN_IN_EMAILS` | The addresses of the Google accounts that may come in, with commas between them |
| `SIGN_IN_ADMINS` | Optional comma-separated addresses from `SIGN_IN_EMAILS` that can open `/admin`. Empty by default; a badly written list lets nobody in. |
| `TRUST_TRAEFIK` | `1` behind a proxy that replaces `X-Real-IP`, and only if nothing else reaches the port. Without it, all visitors behind a proxy share the limits for tries. |
| `PAPERS_WEB` | The folder with the screens, `web/dist` after `pnpm run build`. The image has them and sets this. |

A setting that is missing or wrong closes it, and the log says which one. `PAPERS_LOCAL=1` lets everybody in who reaches
the port, and does not start together with `PUBLIC_URL`. Use it for invented papers only.

- **Somebody new:** add the address and restart. **Somebody less:** take it out and restart. That ends their sessions.
- **A lost phone:** `docker compose exec api papers sign-out` signs everybody out everywhere and ends all connections.
- **A new Google account with an old address:** after the first sign-in only the account counts, not its address. Forget
  the old one with `DELETE FROM sign_in_logins WHERE address = '…'`.

To try it without Google, run `cargo run --package sign-in --example stand_in` and give `papers api` what it prints. Then
`http://localhost:8080` is a good `PUBLIC_URL`, because browsers keep the cookies there without https.

## Administration

The Admin link appears after Connections. It needs a signed-in browser session, even in local mode.
The API checks `RECORDS_URL`, `READER_URL` and `TAGGER_URL` at `/healthz`. The queue and collection counts
cover the installation; only this space's failed paper numbers and actions are available. Read and tag run
the normal workers, not **Reparse**. The preview is the maximum for one Haiku send per job. A retry
can cost extra, always subject to the shared limit. Changes to a person's answers are not part of these jobs.

Set `CLAUDE_MONTHLY_BUDGET_CENTS` on the tagger and API together and restart both to change the limit.
Usage is grouped by UTC reservation date. Unsettled requests stay held. Earlier totals cannot be broken
down by day or use. Older originals may have no recorded byte count or source. Refused sign-ins count
unlisted or unverified accounts since this API process started, not failed network requests.

## Two versions of one receipt

Bills and receipts have a searchable **Receipt number**. Correct it like the sender or total. It identifies a
purchase only together with the sender. `papers again numbers` previews how many numbers the printed labels in
existing readings can supply, without any model calls. Only `--apply` saves them. It skips shared originals,
corrections and existing numbers.

Choose **Upload digital** on a scan, or upload normally and choose a matching sender and number. Compare the
two before joining. Differences and missing details need **Join anyway**. The scan keeps its identity, items and
values; the digital file fills missing purchase details. Corrections take priority, the scan's first. Both files
keep their own readings. **Remove digital** makes the two separate papers again. Replacing a digital version
also leaves the previous one in the library. Separate them before splitting or rearranging pages.

The viewer and MCP show the digital file first. MCP lists one paper with `scan_available: true`. Deleting
or restoring the entry affects both files.

## Sending to inventory

**Send to inventory** on a bill or a receipt passes it to [binventory](../binventory), where it waits under **Orders** until
somebody pairs it with an order, makes a new one from it, or dismisses it. The values go as they are now, with every
correction, together with the digital file when present. Changing versions does not resend the invoice.
A part of a split or joined paper goes as a PDF of its own pages, and so does a file
over 15 MB. Claude is not asked. Sending again corrects what waits. What became of it is known only in inventory, and
papers asks when the paper is open.

| Setting | Value |
| --- | --- |
| `INVENTORY_URL` | Where inventory is for people, for the links |
| `INVENTORY_SERVER` | Where `papers api` reaches it, such as `http://binventory.nepeat-binventory:8081` |
| `INVENTORY_TOKEN_FILE` | A Kubernetes service account token for the audience `inventory-invoices`. It is read each time, because Kubernetes replaces it |

All three or none. Without them there is no button. Inventory gets the issuer, account number and address of the person who
pressed, and puts the paper into a space only when all three match a login there.
Papers does not offer a negative total to inventory as a purchase.

## Assistants

An assistant that speaks the Model Context Protocol connects to `PUBLIC_URL/mcp` (streamable HTTP, OAuth, automatic
registration). It leads to a page here on which a signed-in person says yes. Then it can search, list and read papers with
their pages and originals, and add new ones, for this space only. It cannot change or delete any. `read_paper`
returns the optional `description` of the paper separately from the summary and page text. Reading and tagging
never receive or replace descriptions.

- **Files** go through an address that a tool hands out, with a ticket in a header: for one file, one try and 15 minutes.
- **Limits:** each connection gets 600 upload tickets and 3 GB an hour and 600 MCP requests a minute. Ask for a ticket
  only when ready to send: unused tickets count too. Assistants share one of the three upload slots. Send one paper
  at a time, up to 95 MB. New screen uploads go ahead of queued imports, without interrupting work in progress.
  Later parts of long papers and retries still take turns.
  The monthly limit for Claude applies to both. For several thousand files, use `papers file-in` instead.
- **Ending one:** Connections, beside Sign out. It also ends after 90 days without use, when its person is taken off the
  list, and when somebody uses an old copy of its token. Signing out in a browser does not end it.

The database has only hashes of the tokens. A token lasts an hour and is renewed by the assistant.

## When something is off

Whoever gets a number for a paper can throw the file away: it is kept, and the job that reads it was noted with it.

| Off | What happens |
| --- | --- |
| Reader or tagger | The paper is taken in. It gets its text and values by itself after the part is back. |
| Database or file store | The paper is refused with an error. What is kept already waits and goes on. |
| Records service | Nothing is taken in. Half-read files go on where they stopped, after a crash within a minute. |

An outage is waited for without an end. A paper that fails by itself is tried five times and then listed as given up. It
gets five new tries when the same file comes again, which also replaces a damaged original, or with `papers again`. A file
with more than 100 pages or more than eight pages to read from pictures is read in parts, and others get their turn
between them. A part may be shorter when the pages have a lot of text.

The reader does its work in a second process. One that takes longer than `READER_SECONDS` (300) for a part, or dies, costs
that part a try and nobody else. Pictures above 600 MB of points and PDFs with more than 5,000 pages are refused.

## Claude

Without credentials, tagging is local. Setting up Claude sends **every paper**, including tax and health
papers, as up to 6,000 characters of numbered text from the first five pages, plus `HOME_CURRENCY` and the [known names](#the-same-name-in-several-spellings)
that stand in it. Not the file itself, except for papers without text.

**Papers without text** go to Haiku as pictures: those of at most five pages with fewer than 16 letters and digits that the
reader is sure of (0.9 or more), and fewer than 100 in all. It gets the first three pages as the screens show them, reduced to at most 1,568 pixels on a side and 1.15
megapixels, and the few letters. The [prompt](crates/papers/src/tagger/haiku/photo.txt) asks for kind, title, summary and
search words only. A picture that is not a document gets the kind `Photo` and is not a question for Unsure. For a
document, such as a handwritten note or a faint receipt, title, kind and summary stay unsure. People are described in
general words and never named. The call has the same limits, budget and retries as the others.

**Reparse** in the menu of a paper or in Unsure sends Claude the first three pages at most, in their current order,
as JPEGs with numbered text. It uses the same pictures as the screen, reduced to at most 1,568 pixels on a side and
1.15 megapixels each. This covers the heading and usually the bill without paying for an entire book. Only a person
can start it. The assistant's `read_paper` shows the result and any extra text under `sonnet` beside the original OCR.

One answer per paper and model, including an incomplete answer or refusal. A busy service or an empty budget does not
use the try. After an interruption the same request ID protects against paying again if the tagger already sent it.
The charge counts against the same monthly limit as Haiku. A split or join makes new papers with new tries; undo
and restore bring the previous paper and its try back. Extra search text follows its page without replacing the OCR
or inventing highlight positions. The fields and bill use the same checks against the original reading and rules.
Corrections still win. A confirmed total keeps a breakdown that comes to it, and one that does not gives way to lines that
do. Lines without a row in the reading have the whole page as their place and are never marked sure. A later automatic tagging does not replace this reading.

**Independent reading** is off by default. Set `PAPERS_SECOND_READING=1` on records to queue it when Haiku first
tags a new filing, including a split or join. Retagging does not automatically buy another reading. A separate
worker yields to uploads and imports. It sends Sonnet only the home
currency and the complete text, never the guesses or questions. It skips papers over five pages or 6,000 characters
and those with missing or blank pages. A partial reading cannot confirm a total. This does not use the manual Reparse.

Agreement on a nonempty amount, date or uncertain sender settles that field. A different amount or date raises a
question even if the first guess was sure. A sure sender stays sure. The original value stays beside the alternative;
corrections always win and bill line checks still apply. A failed or unusable answer cannot confirm anything.
Both readers look for the charge before payments on a paid or partly paid invoice, the payment on a payment
statement, and the amount due on an unpaid bill. A zero closing balance need not mean a zero charge.
Purchases include tax, shipping, fees and tips after discounts and coupons. Paying with gift cards, points or
stored credit does not lower the price. Payments made are positive and refunds negative regardless of the
printed sign. On an exchange the difference is positive for extra paid and negative for money back.
Each request reserves $0.17792 against the same monthly limit, settling to actual usage. Like search, this optional
work pauses once the first half of the shared limit is used and resumes when there is room. A request that may have
been paid for is not sent twice.

For existing filings, run `papers again second` with the records settings to preview eligible papers and approximate
cost, or add `--unsure` for just those with unanswered amount, date or sender questions. The estimate uses typical
short texts, not a spending cap. Only repeating with `--apply` and the printed preview code queues the same list.
This is independent of the switch for new taggings. Turning that switch off stops new work, not an approved queue.

To import independent readings already made in Claude Code, run `papers again second import FILE` with the records
settings. Use `-` for standard input. Give one JSON object per line (UTF-8, up to 32 MiB per file), for example:

```json
{"id":123,"tagging":456,"revision":"b1ea112a-b393-4ab3-891e-dd52bd660e37","sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad","policy":"sonnet-text-v2","currency":"USD","answer":{"amount":null,"date":null,"sender":null}}
```

Use the filing ID, current tagging ID and filing revision. Hash the complete text used by the independent reading
(pages in order with a single newline between them, no trimming) as UTF-8 with SHA-256 in lowercase hex. `currency`
is the home currency. The same three facts are checked as for Sonnet. Use `null` for an absent fact.
Duplicate filings, invalid records or a different policy or currency reject the file before any write.

Preview lists IDs only. Repeat with **the identical input** and `--apply TOKEN` from the preview. Only filings eligible
both times can be imported. A correction already present at that revision still wins for its field. A later edit,
a completed manual reparse, a busy filing or an existing reading (even a pending request) skips that filing.
Batches of 100 commit separately; repeating after an interruption does not replace anything. The answer records
`source: claude-code` and the policy. Import does not queue work, send requests, spend any model budget or change
the switch for new taggings.

The [versioned prompt](crates/papers/src/tagger/haiku.txt) treats the paper as untrusted data. The model has no
tools. Its confidence is not requested or used. The tagger checks names, dates and amounts against the reading and the
words beside them (a due day is not the day of the letter, and the one it is sent to is not its sender), keeps locations
from that reading, and flags conflicts with reliable local senders, dates and totals. `ends` is the printed end or
expiry date. The summary and everyday search words are stored with the guesses. Haiku reads the lines of
every bill, receipt and non-payroll statement. They are marked sure when each name and amount stands in its line, how many and how
much each come to the amount, and the charges come to the printed total. A local breakdown that adds up must agree.

Paystubs are dated on pay day. `gross` is gross pay and `amount` is this period's net pay. ADP earnings
statements are read locally, including their titles. The parser checks rate times hours, earnings against gross,
gross less deductions against net, and deposits plus check against net. Benefits and year-to-date amounts do not
count toward current pay. A void copy need not prove payment when earnings and deductions reconcile. Other
paystubs can use Haiku. A model's amount alone stays a question. Sonnet is available by request.

Rate sheets, price lists, standards, public guides, blank forms and worked examples belong in Library as
`Reference`, even with an effective date. A worked total is not a purchase.

Manuals and datasheets also stay in Library when dated. A lone year on a pay slip or tax form is not its issue date.
Dates keep the printed day, month or year.

Splitting or joining queues each resulting paper for the same tagger, in the new page order. The rules give it
provisional values immediately. A late answer changes guesses only. It never refuses a correction or an undo that somebody
makes meanwhile. `papers again` includes active split and joined papers, and waits with them for the new text.

Each result has its own breakdown. A line is identified by its place on the original page, so a correction follows the
page even when a join puts it in a different position. A corrected line stays even when a later answer omits it.

The rules see the first five pages, and Claude as many of them as fit into 6,000 characters. Later pages show the lines of
their original file, unless the answer comes to its total without them. The lines of the file also stay while only the
rules have looked at a result and found no lines. When Claude finds none, it has none.

For papers arranged before migration 0009, records first runs the rules on the stored pages without replacing the
fields. Lines that Claude read in the original stay, unless only those of the rules come to a total. No new reading is
needed. Only a previously model-tagged bill, receipt or statement with neither stored lines nor a local breakdown needs a
new request: the earlier service kept the fields but discarded the rest of the reply. Deleted and superseded papers wait
until restored. With Claude configured, each such request reserves 1.2048 cents per send, at most 2.4096 cents including
a second attempt.

For these jobs the tagger reserves a random request ID with the budget. All retries use the same ID, and one that is known
to have cost nothing does not count. When a reply gets lost, or a paid answer is of no use, the same request is sent once
more an hour later, and never a third time. Then the values of the rules stay. `papers again` starts a new request. The
ledger keeps IDs, not documents.

On timeout, refusal, invalid output, rate limit or exhausted budget, the rules supply the values. `tagger.retry` in
the records response means the same job will try again after a minute, after an hour and then ever more seldom, at most a
day apart, without repeating OCR or overwriting corrections. An answer that was paid for and is of no use is asked for
once more and no further. While Claude gives no answer, the papers after the first one do not wait for it: the pause
grows from a minute to an hour. Earlier guesses of Claude stay until it gives new ones. The tagger's log says why an
answer is missing, without a word of the paper.

All tagger replicas use the same PostgreSQL database (`DATABASE_URL`) and `CLAUDE_MONTHLY_BUDGET_CENTS` (500 by
default, UTC calendar months, across all workers). Give them permission to create `claude_budget` and `claude_requests`. Each
call reserves its upper bound first. Reported usage replaces that reservation, even on refusal. When the charge
is unknown, the full reservation counts until next month. Set a limit in Claude Console as well.

### Workload identity on sea1

1. In Claude Console create a workspace for papers and a service account with access to Haiku and Sonnet in that workspace.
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

### Search

The last word can be the beginning of an indexed word. A whole match comes before a prefix.
For a single word of 6–20 English letters with no hits or near misses, the API also tries one
insertion, deletion, substitution or adjacent swap. It uses a correction only if it finds one
unambiguous spelling. A digital receipt's separate description is not searched while it is paired.

Set `TAGGER_URL` on the API to the internal tagger address (`http://tagger:8080` in Compose). Only the tagger needs Claude
credentials and internet access to Claude. For a question of several words the API searches the database as always and at
the same time asks the tagger for search terms and filters with `POST /search`. It does not ask when the question is a
title, stands in the name of a sender, maker or model, or has a word with five digits or more. Only the question, today's
date and the fixed list of kinds go to Claude, not papers, results or the name of the space. Neither service logs a
question, and it reaches the API in the body of a `POST`, never in an address.

The terms bring in and lift papers, and are only ever bound values in the SQL. They never remove a paper: the only one
with every word stays first, and the first three of the ordinary search stay among the first eight.

After one second the API returns the ordinary results even if the tagger is still working. The tagger finishes accounting
for the request and can use the answer next time. While Claude needs longer than a second for one question, it is asked no
other. An API that cannot reach the tagger leaves it alone for a minute. The tagger keeps up to 128 sets of terms in memory
for 15 minutes, also that there were none, under a hash of the space, the day and the question.

Searches may use the first half of the monthly limit, counting what tagging has used. The other half is only for papers.
Failed searches do not make tagging pause.

The tagger has no sign-in of its own: whoever reaches its port can spend the budget. Let only the API and the records
service reach it.

## Postcards and tracking slips

`Postcard` does not need a date, stamp, sender or recipient. On a handwritten or blank card with no readable clue,
set Kind to Postcard and fill in any missing sender, recipient and message by hand. The message is a transcription;
it keeps its line breaks. Search also finds the recipient, event and tracking number. They are returned with a paper
over MCP. The full message is in `read_paper`, not the list.

Chaos Post labels are handled locally, including when a model is configured. The reader looks for a Data Matrix
on a branded page and keeps the printed text too. It accepts an 18–24 character alphanumeric tracking number,
bare or in a tracking URL. It never follows the URL. If the print disagrees, the decoded number wins with a question
mark. Print alone is also for review. No delivery status or event is inferred from a number.

The tagger follows the direction of the text to separate TO and FROM columns, even on a sideways photo. It also
recognizes stacked labels, German An/Von, a ruled separator or a gap above the message, and explicitly named
receipts. Stamps, handwriting and unclear boundaries can still need correction. Try `papers read` on
`crates/page-reader/tests/chaos-post.pdf` or `web/dev/mock/chaos-post.png` with the settings under Test.

## The same name in several spellings

Senders, makers and models of a space's other papers go along to the tagger. Before Claude is asked, they are looked for in
the text it will see, also with letters that the reader mixes up, other punctuation or another legal ending. Claude gets
at most five for each field, with how many papers have the name, their kinds, whether a person wrote it, and the rows
where it stands. So these names of other papers go to Claude too. Nothing is sent when none is found.

[`names.rs`](crates/papers/src/tagger/names.rs) checks the answer. A name that differs only in case, punctuation or the
way to write LLC gets the spelling that is there already, without a model. A listed name that Claude chose takes the place
of the print only where that cannot be right, such as HARB0R BANK. Everything else becomes a question with both: letters
that only look alike (Clover and Dover), another word, a longer name (Harbor Bank Trust), and every model that is not
written the same. LLC and Inc., other numbers and other models are never joined. A paper whose file is in two spaces gets
no names. A name that goes on in the next row without a legal ending is not noticed.

```sh
docker compose exec records papers again names            # which existing spellings would be joined, and what only looks alike
docker compose exec records papers again names --apply
docker compose exec records papers again names join sender "FROM" "TO"    # one that only looks alike, with --apply to save
```

What a person wrote stays. `papers compare-names FILE` with the settings of the tagger asks Haiku twice about each of the 78 invented
papers in [`names.json`](crates/papers/tests/names.json), without and with the names, prints the answers and counts right,
wrongly joined and missed ones. It spends from the monthly limit, about 5 cents a run.

## After an improvement

Raise the changed version in `reader.rs`, `tagger/mod.rs` or `tagger/haiku.rs`, and then:

```sh
docker compose exec records papers again reading    # or: tagging
docker compose exec records papers again tagging 12 # only the paper with 12 in its address
docker compose exec records papers measure          # each version against what people corrected
```

Old readings and guesses stay. A correction wins over every guess, also over later ones.

## Test

From this folder, `python3 dev/pr_tests.py` prints the pull request's Cargo commands, the separate Compose
check when needed, and what is omitted. It compares your working tree (including new files) with the merge
base of `origin/master`; use `--base REF` for another branch. Add `--run` to run the selected Cargo tests
with `TEST_DATABASE_URL` set as below. CI also checks formatting, Clippy and the TypeScript answers.

Ordinary application changes test the `papers` binary, door and photo. A changed library gets its own tests
and doctests in the same set of packages, so Cargo can reuse the workspace's compiled dependencies.
Reader changes bring back the OCR suite. Packaging, service entry points and the parts test bring back
Compose. Shared fixtures, manifests, unknown inputs and changes to the selector run everything. On master
the full suite and Compose always run.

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
service down at a time. With `BUILT=1` it uses an existing image and runs
the crash test in a separate Compose project alongside the outages.
`sh dev/check-image.sh` starts that same image
on a fresh database and checks monitoring, that a stranger gets only the
sign-in page, and that a session gets the production client. The build context is `aislop/`
(`docker build -f papers/Dockerfile .` there). The frozen workspace build of `web/` and
its shared frontend goes into `/srv/papers`; only
`papers api` serves `PAPERS_WEB`, behind the sign-in. Only the Vite
output is served, never the development API.

After both jobs pass on a push to master, CI publishes that image as
`ghcr.io/nepeat/nepeat/papers:sha-<full commit>`. Pull requests and manual
runs cannot publish. There is no moving tag. Publishing is not a rollout.

## On an NVIDIA card

Build with `--build-arg FEATURES=cuda` and put the GPU build of ONNX Runtime in place of `libonnxruntime.so`. The reader
then uses the card when it finds one. Not tried yet.
