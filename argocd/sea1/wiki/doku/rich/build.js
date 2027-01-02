import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';

await rm('plugin', { recursive: true, force: true });
await cp('dokuwiki', 'plugin', { recursive: true });

const engines = ['mermaid', 'graphviz', 'latex', 'chart'];
const all = [...engines, 'graph'];
// GLSL ES samplers default to lowp. NVIDIA and mobile GPUs then read float textures
// at 16 bits, which turns the layout's sums into infinities, so ask for highp.
const samplersPatched = new Set();
const samplers = {
    name: 'highp-samplers',
    setup(builder) {
        builder.onLoad({ filter: /node_modules[\\/](@sigma[\\/]layout-fa2-gpu|sigma)[\\/]dist[\\/].*\.js$/ }, async ({ path }) => {
            const source = await readFile(path, 'utf8');
            const contents = source.replaceAll('#version 300 es', '#version 300 es\\nprecision highp sampler2D;');
            if (contents !== source) samplersPatched.add(path.includes('layout-fa2-gpu') ? 'layout' : 'sigma');
            return { contents, loader: 'js' };
        });
    }
};
await build({
    entryPoints: all.map(name => `render/${name}.js`),
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    legalComments: 'inline',
    outdir: 'plugin',
    loader: { '.woff2': 'dataurl' },
    plugins: [samplers, {
        name: 'woff2-only',
        setup(builder) {
            builder.onLoad({ filter: /katex\.css$/ }, async ({ path }) => ({
                contents: (await readFile(path, 'utf8')).replace(/, url\([^)]+\.(woff|ttf)\) format\("[^"]+"\)/g, ''),
                loader: 'css'
            }));
        }
    }],
    define: { 'import.meta.url': 'location.href' }
});

if (samplersPatched.size !== 2) throw new Error('The sigma shaders were not patched');
for (const name of all) {
    const wasm = name === 'graphviz' ? " 'wasm-unsafe-eval'" : '';
    const css = name === 'latex' ? `<style>${await readFile('plugin/latex.css', 'utf8')}</style>` : '';
    const script = await readFile(`plugin/${name}.js`, 'utf8');
    const digest = createHash('sha256').update(script).digest('base64');
    if (name === 'graph') {
        await writeFile('plugin/graph.html', `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<title>Graph</title>
<style>
html, body { margin: 0; height: 100%; overflow: hidden; }
</style>
<main id="app"></main>
<script>${script}</script>
`);
        await rm(`plugin/${name}.js`);
        continue;
    }
    await writeFile(`plugin/${name}.html`, `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'${wasm}; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<title>${name}</title>
${css}
<style>
body { margin: 0; background: white; color: #17253a; }
@media (prefers-color-scheme: dark) {
    body { background: #1b2123; color: #edf1f1; }
    img, canvas { filter: invert(1) hue-rotate(180deg); }
}
main { padding: 12px; overflow: auto; }
img { display: block; margin: auto; max-width: 100%; max-height: 600px; }
canvas { max-height: 340px; }
</style>
<main></main>
<script>${script}</script>
`);
    await rm(`plugin/${name}.js`);
}
await rm('plugin/latex.css');

const notices = [
    'mermaid/LICENSE', 'mermaid/THIRD_PARTY_NOTICES',
    '@mermaid-js/diagram-zenuml/THIRD_PARTY_NOTICES',
    'katex/LICENSE', 'chart.js/LICENSE.md', '@kurkle/color/LICENSE',
    'sigma/LICENSE.txt', 'graphology/LICENSE.txt', '@sigma/layout-fa2-gpu/LICENSE.txt',
    'graphology-layout-forceatlas2/LICENSE.txt', 'events/LICENSE', 'graphology-utils/LICENSE.txt'
];
const viz = `Viz.js 3.32.0 (MIT, Copyright (c) Michael Daines)
https://github.com/mdaines/viz-js
Includes Graphviz 16.1.3 (EPL-1.0) and Expat 2.11.0 (MIT).
Sources: https://gitlab.com/graphviz/graphviz/-/tree/16.1.3
https://github.com/libexpat/libexpat/tree/R_2_11_0

`;
await writeFile('plugin/third-party.txt', viz + (await Promise.all(notices.map(async path =>
    `${path}\n${await readFile(`node_modules/${path}`, 'utf8')}`
))).join('\n'));
