# Papers web

The household timeline and its Library. Search covers both. Scan on a phone or Add on a desktop collects photos and PDFs in order. Unsure shows one decision at a time: accepting or correcting a value updates the paper, while skipping leaves its question visible without putting it back in the queue.

## Putting pages in order

Choose **Next letter** between photos or mark a break in the stack before adding it. Each PDF stands alone. On the resulting papers, switch between members of the batch or choose **Split** to mark another first page.

A paper's **…** menu also offers Split, Join and Delete. Join lets you put either paper first or move individual pages. Corrections follow their source pages. If you split a paper with corrections that have no location, choose which part keeps them. On a join, choose which paper wins conflicting corrections. Downloads under Original still point to the unchanged sources.

Delete moves the paper immediately to **Deleted** at the end of Library. Use Undo for the last change or restore a deleted paper within 30 days. Restarting the development server or reloading the offline demo resets everything, including Deleted.

## Run locally

Use Node 24 and the pnpm version in `package.json`, from this directory:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Vite serves the screens and a local, unauthenticated, in-memory API. **Use invented files only.** Restart to reset it. Search for “the letter about the car from spring”, “washing machine filter”, “lemons” or “Hotel Lindenhof”. The manual opens at the matching page. Tap a bill line to check it against the original, or the estimate to see the exchange rate.

The development server keeps uploaded bytes, not just filenames. Consecutive photos form one paper (a stacked SVG for multiple photos); PDFs stay separate. It simulates reading, not OCR: `brio-2-manual.pdf` and `brightwater-nov.pdf` select invented readings, other PDFs get a placeholder preview. Sample documents have SVG artwork rather than original PDFs. Search uses a small vocabulary and the rates are illustrative. The development API does not deduplicate files.

## Build and check

```sh
pnpm run lint
pnpm test
pnpm run build
pnpm run demo
CHROME=/path/to/chromium pnpm run shots
```

The `*-browser` tests need Chromium or Chrome (`pnpm exec playwright-core install chromium`); `BROWSER=webkit` runs them in WebKit.

`dist/` contains the production client. Serve it on the same origin as the Rust [screen API](API.md). The request boundary is `src/client/api.ts`; sign-in belongs around `mount()` in `src/client/main.tsx` and the server must authorize file and image requests too. No service credentials belong in the browser.

`demo` bundles the same screens with the invented home and fonts into `.data/papers.html`. Open it locally; edits last until reload. In a sandbox that blocks downloads, open the HTML in a browser to download originals.

`shots` checks the demo in both themes at six viewport sizes, then runs against a fresh development server including upload and download. It writes `.data/shots/`. Pass the path to design D's HTML as a positional argument for side-by-side phone and desktop comparisons.
