# Offline rich formatting

`rich` is a syntax plugin for DokuWiki `release-2026-07-14d` in the default `dw` syntax mode. It uses the stock editor and preview, tables and highlighted `<code python>…</code>` blocks. [demo.txt](demo.txt) is a complete sample page; its first-line tag belongs to the separate tag plugin.

## Build and install

From this directory with Node.js 24 and npm:

```sh
npm ci && npm run build
npm test
```

Copy the **contents** of the generated `plugin/` directory to `lib/plugins/rich/` in DokuWiki. Do not install `node_modules` or the build tree on the server. The build bundles Mermaid, Viz.js (Graphviz with embedded WebAssembly), KaTeX with WOFF2 fonts, and Chart.js. Only npm installation needs network access. `package.json` pins the direct versions; commit the updated lockfile when upgrading them. Rebuild the whole directory and purge DokuWiki's JS/CSS caches when upgrading.

## Writing pages

Use these as separate blocks, without indentation on the opening tag. The contents are literal text, not nested wiki markup.

```text
<note>Observation</note>
<tip>Suggestion</tip>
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
```

- Use plain labels in diagrams. Links, remote assets, HTML and Mermaid configuration directives are not supported. Graphviz uses the `dot` engine.
- Math is KaTeX display math, without dollar signs. Trusted commands are disabled.
- Charts accept `bar`, `line` or `pie`, a title (`label`), up to 100 string `labels` and one finite number per label in `values`. No Chart.js options or callbacks are passed through.
- Click the source disclosure beneath any rendering to inspect the original input. If JavaScript is unavailable, a block fails to render or the source exceeds 16,384 UTF-16 units, the escaped source remains visible.

## Browser and server requirements

Serve the plugin's HTML, JavaScript and CSS as static files with the corresponding MIME types. Use the local copy of jQuery included in DokuWiki (`jquerycdn` disabled). The main wiki page must allow same-origin scripts, styles and frames (`frame-src 'self'`). It does not need any WebAssembly or eval exception for this plugin.

Each renderer runs in a separate `sandbox="allow-scripts"` iframe without same-origin access. The wiki sends the source over `postMessage`, not in the URL. A private message port returns only the height or a failure indicator. Diagrams are displayed as inert SVG **images**, never inserted as markup. Callouts and source blocks are HTML-escaped by PHP. There is no server-side diagram execution.

Each generated HTML file embeds its script (pinned by a CSP hash) and styles because sandboxed frames cannot send the session's SameSite cookie on subresource requests. Use this additional policy **instead of** the wiki page policy on the four renderer HTML files (`/lib/plugins/rich/{mermaid,graphviz,latex,chart}.html`):

```text
default-src 'none'; frame-ancestors 'self'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'
```

Only `graphviz.html` needs `'wasm-unsafe-eval'`; the other three exclude it in their own CSP. Do not set `Cross-Origin-Resource-Policy: same-origin` on the renderer assets: the sandbox has an opaque origin. Do not add `allow-same-origin` to the sandbox.

For an integration check, preview `demo.txt` on the target release, scroll through all four blocks and expand their sources. Confirm the chart, formula and both diagrams appear with no requests to other origins. Check a narrow viewport, and confirm that disabling JavaScript leaves readable source.
