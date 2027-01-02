import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.WIKI_URL;
const cert = process.env.WIKI_CERT;
const key = process.env.WIKI_KEY;
const skip = base ? false : 'WIKI_URL is not set; start the preview and run with test.py';

const PAGES = {
    formatting: '/doku.php?id=layout:sample',
    straddle: '/doku.php?id=layout:straddle',
    start: '/',
    recent: '/doku.php?id=start&do=recent',
    search: '/doku.php?do=search&q=sample',
    revisions: '/doku.php?id=layout:sample&do=revisions',
    index: '/doku.php?id=start&do=index',
    media: '/doku.php?id=layout:sample&do=media&ns=',
    edit: '/doku.php?id=layout:sample&do=edit',
};

let browser;
before(async () => {
    if (skip) return;
    browser = await chromium.launch();
});
after(async () => {
    await browser?.close();
});

async function open(width, height, javaScriptEnabled = true) {
    const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: 'dark',
        javaScriptEnabled,
        ignoreHTTPSErrors: true,
        extraHTTPHeaders: { 'X-Wiki-User': 'erin' },
        clientCertificates: [{ origin: new URL(base).origin, certPath: cert, keyPath: key }],
    });
    const page = await context.newPage();
    return { page, close: () => context.close() };
}

async function load(page, path) {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
}

/* Text boxes of an element's own text, as the eye sees the letters. */
const measure = page => page.evaluate(() => {
    const round = value => Math.round(value * 10) / 10;
    const textBoxes = node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].filter(box => box.width > 1 && box.height > 1);
    };
    const text = node => {
        const boxes = textBoxes(node);
        return { top: boxes[0].top, bottom: boxes.at(-1).bottom, left: Math.min(...boxes.map(b => b.left)) };
    };
    const left = node => Math.min(...textBoxes(node).map(box => box.left));
    const right = node => Math.max(...textBoxes(node).map(box => box.right));
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const px = name => { const value = getComputedStyle(document.querySelector('.page')).getPropertyValue(name).trim(); return parseFloat(value) * (value.endsWith('rem') ? rem : 1); };
    const flow = px('--flow');
    const flowHead = px('--flow-head');
    const sidePad = px('--side-pad');
    const sideLabel = sidePad + px('--side-icon') + px('--side-gap');
    const headings = [];
    for (const heading of document.querySelectorAll('.page h1, .page h2, .page h3, .page h4')) {
        if (!heading.checkVisibility() || heading.closest('#dw__toc')) continue;
        const row = heading.closest('.section-title');
        const level = row ? row.parentElement.querySelector('[class^=level]') : heading.nextElementSibling;
        const block = level?.firstElementChild ?? level;
        if (!block) continue;
        headings.push({ title: heading.textContent.trim(), gap: round(block.getBoundingClientRect().top - heading.getBoundingClientRect().bottom) });
    }
    const edits = [];
    for (const row of document.querySelectorAll('.section-title')) {
        const heading = row.querySelector('h1, h2, h3, h4');
        const button = row.querySelector('.secedit button');
        const level = row.parentElement.querySelector('[class^=level]');
        const block = level?.firstElementChild ?? level;
        const blockRight = block ? round(block.getBoundingClientRect().right) : null;
        const line = textBoxes(heading)[0];
        edits.push({
            title: heading.textContent.trim(),
            textRight: round(right(button)),
            rowRight: round(row.getBoundingClientRect().right),
            blockRight,
            textTop: round(text(button).top),
            lineTop: round(line.top),
            lineBottom: round(line.bottom),
        });
    }
    const toc = document.querySelector('#dw__toc');
    const tocGaps = [];
    if (toc && toc.checkVisibility()) {
        const heading = toc.querySelector('h3');
        const links = [...toc.querySelectorAll('.toc a')].map(a => textBoxes(a)).filter(boxes => boxes.length);
        if (links.length > 1) {
            tocGaps.push(round(links[0][0].top - textBoxes(heading).at(-1).bottom));
            for (let i = 1; i < links.length; i++) tocGaps.push(round(links[i][0].top - links[i - 1].at(-1).bottom));
        }
    }
    const introGaps = [];
    for (const intro of document.querySelectorAll('.page > div[class^=level]')) {
        const next = intro.nextElementSibling;
        if (!next || !next.checkVisibility() || next.matches('.secedit')) continue;
        introGaps.push({ next: next.tagName + '.' + next.className, gap: round(next.getBoundingClientRect().top - intro.getBoundingClientRect().bottom) });
    }
    const toolbarGap = (() => {
        const bar = document.querySelector('#tool__bar');
        const text = document.querySelector('#wiki__text');
        return bar && text ? round(text.getBoundingClientRect().top - bar.getBoundingClientRect().bottom) : null;
    })();
    const resultsGap = (() => {
        const results = [...document.querySelectorAll('.search_fullpage_result')];
        if (results.length < 2) return null;
        return round(results[1].getBoundingClientRect().top - results[0].getBoundingClientRect().bottom);
    })();
    const quickResult = (() => {
        const list = document.querySelector('.search_quickresult ul li');
        const heading = document.querySelector('.search_quickresult h2, .search_quickresult h3');
        return list && heading ? round(list.getBoundingClientRect().left - heading.getBoundingClientRect().left) : null;
    })();
    const calloutTitles = [...document.querySelectorAll('.rich-callout strong')].map(strong => getComputedStyle(strong).marginBottom);
    const looseEdits = [...document.querySelectorAll('.page > .secedit button')].map(button => {
        const form = button.closest('.secedit');
        let before = form.previousElementSibling;
        while (before && before.matches('div[class^=level]')) before = before.lastElementChild ?? before;
        const range = document.createRange();
        range.selectNodeContents(button);
        return { textRight: round(Math.max(...[...range.getClientRects()].map(box => box.right))), beforeRight: before ? round(before.getBoundingClientRect().right) : null };
    });
    const sidebar = {};
    const library = document.querySelector('.library');
    if (library && library.checkVisibility()) {
        const search = document.querySelector('#qsearch__in');
        const form = document.querySelector('.library > form');
        const brand = document.querySelector('.brand');
        const label = node => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            for (let child = walker.nextNode(); child; child = walker.nextNode()) {
                if (!child.textContent.trim()) continue;
                const range = document.createRange();
                const start = child.textContent.search(/\S/);
                range.setStart(child, start);
                range.setEnd(child, child.textContent.trimEnd().length);
                return range.getBoundingClientRect();
            }
        };
        sidebar.lefts = {
            logo: round(document.querySelector('.brand svg').getBoundingClientRect().left),
            search: round(search.getBoundingClientRect().left),
            menu: [...document.querySelectorAll('.destinations > a svg')].map(svg => round(svg.getBoundingClientRect().left)),
            folder: [...document.querySelectorAll('.explorer a.idx_dir')].map(a => round(a.getBoundingClientRect().left + parseFloat(getComputedStyle(a).paddingLeft))),
        };
        sidebar.labels = {
            brand: round(label(brand).left),
            menu: [...document.querySelectorAll('.destinations > a')].map(a => round(label(a).left)),
            folder: [...document.querySelectorAll('.explorer a.idx_dir')].map(a => round(label(a).left)),
            page: [...document.querySelectorAll('.explorer .index__tree > ul > li > div > a:not(.idx_dir)')].map(a => round(left(a))),
        };
        sidebar.rights = {
            search: round(form.getBoundingClientRect().right),
            menu: [...document.querySelectorAll('.destinations > a')].map(a => round(a.getBoundingClientRect().right - parseFloat(getComputedStyle(a).paddingRight))),
            tree: [...document.querySelectorAll('.explorer a')].map(a => round(a.getBoundingClientRect().right - parseFloat(getComputedStyle(a).paddingRight))),
        };
    }
    const article = document.querySelector('article.page');
    const panel = {};
    if (article) {
        const box = article.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(article).paddingTop);
        const content = { left: box.left + pad, top: box.top + pad, right: box.right - pad, bottom: box.bottom - pad };
        let ink = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        let controlsBottom = -Infinity;
        const walk = node => {
            for (const child of node.children) {
                const style = getComputedStyle(child);
                if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'absolute' || style.position === 'fixed') continue;
                if (child.matches('script, style')) continue;
                const rect = child.getBoundingClientRect();
                if (rect.width > 1 && rect.height > 1) {
                    if (child.matches('.secedit, .section-title button')) {
                        controlsBottom = Math.max(controlsBottom, rect.bottom);
                        ink.left = Math.min(ink.left, rect.left);
                        continue;
                    }
                    ink.left = Math.min(ink.left, rect.left);
                    ink.top = Math.min(ink.top, rect.top);
                    ink.right = Math.max(ink.right, rect.right);
                    ink.bottom = Math.max(ink.bottom, rect.bottom);
                    controlsBottom = Math.max(controlsBottom, rect.bottom);
                }
                if (style.overflow === 'visible') walk(child);
            }
        };
        walk(article);
        panel.pad = round(pad);
        panel.edges = {
            left: round(ink.left - content.left),
            top: round(ink.top - content.top),
            right: round(content.right - ink.right),
            bottom: round(content.bottom - ink.bottom),
        };
        panel.controlsBottom = round(content.bottom - controlsBottom);
        const toolbar = document.querySelector('header.toolbar');
        panel.toolbar = {
            left: round(toolbar.getBoundingClientRect().left - box.left),
            right: round(toolbar.getBoundingClientRect().right - box.right),
        };
    }
    const icon = document.querySelector('link[rel="icon"]');
    return { flowHead, flow, sidePad, sideLabel, headings, edits, tocGaps, introGaps, toolbarGap, resultsGap, quickResult, calloutTitles, looseEdits, sidebar, panel, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, icon: icon?.getAttribute('href') ?? null };
});

const near = (actual, expected, what, tolerance = 0.6) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} != ${expected}`);

test('callouts and single backticks use the native parser without expanding protected text', { skip }, async () => {
    const { page, close } = await open(1280, 800, false);
    try {
        await page.goto(base + '/doku.php?id=layout:markup');
        const article = page.locator('.page');
        assert.equal(await article.locator('aside').count(), 3);
        assert.equal(await article.locator('.rich-note p strong').innerText(), 'Status:');
        assert.equal(await article.locator('.rich-note a').innerText(), 'Go to garden');
        assert.deepEqual(await article.locator('.rich-note code').allTextContents(), ['**literal** <b>', 'wiki code']);
        assert.equal(await article.locator('.rich-tip li').count(), 2);
        assert.equal(await article.locator('.rich-tip li strong').innerText(), 'First');
        assert.equal(await article.locator('.rich-tip li a').innerText(), 'More');
        assert.equal(await article.locator('.rich-warning script, aside aside, .page-tag').count(), 0);
        assert.match(await article.locator('.rich-warning').textContent(), /<note>not nested<\/note>.*<script>not markup<\/script>/);
        assert.deepEqual(await article.locator('code').allTextContents(),
            ['**literal** <b>', 'wiki code', 'tip', 'inside', 'outside', 'listed', 'cell', '`native`']);
        const source = await article.textContent();
        for (const token of ['`escaped`', '`nowiki`', '``double``', '`unpaired', '`block`', '`file`', '`indented`', '`diagram`']) {
            assert.ok(source.includes(token), token);
        }
    } finally {
        await close();
    }
});

test('headings and contents display inline code without changing section targets', { skip }, async () => {
    const { page, close } = await open(1280, 800);
    try {
        await page.goto(base + '/doku.php?id=layout:markup');
        const heading = page.locator('h2').filter({ hasText: 'Service' });
        await heading.locator('code').waitFor({ timeout: 5000 });
        const target = await heading.getAttribute('id');
        const link = page.locator('#dw__toc a').filter({ hasText: 'Service' });
        assert.equal(await link.locator('code').textContent({ timeout: 5000 }), 'R8');
        assert.equal(await link.getAttribute('href'), '#' + target);
    } finally {
        await close();
    }
});

test('headings keep the shared gap to whatever follows', { skip }, async () => {
    for (const width of [952, 1280, 382]) {
        const { page, close } = await open(width, 700);
        await load(page, PAGES.formatting);
        const m = await measure(page);
        assert.ok(m.headings.length >= 6, 'fixture headings found');
        for (const heading of m.headings) near(heading.gap, m.flowHead, `gap after "${heading.title}" at ${width}`);
        await close();
    }
});

test('Edit text ends at the content right edge and on the heading first line', { skip }, async () => {
    for (const width of [952, 1280]) {
        const { page, close } = await open(width, 700);
        await load(page, PAGES.formatting);
        const m = await measure(page);
        assert.ok(m.edits.length >= 6, 'fixture edit buttons found');
        for (const edit of m.edits) {
            near(edit.textRight, edit.rowRight, `Edit right edge beside "${edit.title}" at ${width}`);
            if (edit.blockRight !== null) near(edit.rowRight, edit.blockRight, `heading row right edge beside "${edit.title}" at ${width}`);
            assert.ok(edit.textTop >= edit.lineTop - 1 && edit.textTop < edit.lineBottom, `Edit on the first line of "${edit.title}" at ${width}`);
        }
        await close();
    }
});

test('a heading row that starts beside the contents box clears it', { skip }, async () => {
    for (const width of [952, 1280]) {
        const { page, close } = await open(width, 700);
        await load(page, PAGES.straddle);
        for (const collapsed of [false, true]) {
            if (collapsed) {
                const settled = () => page.evaluate(() => new Promise(resolve => {
                    const box = document.querySelector('#dw__toc');
                    const body = box.querySelector(':scope > div');
                    const first = box.getBoundingClientRect().height;
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve(body.getBoundingClientRect().height > 1 && box.getBoundingClientRect().height === first)));
                }));
                await page.click('#dw__toc h3');
                await page.waitForFunction(() => document.querySelector('#dw__toc > div').getBoundingClientRect().height < 1);
                await page.click('#dw__toc h3');
                await page.waitForFunction(() => document.querySelector('#dw__toc > div').getBoundingClientRect().height > 1);
                for (let tries = 0; tries < 20 && !await settled(); tries++) await page.waitForTimeout(50);
            }
            const m = await measure(page);
            assert.equal(await page.locator('.below-contents').count(), 1, `one cleared row at ${width}${collapsed ? ' after toggling the contents' : ''}`);
            const edit = m.edits.find(e => e.title === 'Before');
            assert.ok(edit, 'straddling heading found');
            assert.ok(edit.blockRight !== null, 'block below the straddling heading');
            near(edit.textRight, edit.blockRight, `Edit right edge beside the contents box at ${width}${collapsed ? ' after toggling' : ''}`);
            near(edit.rowRight, edit.blockRight, `straddling row right edge at ${width}${collapsed ? ' after toggling' : ''}`);
        }
        await close();
    }
});

test('contents box spaces the heading like the links', { skip }, async () => {
    for (const width of [952, 1280]) {
        const { page, close } = await open(width, 700);
        await load(page, PAGES.formatting);
        const m = await measure(page);
        assert.ok(m.tocGaps.length >= 4, 'contents links found');
        for (const gap of m.tocGaps) near(gap, m.tocGaps[1], `contents gap at ${width}`, 1);
        await close();
    }
});

test('sidebar uses one left edge, one label column and one right edge', { skip }, async () => {
    for (const width of [952, 1280]) {
        const { page, close } = await open(width, 700);
        await load(page, PAGES.formatting);
        const m = await measure(page);
        const { lefts, labels, rights } = m.sidebar;
        assert.ok(lefts.menu.length >= 3 && lefts.folder.length >= 2 && labels.page.length >= 1, 'sidebar items found');
        for (const edge of [lefts.logo, lefts.search, ...lefts.menu, ...lefts.folder]) near(edge, m.sidePad, `sidebar left edge at ${width}`);
        for (const label of [labels.brand, ...labels.menu, ...labels.folder, ...labels.page]) near(label, m.sideLabel, `sidebar label column at ${width}`);
        for (const edge of [rights.search, ...rights.menu, ...rights.tree]) near(edge, rights.search, `sidebar right edge at ${width}`);
        await close();
    }
});

test('the panel keeps the same padding on all four sides and lines up with the toolbar', { skip }, async () => {
    for (const width of [952, 1280, 382]) {
        const { page, close } = await open(width, 700);
        for (const [name, path] of Object.entries(PAGES)) {
            if (name === 'straddle' && width === 382) continue;
            await load(page, path);
            const m = await measure(page);
            if (!m.panel.edges) continue;
            for (const [side, delta] of Object.entries(m.panel.edges)) near(delta, 0, `${name} ${side} padding at ${width}`, 1);
            near(m.panel.toolbar.left, 0, `${name} toolbar left at ${width}`, 1);
            near(m.panel.toolbar.right, 0, `${name} toolbar right at ${width}`, 1);
            assert.equal(m.overflow, 0, `${name} horizontal overflow at ${width}`);
            for (const intro of m.introGaps) near(intro.gap, m.flow, `${name} gap before ${intro.next} at ${width}`);
            for (const margin of m.calloutTitles) assert.equal(margin, m.calloutTitles[0], `${name} callout title margin at ${width}`);
            if (m.toolbarGap !== null) near(m.toolbarGap, 8, `${name} gap under the toolbar at ${width}`, 1);
            if (name === 'search') {
                assert.ok(m.resultsGap !== null, `two search results at ${width}`);
                assert.ok(m.resultsGap > 8, `${name} gap between search results at ${width}: ${m.resultsGap}`);
                assert.ok(m.quickResult !== null, `pagename suggestions at ${width}`);
                near(m.quickResult, 0, `${name} pagename list left edge at ${width}`, 1);
            }
        }
        await close();
    }
});

test('without JavaScript the headings and edit buttons still line up', { skip }, async () => {
    const { page, close } = await open(952, 700, false);
    await load(page, PAGES.formatting);
    const m = await measure(page);
    assert.ok(m.headings.length >= 6, 'fixture headings found');
    for (const heading of m.headings) near(heading.gap, m.flowHead, `gap after "${heading.title}" without JavaScript`);
    assert.ok(m.looseEdits.length >= 6, 'section edit buttons found without JavaScript');
    for (const edit of m.looseEdits) near(edit.textRight, edit.beforeRight, 'Edit right edge without JavaScript');
    for (const [name, path] of Object.entries({ formatting: PAGES.formatting, recent: PAGES.recent, index: PAGES.index })) {
        await load(page, path);
        const p = await measure(page);
        near(p.panel.edges.left, 0, `${name} left padding without JavaScript`, 1);
        near(p.panel.edges.top, 0, `${name} top padding without JavaScript`, 1);
        near(p.panel.edges.right, 0, `${name} right padding without JavaScript`, 1);
        near(p.panel.controlsBottom, 0, `${name} bottom padding without JavaScript`, 1);
    }
    await close();
});

test('the theme supplies the tab icon', { skip }, async () => {
    const { page, close } = await open(952, 700);
    await load(page, PAGES.formatting);
    const m = await measure(page);
    assert.equal(m.icon, '/lib/tpl/aislop/images/favicon.svg');
    const status = await page.evaluate(href => fetch(href).then(response => response.status), m.icon);
    assert.equal(status, 200);
    await close();
});
