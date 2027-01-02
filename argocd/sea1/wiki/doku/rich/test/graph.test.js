import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { graphData, GraphError, LIMITS, validLink, group } from '../render/graph-data.js';
import { SETTLE_MS, HOLD, cooling, slowDownAt, startPositions, spread } from '../render/graph-layout.js';
import { drawLabels } from '../render/graph-labels.js';
import { paletteFor } from '../render/graph-style.js';
import { createModel, focusFor } from '../render/graph-model.js';

const node = id => ({ id });
const run = text => {
    try {
        return { ok: graphData(text) };
    } catch (error) {
        assert.ok(error instanceof GraphError, String(error));
        return { errors: error.errors };
    }
};

test('accepts a plain edge list and the full example', () => {
    const plain = graphData('[["a","b"],["b","c"],["c","a"]]');
    assert.deepEqual(plain.nodes.map(n => n.id), ['a', 'b', 'c']);
    assert.equal(plain.edges.length, 3);
    const full = graphData(JSON.stringify({
        nodes: [
            { id: 'tank', label: 'Tank', group: 'water', details: { Volume: '200 l' } },
            { id: 'valve', label: 'Valve', group: 'water', link: 'garden:valve', size: 6, color: '#123456' },
            { id: 7 }
        ],
        edges: [
            { source: 'tank', target: 'valve', directed: true, label: 'main', weight: 2 },
            ['valve', 7, 'small']
        ]
    }));
    assert.equal(full.nodes.length, 3);
    assert.equal(full.nodes[2].id, '7');
    assert.deepEqual(full.edges[0].directed, true);
    assert.equal(full.edges[0].weight, 2);
    assert.deepEqual(full.groups.map(g => g.name), ['water']);
});

test('rejects wrong input with the place', () => {
    const cases = [
        ['[]', 'no nodes'],
        ['{}', 'expected an object with "nodes" and "edges", or a list of edges'],
        ['{"nodes":[]}', 'no nodes'],
        ['', 'not valid JSON'],
        ['{"a":}', 'not valid JSON'],
        ['{"nodes":[{"id":"a"},{"id":"a"}]}', 'nodes[1] (id "a"): id "a" is already used by nodes[0]'],
        ['{"nodes":[{"id":1},{"id":"1"}]}', 'already used by nodes[0]'],
        ['{"nodes":[{"id":"a"}],"edges":[["a","b"]]}', 'edges[0]: target "b" is not in "nodes"'],
        ['{"nodes":[{"id":"a","shape":"x"}]}', 'nodes[0] (id "a"): unknown field "shape"'],
        ['{"links":[]}', 'unknown field "links"'],
        ['{"nodes":[{"id":"a","size":11}]}', '"size" must be a number from 1 to 10'],
        ['{"nodes":[{"id":"a","size":0}]}', '"size" must be a number from 1 to 10'],
        ['{"nodes":[{"id":"a","label":' + JSON.stringify('x'.repeat(121)) + '}]}', '"label" must be text of up to 120 characters'],
        ['{"nodes":[{"id":"a","group":""}]}', '"group" must be text of 1 to 40 characters'],
        ['{"nodes":[{"id":"a","color":"red"}]}', '"color" must be a colour like "#356396"'],
        ['{"nodes":[{"id":"a","link":"javascript:alert(1)"}]}', '"link" must be an http or https address or a wiki page'],
        ['{"nodes":[{"id":"a","link":"ns:Page"}]}', '"link" must be an http or https address or a wiki page'],
        ['{"nodes":[{"id":"a","link":"https://user:pw@host/"}]}', '"link" must be an http or https address or a wiki page'],
        ['{"nodes":[{"id":"a","details":{"A":1,"B":2,"C":3,"D":4,"E":5,"F":6,"G":7,"H":8,"I":9}}]}', '"details" must be an object of up to 8 names'],
        ['[["a","b",1,2]]', 'edges[0]: expected [source, target]'],
        ['[{"source":"a"}]', 'edges[0]: "target" must be a node id'],
        ['{"edges":[[1.5,"b"]]}', 'edges[0]: "source" must be a node id'],
        ['{"nodes":[{"id":"a","weight":1}]}', 'unknown field "weight"'],
        ['{"nodes":[{"id":"a"}],"edges":[{"source":"a","target":"a","weight":0}]}', '"weight" must be a number above 0 and at most 1000'],
        ['{"nodes":[{"id":"a"}],"edges":[{"source":"a","target":"a","directed":"yes"}]}', '"directed" must be true or false'],
        ['{"directed":1}', '"directed" must be true or false']
    ];
    for (const [text, expected] of cases) {
        const result = run(text);
        assert.ok(result.errors, `expected an error for ${text}`);
        assert.ok(result.errors.some(error => error.includes(expected)), `${text} -> ${result.errors.join(' | ')}`);
    }
});

test('rejects oversized blocks, node counts and edge counts', () => {
    const big = 'x'.repeat(LIMITS.bytes + 1);
    const result = run(big);
    assert.match(result.errors[0], /bytes; the limit for one block is 524,288 bytes/);
    const manyNodes = JSON.stringify({ nodes: Array.from({ length: LIMITS.nodes + 1 }, (_, i) => ({ id: 'n' + i })) });
    assert.match(run(manyNodes).errors.join(), /10,001 nodes; the limit is 10,000/);
    const manyEdges = JSON.stringify({ edges: Array.from({ length: LIMITS.edges + 1 }, () => ['a', 'b']) });
    assert.match(run(manyEdges).errors.join(), /50,001 edges; the limit is 50,000/);
});

test('accepts hostile text as plain data and rejects control characters', () => {
    const hostile = JSON.stringify({
        nodes: [
            { id: '<img src=x onerror=alert(1)>', label: '</pre><script>alert(1)</script>', group: '<b>g</b>' },
            { id: '__proto__', label: 'rtl \u202e' },
            { id: 'constructor' },
            { id: 'toString' }
        ],
        edges: [['__proto__', 'constructor'], ['constructor', 'toString']]
    });
    const graph = graphData(hostile);
    assert.equal(graph.nodes[0].label, '</pre><script>alert(1)</script>');
    assert.equal(graph.nodes[1].id, '__proto__');
    assert.match(run(JSON.stringify({ nodes: [{ id: 'a', label: 'bad\u0007' }] })).errors.join(), /"label" must be text/);
});

test('links are checked before they leave the frame', () => {
    for (const ok of ['http://example.org', 'https://example.org/a?b=1#c', 'ns:page', 'ns:page#section', 'garden:valve']) {
        assert.ok(validLink(ok), ok);
    }
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', '//evil.example',
        'https://user:pw@host/', ' https://example.org', 'https://example.org/a b', '\\\\host\\share', 'ns:Page', 'file:///etc/passwd', '']) {
        assert.equal(validLink(bad), false, bad);
    }
});

test('the cooling curve never increases and settles at the limit', () => {
    assert.ok(SETTLE_MS >= 3000 && SETTLE_MS <= 5000);
    assert.equal(cooling(0), 1);
    assert.equal(cooling(HOLD), 1);
    assert.equal(cooling(1), 0);
    let last = 1;
    for (let k = 0; k <= 1.0001; k += 0.01) {
        const value = cooling(k);
        assert.ok(value <= last + 1e-12, `cooling rose at ${k}`);
        last = value;
    }
    assert.ok(slowDownAt(0.5) > 1);
    assert.ok(slowDownAt(0.99) > slowDownAt(0.5));
});

test('start positions are repeatable, finite and spread groups apart', () => {
    const graph = graphData(JSON.stringify({
        nodes: Array.from({ length: 120 }, (_, i) => ({ id: 'n' + i, group: 'g' + (i % 12) })),
        edges: [['n0', 'n1'], ['n1', 'n2']]
    }));
    const first = startPositions(graph).map(n => [n.x, n.y]);
    const second = startPositions(graph).map(n => [n.x, n.y]);
    assert.deepEqual(first, second);
    assert.ok(first.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
    const centres = new Map();
    for (const node of graph.nodes) {
        const centre = centres.get(node.group) || { x: 0, y: 0, n: 0 };
        centre.x += node.x;
        centre.y += node.y;
        centre.n++;
        centres.set(node.group, centre);
    }
    const list = [...centres.values()].map(c => ({ x: c.x / c.n, y: c.y / c.n }));
    let min = Infinity;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        min = Math.min(min, Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y));
    }
    assert.ok(min > 5, `group centres ${min} apart`);
});

test('the frame and page limits match the PHP constants', async () => {
    const php = await readFile('dokuwiki/graph.php', 'utf8');
    const bytes = Number(php.match(/'bytes' => (\d+)/)[1]);
    const nodes = Number(php.match(/'nodes' => (\d+)/)[1]);
    const edges = Number(php.match(/'edges' => (\d+)/)[1]);
    const table = Number(php.match(/'tableRows' => (\d+)/)[1]);
    assert.equal(bytes, LIMITS.bytes);
    assert.equal(nodes, LIMITS.nodes);
    assert.equal(edges, LIMITS.edges);
    assert.equal(table, LIMITS.tableRows);
    const script = await readFile('dokuwiki/script.js', 'utf8');
    assert.match(script, new RegExp(`GRAPH_LIMIT = ${LIMITS.bytes};`));
    assert.match(script, /GRAPH_MAX = 8;/);
});

test('the frame sources never reach for markup, eval, workers or the network', async () => {
    for (const file of ['render/graph.js', 'render/graph-data.js', 'render/graph-layout.js', 'render/graph-labels.js', 'render/graph-model.js', 'render/graph-style.js', 'dokuwiki/script.js']) {
        const source = await readFile(file, 'utf8');
        for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'DOMParser', 'new Function', 'eval(', 'new Worker', 'createObjectURL', 'WebAssembly', 'fetch(', 'XMLHttpRequest', 'importScripts', 'labelAttachments', 'allow-same-origin', 'allow-top-navigation', 'allow-popups']) {
            assert.ok(!source.includes(banned), `${file} contains ${banned}`);
        }
    }
    const script = await readFile('dokuwiki/script.js', 'utf8');
    assert.match(script, /frame\.setAttribute\('sandbox', 'allow-scripts'\)/);
    assert.ok(!/frame\.allow\s*=|setAttribute\('allow'/.test(script));
});

test('the built renderer keeps the hash-pinned policy and the four others keep theirs', async () => {
    const graph = await readFile('plugin/graph.html', 'utf8');
    const match = graph.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
    assert.ok(match);
    const policy = match[1];
    assert.match(policy, /^default-src 'none'; script-src 'sha256-[A-Za-z0-9+/=]+'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'$/);
    const { createHash } = await import('node:crypto');
    const script = graph.match(/<script>([\s\S]*)<\/script>/)[1];
    const digest = createHash('sha256').update(script).digest('base64');
    assert.ok(policy.includes(`'sha256-${digest}'`));
    for (const name of ['mermaid', 'graphviz', 'latex', 'chart']) {
        const html = await readFile(`plugin/${name}.html`, 'utf8');
        const own = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1];
        const wasm = name === 'graphviz' ? " 'wasm-unsafe-eval'" : '';
        assert.match(own, new RegExp(`^default-src 'none'; script-src 'sha256-[A-Za-z0-9+/=]+'${wasm}; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'$`));
        assert.ok(!own.includes('allow-same-origin'));
    }
});

test('the demo page graph block parses', async () => {
    const demo = await readFile('demo.txt', 'utf8');
    const block = demo.match(/<graph>([\s\S]*?)<\/graph>/)[1].trim();
    const graph = graphData(block);
    assert.ok(graph.nodes.length >= 4);
    assert.ok(graph.edges.some(edge => edge.directed));
    assert.ok(graph.nodes.some(n => n.link === 'garden:valve'));
});

test('the railway fits wide and narrow frames with space for each circle and label', async () => {
    const page = await readFile('test/fixtures/network.txt', 'utf8');
    const data = graphData(page.split('<graph>')[1].split('</graph>')[0]);
    const model = createModel(data);
    assert.deepEqual([data.nodes.length, data.edges.length, data.groups.length], [48, 97, 9]);
    assert.ok(data.edges.every(e => e.label));
    const state = { model, palette: paletteFor(data, model, 'light', new Set()) };
    const source = startPositions(data).map(p => ({ ...p, size: p.sizePx }));
    for (const [width, height] of [[1560, 660], [330, 255]]) {
        const points = spread(source, width, height);
        const bounds = axis => {
            const values = points.map(p => p[axis]);
            return [Math.min(...values), Math.max(...values)];
        };
        const [left, right] = bounds('x'), [top, bottom] = bounds('y');
        const k = Math.min((width - 48) / (right - left), (height - 48) / (bottom - top)) / 1.06;
        assert.ok((right - left) * k > width * 0.68);
        assert.ok((bottom - top) * k > height * 0.68);
        const positions = new Map();
        points.forEach(({ x, y }, i) => {
            const radius = source[i].size * Math.min(0.76, Math.sqrt((width - 48) * (height - 48) / 48) / 48);
            const p = { x: width / 2 + k * (x - (left + right) / 2), y: height / 2 + k * (y - (top + bottom) / 2), radius };
            for (const other of positions.values()) {
                assert.ok(Math.hypot(other.x - p.x, other.y - p.y) > radius + other.radius);
            }
            positions.set(model.keyOf(source[i].id), p);
        });
        const boxes = [];
        const ctx = {
            measureText: text => ({ width: text.length * 7 }),
            fillText: text => assert.ok(!data.edges.some(e => e.label === text)),
            fillRect(x, y, w, h) {
                assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height);
                for (const b of boxes) assert.ok(x + w <= b.x || y + h <= b.y || x >= b.x + b.w || y >= b.y + b.h);
                boxes.push({ x, y, w, h });
            }
        };
        drawLabels(ctx, state, positions, width, height, 1);
        assert.ok(boxes.length >= (width > 1000 ? 30 : 4));
    }
});

test('a busy graph reveals edge names on focus and zoom without overprinting parallel edges', () => {
    const data = graphData(JSON.stringify(Array.from({ length: 21 }, (_, i) => ['A', 'B', 'Line ' + i])));
    const model = createModel(data);
    const state = { model, palette: paletteFor(data, model, 'dark', new Set()) };
    const positions = new Map([
        [model.keyOf('A'), { x: 40, y: 100, radius: 6 }],
        [model.keyOf('B'), { x: 560, y: 100, radius: 6 }]
    ]);
    const labels = [];
    const ctx = {
        measureText: text => ({ width: text.length * 7 }),
        fillRect() {},
        fillText(text) { if (text.startsWith('Line ')) labels.push(text); }
    };
    drawLabels(ctx, state, positions, 600, 200, 1);
    assert.equal(labels.length, 0);
    drawLabels(ctx, state, positions, 600, 200, 2);
    assert.ok(labels.length > 0 && labels.length <= 3);
    labels.length = 0;
    state.focus = focusFor(model, model.keyOf('A'));
    drawLabels(ctx, state, positions, 600, 200, 1);
    assert.ok(labels.length > 0 && labels.length <= 3);
});

test('a generated graph at the limit validates quickly and one more node fails', () => {
    const nodes = Array.from({ length: LIMITS.nodes }, (_, i) => ({ id: 'n' + i }));
    const edges = Array.from({ length: LIMITS.edges }, (_, i) => ['n' + (i % LIMITS.nodes), 'n' + ((i * 7 + 3) % LIMITS.nodes)]);
    const text = JSON.stringify({ nodes, edges });
    const started = performance.now();
    const wide = { ...LIMITS, bytes: 4 * 1024 * 1024 };
    const graph = graphData(text, wide);
    assert.equal(graph.nodes.length, LIMITS.nodes);
    assert.ok(performance.now() - started < 2000);
    const over = JSON.stringify({ nodes: [...nodes, { id: 'extra' }], edges });
    assert.throws(() => graphData(over, wide), /10,001 nodes; the limit is 10,000/);
});

test('the page script checks links before opening them', async () => {
    const script = await readFile('dokuwiki/script.js', 'utf8');
    const head = script.slice(script.indexOf('var WIKI_ID'), script.indexOf('var openTimes'));
    const context = vm.createContext({ URL, DOKU_BASE: '/' });
    const valid = vm.runInContext(head + '\n;validHref', context);
    assert.deepEqual({ ...valid('https://example.org/a') }, { kind: 'external', url: 'https://example.org/a' });
    assert.deepEqual({ ...valid('ns:page#sec') }, { kind: 'wiki', url: '/doku.php?id=ns%3Apage#sec' });
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', 'https://user:pw@host/', 'ns:Page', ' https://example.org', 'https://example.org/a b', '']) {
        assert.equal(valid(bad), null, bad);
    }
    assert.match(script, /window\.open\(target\.url, '_blank', 'noopener,noreferrer'\)/);
    assert.match(script, /location\.assign\(target\.url\)/);
});
