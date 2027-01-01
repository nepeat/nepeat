# Papers web

The household timeline and its Library. The search field on both opens the Library with what it finds. Add takes new papers: Scan with the camera of a phone, or Upload with files of any device. Unsure shows one decision at a time: accepting or correcting a value updates the paper, while skipping leaves its question visible without putting it back in the queue.

## Library

One page for everything: shelves or a list, narrowed down by the search and the filters. With nothing typed or set, both hold every paper. A shelf is for a thing, a sender with two papers or more, or a kind, and has its newest paper first. The view is remembered on the device.

View, words, filters and sorting stand in the address after `#`, which the browser never sends, because proxies write addresses into their logs. `?q=` works too when opening a link. With redaction on, a covered value stands there as a short code: a filter is found again from it on any device, a search only in the same tab's history. A link that is opened while signed out loses what is after the `#`.

Senders and kinds that differ only in case, punctuation and spaces are one filter under their most frequent spelling. The papers keep what they say. The field above the filters searches only what redaction leaves readable.

`src/client/asking.ts` has the rules, `library.tsx` the page. Choices, chips and the view switch are in `@aislop/frontend/filters`.

On a phone, **More** in the bar holds Settings, Connections, Admin and Sign out. On a desktop they are in the sidebar. The Redaction switch is at the top of Settings. The menu comes from `@aislop/frontend/more`.

## Descriptions

Open a paper and choose **+ Description**. Save with **Save** or Ctrl/⌘+Enter. An empty description removes it.
The editor highlights Markdown, wraps long lines and continues a list on Enter. Escape cancels.
Descriptions can be up to 20,000 characters.
The summary above it is still a guess or correction. Search includes both, and connected assistants can read both.

One newline makes a line break. Use Markdown for emphasis, lists, headings, quotes, code and web links.
HTML displays as text. Images show only their alternative text. Only HTTP and HTTPS links open, in a new tab.

## Reading

A page opens the viewer: all pages in one column, with a slider to jump. Text can be selected on PDFs and scans, not on the
original photo, whose lines are not kept. The magnifier or Ctrl/⌘+F searches the whole paper, also pages that are not loaded.
Enter goes to the next hit, Shift+Enter to the one before. With redaction on, covered text cannot be selected or found.

The page being read starts first. Other visible pages can load even if it is slow, and nearby pages wait while the column
rushes past. The small picture stands in until the large one is there. Text comes separately, without the picture, once
the column stands still. Lists and shelves only request thumbnails in view.

## Adding papers

On a phone **Add** offers Scan and Upload. On a computer it opens the file picker at once. A wide touch screen gets the choice only if it has a camera. Files can also be dropped anywhere or pasted.

- **Scan** opens the live camera. Pages collect in a strip. Tap one to retake, move or remove it. **New letter** splits the stack, **Long page** joins the photos of one letter and shows the previous photo as a guide. Without the live camera the shutter opens the phone's own, which is also under **Phone camera**.
- **Upload** takes PDF, JPEG, PNG and WebP, by content and not by name. Safari turns HEIC into JPEG. Other files are named and left out. Between photos the list offers the same split and join.

\`src/client/add.tsx\` runs both, and \`sheets.ts\` decides what goes in which upload. Files stay in IndexedDB until the server has them, so they come back after the app was closed. They return only to the same person. Sign out deletes them. The offline demo keeps nothing.

## Putting pages in order

Each PDF stands alone. On the resulting papers, switch between members of the batch or choose **Split** to mark another first page.

A paper's **…** menu also offers Split, Join and Delete. Join lets you put either paper first or move individual pages. Corrections follow their source pages. If you split a paper with corrections that have no location, choose which part keeps them. On a join, choose which paper wins conflicting corrections. Downloads under Original still point to the unchanged sources.

On a split, choose which part keeps the description. Joining combines both descriptions in paper order.
Delete moves the paper immediately to **Deleted** at the end of Library. Use Undo for the last change or restore a paper until it is permanently removed. Removal is due after 30 days. **Delete now** and **Delete all** request permanent removal sooner. Both are unavailable when removal is paused. Backup copies may remain for about 32 more days. Restarting the development server or reloading the offline demo resets everything, including Deleted.

## Run locally

Use Node 24 and the pnpm version in `../../package.json`. The workspace and lockfile in
`aislop/` cover this app, binventory and `@aislop/frontend`. Run these from this directory:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

A file named in `src/client/utilities.css` uses Tailwind's classes with the scale in
`../../frontend/src/theme.css` instead of CSS of its own.

Shared controls, CSS defaults, device measurements and the editor live in `../../frontend/src/`.
This app keeps its own typefaces, layouts, navigation, API and Markdown behavior.
Run `pnpm --filter @aislop/frontend run lint` to check the shared package itself.

Vite serves the screens and a local, unauthenticated, in-memory API. **Use invented files only.** Restart to reset it. Search for “the letter about the car from spring”, “washing machine filter”, “lemons” or “Hotel Lindenhof”. The manual opens at the matching page. Tap a bill line to check it against the original, or the estimate to see the exchange rate.

The development server keeps uploaded bytes, not just filenames. Uploading the same bytes again opens the existing paper. Consecutive photos form one paper (a stacked SVG for multiple photos); PDFs stay separate. It simulates reading, not OCR: `brio-2-manual.pdf` and `brightwater-nov.pdf` select invented readings, other PDFs get a placeholder preview. Sample documents have SVG artwork rather than original PDFs. Search uses a small vocabulary and the rates are illustrative.

## Data from the server

`src/client/server.ts` names every request that loads something, on top of TanStack Query. A screen calls `useServer(queries.paper(id))`. Call `refresh(true)` after a saved decision and `refresh()` after one that failed. Both drop what is not on the screen and load the rest again. Until that has arrived, `isCurrent` is false and nothing else can be saved. The cache is only in memory, and is emptied when another person has signed in.

## Build and check

```sh
pnpm run lint
pnpm run check          # lint, types, pure tests and the affected pages since origin/master
pnpm run check viewer   # choose pages explicitly for a shared change; changed test files still run
pnpm test
pnpm run build
pnpm run demo
CHROME=/path/to/chromium pnpm run shots --exercise
```

The `*-browser` tests need Chromium or Chrome (`pnpm exec playwright-core install chromium`); `BROWSER=webkit` runs them in WebKit.

`dist/` contains the production client. Serve it on the same origin as the Rust [screen API](../api/API.md). The request boundary is `src/client/api.ts`. The server has the sign-in page and refuses files and pictures too without a session. When a session has ended, or on Sign out, every tab goes to the server's `/auth/signed-out`, so nothing private stays on the screen or in memory. The development server has no sign-in. No service credentials belong in the browser.

`demo` bundles the same screens with the invented home and fonts into `.data/papers.html`. Open it locally; edits last until reload. In a sandbox that blocks downloads, open the HTML in a browser to download originals.

`shots --exercise` checks the demo in both themes at six viewport sizes, then runs against a fresh development server including upload and download. Pass the path to design D's HTML instead of `--exercise` for side-by-side phone and desktop comparisons.

## Pull request pictures

`pnpm run shots` (or `pnpm exec tsx dev/shots.ts`) compares the invented demo at the branch point with the working tree. It chooses areas from the diff. `.data/shots/` contains the overview, one full-resolution sheet per changed step and `unchanged.txt`. Both themes and ten devices run by default. The runner, devices and sheets live in `../../frontend/shots/`. A shared change selects both apps. `--webkit` uses installed WebKit or the matching Playwright image in Docker.

```sh
pnpm run shots browse receipt.hotel
pnpm run shots arrange.split --devices closed,desktop --crop 'dialog[open]'
pnpm run shots all --demo
pnpm run shots --help
```

On a pull request, GitHub updates one comment. Override the selection with a line such as `Tours: reader.page, receipt.hotel; devices: closed,desktop; crop: .paper`. The fields after semicolons are optional; `; demo` shows the current screens only. Forks get an artifact instead of a comment.

Add steps and file matches in `dev/tours.ts`. `dev/shots.ts` serves each page its own offline demo, never a real server. Include `aislop/frontend` and `aislop/papers/web` in a sparse checkout; the workspace files come with them. `dev/exercise.ts` holds the separate offline and HTTP smoke tests run by `pnpm run shots --exercise`.
