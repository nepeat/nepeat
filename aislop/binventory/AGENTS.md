# Working on binventory

A home inventory: Preact pages, a Hono server, SQL on PostgreSQL (live) and SQLite. The README is
long. Do not read it whole: `rg -n '^#' README.md`, then the one section that you change.

## Commands

Run `pnpm install --frozen-lockfile` here. The workspace, pnpm version and lockfile live in
`aislop/`, alongside `frontend/` (`@aislop/frontend`) and `papers/web/`. `bench/` is independent.
From `aislop/`, build this image with `docker build -f binventory/Dockerfile .`.

Each prints its help with `--help`, and little else than what went wrong.

| Command | What it does |
| --- | --- |
| `node dev/ship.ts status` | What is live, what waits on master, open pull requests with their files, cluster health |
| `pnpm exec tsx dev/check.ts [test names]` | Types, lint and the tests of what changed. Name the browser tests of the pages you touched |
| `pnpm exec tsx dev/shots.ts [bins,food orders.receipt]` | Before and after for the affected areas, named tours, steps or a local path. `--devices closed,desktop` and `--crop 'dialog[open]'` narrow the pictures |
| `pnpm exec tsx dev/local.ts up`, `down` | A signed-in local copy to click through or script against |
| `node dev/ship.ts <pull request>` | Waits for the checks, merges, rolls out on sea1 and checks it |

Do not run the whole test suite here. The workflow does it in a minute, on both databases. Push
as soon as `check` is good. The pictures workflow posts a single comment on same-repository pull
requests. Add `Tours: toolbox, search; devices: closed,open` to override it. `--help` lists the steps.
Add a step with a visible ready condition in `dev/tours.ts`, and map a new tour to an area in
`dev/selection.ts`. `dev/shots.ts` starts this app. `../frontend/shots/` holds the runner,
contact sheet and publisher shared with papers. The picture jobs are advisory; `ship` does not wait for them.

## Where things are

A page is `src/client/pages/<name>.tsx`, chosen by the first part of the address in
`src/client/main.tsx`. A route is in `src/server/app.ts` or in a `*-routes.ts`, and calls a
function in the module of its subject. What a request may contain is a zod schema in
`src/shared/inputs.ts` or in the subject's own file in `src/shared`, and the answers are in
`src/shared/types.ts`. The pages call the server only through `src/client/api.ts`.

| Subject | Pages | Server | Shared | Tests (add `-browser` for pages) |
| --- | --- | --- | --- | --- |
| Search and Home | `pages/home`, `finder` | `search`, `assets` | `match` | `matching`, `search-results-browser` |
| A thing: view, actions, history | `pages/thing`, `item-actions`, `ui` | `things`, `history` | `types`, `names` | `things`, `item-actions-browser` |
| Add and edit | `pages/edit`, `product-fields`, `name-field`, `attributes`, `lot-fields` | `things`, `products`, `attributes` | `inputs`, `products` | `add-draft-browser`, `attributes`, `names` |
| Move, stow, take | `pages/move`, `pages/stow`, `take-or-stow`, `move-question`, `drag` | `things` | `move` | `moves`, `take-or-stow-browser`, `drag-*-browser` |
| Places, shelves, slots | `pages/places`, `place-tree`, `rack`, `slots`, `split-dialog` | `things` | `tree`, `slots`, `units` | `shelves`, `slots`, `nested-shelves` |
| Types and vendors | `pages/types`, `type-list`, `type-form`, `wide/type-panes` | `products` | `products` | `products`, `types-browser` |
| 3D scans of types | `scan3d/*` | `scans3d`, `scan3d-uploads`, `glb` | `scan3d` | `scans3d`, `scans3d-browser` |
| Count | `pages/count`, `tally` | `counts` | `count` | `counts`, `count-camera-browser` |
| Food, lots and dates | `pages/dates`, `lot-stock`, `lot-fields` | `lots` | `lots` | `lots`, `dates-browser`, `lot-forms-browser` |
| Orders and receiving | `pages/orders`, `order`, `order-form`, `flow`, `receive`, `receipt-reader` | `orders`, `flow`, `receipt-*`, `return-*` | `orders`, `flow` | `orders`, `flow`, `receipts`, `return-checks` |
| Invoices from papers | `pages/invoice` | `papers` (what papers reaches), `invoices` | `invoices` | `papers`, `invoices-browser` |
| Pick lists, lending, manuals, hints | `pick-*`, `loans`, `manuals`, `hint*` | `picks`, `gather`, `loans`, `manuals`, `hints` | same names | same names |
| Scanning and photos of labels | `pages/scan`, `scanner`, `decoder`, `label-photos` | `label-*`, `claude`, `scripts` | `label-rules`, `label-values` | `scan-browser`, `label-photos`, `scripts` |
| Product lookup | `lookup`, `lookup-values` | `lookup-*` | `lookup` | `lookup`, `lookup-browser` |
| Labels and printers | `pages/labels`, `pages/printer`, `printing/*` | `printing`, `printers`, `print-routes`, `zebra-routes` | `label`, `picture`, `letters`, `tspl`, `zpl`, `zebra` | `labels`, `label-letters`, `printing`, `print-browser`, `zebra-*` |
| Desktop from 1104 wide | `wide/*` | | `addresses` | `wide-browser`, `controls-browser` |
| Folding phone, tabs, dialogs | `wide/panes`, `wide/inset-tabs`, `safe-area`, `tabs`, `dialog` | | | `installed-browser`, `fold-browser`, `dialogs-browser` |
| Sign-in and users | `pages/account`, `pages/household` | `sign-in`, `users`, `invites`, `sessions` | `invite-code` | `sign-in`, `users`, `invites` |
| Live updates | `returns`, `server` | `change-routes`, `postgres` | `changes` | `changes`, `live-browser` |
| The page before signing in | `src/splash` | `splash` | | `splash`, `daydream` |
| The print station | `src/daemon` | `daemon`, `daemon-auth` | `zebra` | `daemon-*`, `zebra-*` |

Read before you write something new: `ui.tsx` (rows, fields, notices, sections), `dialog.tsx`
(`Dialog`, `Question`, `ask`), `server.ts` (`queries`, `useServer`, `useOnce`, `useOwn`), `hooks.ts` (`useAction`, `useDraft`), `icons.tsx`,
`format.ts`, and on the server `context.ts` (`changeOnce`, `readBody`, `fail`). Colors, spacing
and buttons start in `../frontend/src/base.css`, with app rules in `src/client/styles.css`.
A file named in `src/client/utilities.css` uses Tailwind's classes with the scale in `../frontend/src/theme.css`
instead of CSS of its own; so far that is `pages/household.tsx`.
The shared dialog events, icons, editor and folding-phone measurements live in `../frontend/src/`.
All of it can be seen at
`/admin/ux-preview`. A component that others can use gets a block there, in `src/client/ux-preview`,
or `test/client/ux-preview.test.tsx` fails.

## Rules

- A migration needs the same file name in `migrations/sqlite` and `migrations/postgres`, alone in
  its pull request. It goes live before the code that uses it, and is never changed afterwards.
- SQL is written for PostgreSQL and runs on both. Parameters are `?`. A list of rows gets an order.
- PostgreSQL keeps a plan for each different text of a query. A value goes into a parameter, never into
  the text, and a list is `IN (?, ?)` without numbers, which becomes one parameter there.
- Every request that changes something is safe to repeat (`changeOnce`), and what other devices
  see is announced by itself.
- Codes and addresses that were printed keep working. Say "level", never "tier".
- What the code calls a household is a "space" wherever people or assistants read it. Lint checks the texts in `src`.
- Widths decide, not devices: closed phone 382 x 580, open 669 x 867, on its side 951 x 585,
  desktop from 1104. Both themes. Nothing sits flush on the edge of a dialog, panel or button row.
- Everything here is public: tests, pictures and pull requests show invented data only.
- A setting, a rule or a page that people have to know about gets a line in the README.

## Tests

`startApp()` in `test/helpers.ts` gives a server with an empty database and `add`, `send`, `get`,
`move`, `act`, `detail`. `serveBrowserApp(inject('site'))` in `test/browser-app.ts` puts it
behind an address, with `openChromium()` for the browser. Copy the start of a test of the same
subject. Wait for what should appear, never for a time. A long browser test runs in slices, so no
test may build on the one before it.
