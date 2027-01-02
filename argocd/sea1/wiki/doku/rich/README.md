# Offline rich formatting

`rich` is a syntax plugin for DokuWiki `release-2026-07-14d` in the default `dw` syntax mode. It uses the stock editor and preview, tables and highlighted `<code python>…</code>` blocks. [demo.txt](demo.txt) is a complete sample page; its first-line tag belongs to the separate tag plugin.

## Build and install

From this directory with Node.js 24 and npm:

```sh
npm ci && npm run build
npm test
```

Copy the **contents** of the generated `plugin/` directory to `lib/plugins/rich/` in DokuWiki. Do not install `node_modules` or the build tree on the server. The build bundles Mermaid, Viz.js (Graphviz with embedded WebAssembly), KaTeX with WOFF2 fonts, Chart.js, sigma.js with graphology, the GPU ForceAtlas2 layout and the CPU ForceAtlas2 layout. The build also adds `precision highp sampler2D` to the sigma shaders; without it NVIDIA and mobile GPUs read node positions at 16 bits and the GPU layout fails. Only npm installation needs network access. `package.json` pins the direct versions; commit the updated lockfile when upgrading them. Rebuild the whole directory and purge DokuWiki's JS/CSS caches when upgrading.

## Writing pages

Use these as separate blocks, without indentation on the opening tag. Diagram, formula, chart and graph sources are literal. Notes, tips and warnings use DokuWiki paragraphs, formatting, links, lists and code. They cannot contain another callout, renderer, page tag, feed, media, table or heading.

The wiki image also installs `php/lib/plugins/inlinecode`. A pair of single backticks on the same line marks literal inline code in prose, lists, tables and callouts. This does not enable Markdown. DokuWiki's `''monospace''`, code, file, indented and nowiki blocks are unchanged. Use `%%` around text to display the markup literally.

Existing source and revisions are not rewritten. On the next parse, paired backticks and markup inside callouts are interpreted instead of displayed, including the usual folding of single line breaks. The image refreshes the main configuration timestamp to invalidate cached parser instructions. The theme also formats backticks in headings and contents links with JavaScript, leaving the original section IDs intact.

```text
<note>**Status:** The `R8` stops at [[railway:orchard|Orchard]].</note>
<tip>
  * First option
  * Second option
</tip>
<warning>Important constraint</warning>

<mermaid>
flowchart LR
    A[Sample] --> B[Review]
</mermaid>

<graphviz>
digraph example { Sample -> Review }
</graphviz>

<latex>
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
</latex>

<chart>
{"type":"line","label":"Samples","labels":["Mon","Tue","Wed"],"values":[3,7,6]}
</chart>

<graph>
{"nodes":[
 {"id":"tank","label":"Water tank","group":"water","details":{"Volume":"200 l"}},
 {"id":"valve","label":"Valve","group":"water","link":"garden:valve"},
 {"id":"fern","label":"Fern","group":"bed"}],
 "edges":[
 {"source":"tank","target":"valve","directed":true,"label":"main line"},
 ["valve","fern"]]}
</graph>
```

### Graphs

`<graph>` takes one JSON object with `nodes` and `edges`, or a bare list of edges. Nodes are created from the edges when `nodes` is absent.

- Node fields: `id` (string of 1 to 64 characters, or an integer), and optional `label` (120 characters), `group` (40), `size` (1 to 10; default from the number of links), `color` (`#rgb` or `#rrggbb`; `colour` also works), `link` (`http://`, `https://` or a wiki page such as `ns:page#section`), `details` (an object of up to 8 names, each up to 40 characters, with text, number or true/false values up to 300 characters).
- Edge fields: `source` and `target` (a listed node id), and optional `label` (80 characters), `directed` (true or false), `weight` (above 0, at most 1000), `color`. An edge may be written `["a","b"]` or `["a","b","label"]`.
- Top-level `directed` sets the default for edges. Unknown fields are errors. A graph with no nodes is an error. Self loops and repeated edges are allowed.
- Limits: one block up to 524,288 bytes, 10,000 nodes and 50,000 edges. Over a limit the block shows an error instead of a drawing.
- Write one node or edge per line: wiki diffs work by line, and a large graph on a single line makes the revision diff slow. A label cannot contain `</graph>`.
- Errors read `Graph: <place>: <problem>`, for example `Graph: edges[7]: target "vlave" is not in "nodes"` or `Graph: nodes[3] (id "valve"): "size" must be a number from 1 to 10`. The first five are shown with a count of the rest.

The drawing uses WebGL 2 and the GPU layout when the browser has them. Without WebGL 2 (or `EXT_color_buffer_float`) a graph of up to 1,500 nodes and 4,000 edges is drawn on a plain canvas; a larger one shows the sentence saying what is missing and the data table. Without `EXT_float_blend` the layout runs on the CPU. The data table (up to 200 nodes by number of links and the first 200 edges) is always in the page, open without JavaScript and for screen readers, and folded away once the drawing is ready. A page shows at most 8 live drawings; later blocks offer a Draw graph button.

In the drawing: drag to pan, Ctrl/⌘ + scroll or two fingers to zoom, the Move graph button (and full screen) for one-finger pan and node dragging. Hover or tap a node to light up its neighbours and show its details. Search jumps to a node; Groups hides and shows groups; Fit, Play and Stop control the view and the layout. The layout settles in about 4 seconds under gravity, then stops and draws nothing. With reduced motion it shows the settled picture directly. Links are checked by the page script before opening: http, https or a wiki page id only.

Up to 500 nodes, the settled positions are spaced to fit the frame and adjusted again on resize. Larger graphs keep the native renderer. Names that cannot fit beside a node are shortened or omitted; select the node or use the data table for the full name. In crowded diagrams, zoom in or point at a node to see edge labels where space permits.

- Use plain labels in diagrams. Links, remote assets, HTML and Mermaid configuration directives are not supported. Graphviz uses the `dot` engine.
- Math is KaTeX display math, without dollar signs. Trusted commands are disabled.
- Charts accept `bar`, `line` or `pie`, a title (`label`), up to 100 string `labels` and one finite number per label in `values`. No Chart.js options or callbacks are passed through.
- Click the source disclosure beneath any rendering to inspect the original input. If JavaScript is unavailable, a block fails to render or the source exceeds 16,384 UTF-16 units, the escaped source remains visible. A graph block is validated and tabulated by PHP, so without JavaScript its data table and its errors are still shown.

## Browser and server requirements

Serve the plugin's HTML, JavaScript and CSS as static files with the corresponding MIME types. Use the local copy of jQuery included in DokuWiki (`jquerycdn` disabled). The main wiki page must allow same-origin scripts, styles and frames (`frame-src 'self'`). It does not need any WebAssembly or eval exception for this plugin.

Each renderer runs in a separate `sandbox="allow-scripts"` iframe without same-origin access. The wiki sends the source over `postMessage`, not in the URL. A private message port returns only the height or a failure indicator (for graphs: ready, settled, fail, a link request the page validates, and full-screen requests the page carries out on its wrapper). Diagrams are displayed as inert SVG **images**, never inserted as markup. Source blocks are HTML-escaped by PHP; callouts use DokuWiki's restricted sub-parser and its normal renderer. There is no server-side diagram execution.

Each generated HTML file embeds its script (pinned by a CSP hash) and styles because sandboxed frames cannot send the session's SameSite cookie on subresource requests. Use this additional policy **instead of** the wiki page policy on the five renderer HTML files (`/lib/plugins/rich/{mermaid,graphviz,latex,chart,graph}.html`):

```text
default-src 'none'; frame-ancestors 'self'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'
```

Only `graphviz.html` needs `'wasm-unsafe-eval'`; the others exclude it in their own CSP. `graph.html` has its own policy with a hash and needs no worker, blob address, WebAssembly or eval. Do not set `Cross-Origin-Resource-Policy: same-origin` on the renderer assets: the sandbox has an opaque origin. Do not add `allow-same-origin` to the sandbox.

For an integration check, preview `demo.txt` on the target release, scroll through all the blocks and expand their sources. Confirm the chart, formula and both diagrams appear with no requests to other origins. Check a narrow viewport, and confirm that disabling JavaScript leaves readable source.
