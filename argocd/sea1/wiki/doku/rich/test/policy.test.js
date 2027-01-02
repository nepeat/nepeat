import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { instance } from '@viz-js/viz';
import katex from 'katex';
import mermaid from 'mermaid';
import { chartData, checkDiagram, checkSvg } from '../render/policy.js';

test('demo blocks render with the pinned libraries', async () => {
    const demo = await readFile('demo.txt', 'utf8');
    const block = name => demo.match(new RegExp(`<${name}>(.*?)</${name}>`, 's'))[1].trim();
    checkDiagram(block('mermaid'));
    checkDiagram(block('graphviz'));
    checkSvg((await mermaid.render('sample', block('mermaid'))).svg);
    checkSvg((await instance()).renderString(block('graphviz'), { format: 'svg' }));
    assert.match(katex.renderToString(block('latex'), { strict: 'error' }), /<math/);
    assert.deepEqual(chartData(block('chart')).values, [8, 15, 12]);
});

test('rejects diagram directives, links, HTML and external assets', () => {
    for (const input of [
        '---\nconfig:\n---\nflowchart TD', '%%{init: {}}%%', 'click A show',
        'A[<b>text</b>]', 'https://example.invalid', 'digraph { A [image="sample.png"] }',
        'digraph { A -> B [headURL="local"] }'
    ]) assert.throws(() => checkDiagram(input));
    for (const tag of ['a', 'script', 'foreignObject', 'image']) {
        assert.throws(() => checkSvg(`<svg><${tag} /></svg>`));
    }
    assert.throws(() => checkSvg('<svg><use xlink:href="other.svg"/></svg>'));
    checkSvg('<svg><use href="#local"/></svg>');
});

test('charts only receive the selected data fields and finite numbers', () => {
    const chart = { type: 'pie', label: 'Bed', labels: ['Mint'], values: [4] };
    const parse = additions => chartData(JSON.stringify({ ...chart, ...additions }));
    assert.deepEqual(parse({ options: { animation: true } }), chart);
    for (const invalid of [
        { type: 'unknown' }, { values: [] }, { labels: [42] }, { values: [{}] }, { values: ['4'] }
    ]) assert.throws(() => parse(invalid));
});
