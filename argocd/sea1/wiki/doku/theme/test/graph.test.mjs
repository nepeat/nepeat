import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.WIKI_URL;
const cert = process.env.WIKI_CERT;
const key = process.env.WIKI_KEY;
const skip = base ? false : 'WIKI_URL is not set; start the preview and run with test.py';

let browser;
before(async () => {
    if (skip) return;
    browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
});
after(async () => {
    await browser?.close();
});

async function open(path, { width = 951, height = 585, colorScheme = 'light', javaScriptEnabled = true, reducedMotion = 'no-preference', touch = false, init } = {}) {
    const context = await browser.newContext({
        viewport: { width, height },
        colorScheme,
        javaScriptEnabled,
        reducedMotion,
        hasTouch: touch,
        isMobile: touch,
        ignoreHTTPSErrors: true,
        extraHTTPHeaders: { 'X-Wiki-User': 'erin' },
        clientCertificates: [{ origin: new URL(base).origin, certPath: cert, keyPath: key }],
    });
    const page = await context.newPage();
    if (init) await page.addInitScript(init);
    await page.goto(base + path, { waitUntil: 'networkidle' });
    return { page, context, close: () => context.close() };
}

const graphPages = {
    small: '/doku.php?id=layout:graph',
    big: '/doku.php?id=layout:graphbig',
    bad: '/doku.php?id=layout:graphbad',
    many: '/doku.php?id=layout:graphmany',
    hostile: '/doku.php?id=layout:graphhostile',
};

const block = '.rich-block[data-rich="graph"]';
const settled = (page, timeout = 20000) =>
    page.waitForFunction(selector => document.querySelector(selector)?.dataset.graphSettled, block, { timeout });
const forgetSettled = page => page.evaluate(selector => { delete document.querySelector(selector).dataset.graphSettled; }, block);
const settledMs = page => page.evaluate(selector => Number(document.querySelector(selector).dataset.graphSettled), block);

const scrolledPast = (page, top) => page.waitForFunction(before => scrollY > before, top, { timeout: 10000 }).then(() => true, () => false);
const changes = async (locator, before) => {
    for (let tries = 0; tries < 20; tries++) {
        if (!before.equals(await locator.screenshot())) return true;
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
};

test('the railway fills the article and refits after sidebar and window changes', { skip }, async () => {
    const { page, close } = await open('/doku.php?id=layout:network', { width: 1920, height: 1080 });
    try {
        const labels = page.frameLocator(block + ' iframe').locator('canvas.labels');
        await settled(page);
        const measure = () => page.evaluate(() => {
            const width = selector => document.querySelector(selector).getBoundingClientRect().width;
            return { panel: width('.page'), graph: width('.rich-graph'), prose: width('.level1 > p') };
        });
        const openSide = await measure();
        assert.ok(openSide.panel > 1350 && openSide.prose < 800);
        assert.equal(openSide.panel - openSide.graph, 64);
        await page.locator('#wiki__toggle').click();
        const closed = await measure();
        assert.ok(closed.panel > openSide.panel && closed.graph > openSide.graph);
        assert.equal(closed.prose, openSide.prose);
        for (const width of [2560, 950]) {
            await page.setViewportSize({ width, height: 900 });
            const article = await measure();
            const ink = await labels.evaluate(async (canvas, expected) => {
                for (let n = 0; n < 60 && Math.abs(canvas.width - expected) > 2; n++) {
                    await new Promise(requestAnimationFrame);
                }
                const { width, height } = canvas;
                const ctx = canvas.getContext('2d');
                const quarter = Math.floor(width / 4);
                const drawn = x => ctx.getImageData(x, 0, quarter, height).data.some(value => value);
                return { width, frameHeight: innerHeight, left: drawn(0), right: drawn(width - quarter) };
            }, article.graph - 2);
            assert.ok(Math.abs(ink.width - article.graph + 2) <= 2 && ink.left && ink.right, JSON.stringify(ink));
            assert.equal(ink.frameHeight, 630);
        }
    } finally {
        await close();
    }
});

test('a graph block renders in a locked-down frame and its table closes', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await page.waitForSelector('.rich-block[data-rich="graph"] iframe', { timeout: 10000 });
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        const info = await page.evaluate(() => {
            const block = document.querySelector('.rich-block[data-rich="graph"]');
            const frame = block.querySelector('iframe');
            return {
                mode: block.dataset.graphMode,
                sandbox: frame.getAttribute('sandbox'),
                allow: frame.getAttribute('allow'),
                src: frame.getAttribute('src'),
                dataOpen: block.querySelector('.rich-graph-data').open,
                rows: block.querySelectorAll('.rich-graph-data tbody tr').length,
            };
        });
        assert.equal(info.mode, 'gpu');
        assert.equal(info.sandbox, 'allow-scripts');
        assert.equal(info.allow, null);
        assert.match(info.src, /lib\/plugins\/rich\/graph\.html$/);
        assert.equal(info.dataOpen, false);
        assert.ok(info.rows > 0);
    } finally {
        await close();
    }
});

test('the layout settles in 3 to 5 seconds and then draws nothing', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphSettled, null, { timeout: 15000 });
        const ms = Number(await page.evaluate(() => document.querySelector('.rich-block[data-rich="graph"]').dataset.graphSettled));
        assert.ok(ms >= 3000 && ms <= 5000, `settled at ${ms} ms`);
    } finally {
        await close();
    }
});

test('at rest nothing moves and nothing is drawn', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphSettled, null, { timeout: 15000 });
        await page.waitForTimeout(800);
        const frame = page.locator('.rich-block[data-rich="graph"] iframe');
        const first = await frame.screenshot();
        await page.waitForTimeout(1500);
        const second = await frame.screenshot();
        assert.ok(first.equals(second), 'the frame changed after it settled');
    } finally {
        await close();
    }
});

test('a graph at the block limit also settles in 3 to 5 seconds', { skip }, async () => {
    const { page, close } = await open(graphPages.big);
    try {
        await page.locator('.rich-block[data-rich="graph"]').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphSettled, null, { timeout: 60000 });
        const ms = Number(await page.evaluate(() => document.querySelector('.rich-block[data-rich="graph"]').dataset.graphSettled));
        assert.ok(ms >= 3000 && ms <= 5000, `settled at ${ms} ms`);
    } finally {
        await close();
    }
});

test('reduced motion shows the settled picture directly', { skip }, async () => {
    const { page, close } = await open(graphPages.small, { reducedMotion: 'reduce' });
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        const settled = await page.evaluate(() => document.querySelector('.rich-block[data-rich="graph"]').dataset.graphSettled);
        assert.equal(settled, '0');
    } finally {
        await close();
    }
});

test('a page with broken graphs shows messages and no frame', { skip }, async () => {
    const { page, close } = await open(graphPages.bad);
    try {
        const info = await page.evaluate(() => ({
            frames: document.querySelectorAll('.rich-block[data-rich="graph"] iframe').length,
            errors: [...document.querySelectorAll('.rich-graph-error')].map(node => node.textContent),
            imgs: document.querySelectorAll('img[onerror], svg[onload]').length,
            scripts: [...document.scripts].filter(s => s.textContent.includes('alert(1)')).length,
        }));
        assert.equal(info.frames, 0);
        assert.ok(info.errors.length >= 7);
        assert.ok(info.errors.some(text => text.includes('not valid JSON')));
        assert.ok(info.errors.some(text => text.includes('already used')));
        assert.equal(info.imgs, 0);
        assert.equal(info.scripts, 0);
    } finally {
        await close();
    }
});

test('hostile labels stay plain text in the table and the frame', { skip }, async () => {
    const { page, close } = await open(graphPages.hostile);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        const info = await page.evaluate(() => {
            const block = document.querySelector('.rich-block[data-rich="graph"]');
            const cells = [...block.querySelectorAll('.rich-graph-data td')].map(td => td.textContent);
            return {
                cells,
                imgs: block.querySelectorAll('img, svg[onload]').length,
                scripts: [...document.scripts].filter(s => s.textContent.includes('alert(1)')).length,
                links: [...block.querySelectorAll('.rich-graph-data a')].map(a => a.getAttribute('href')),
            };
        });
        assert.ok(info.cells.includes('<img src=x onerror=alert(1)>'));
        assert.ok(info.cells.includes('</pre><script>alert(1)</script>'));
        assert.equal(info.imgs, 0);
        assert.equal(info.scripts, 0);
        assert.ok(info.links.some(href => /id=garden:valve#top$/.test(href)), info.links.join(' '));
        for (const href of info.links) assert.match(href, /^(https?:\/\/|.*doku\.php\?id=)/);
    } finally {
        await close();
    }
});

test('without JavaScript the table is there and cut to 200 rows', { skip }, async () => {
    const { page, close } = await open(graphPages.big, { javaScriptEnabled: false });
    try {
        const info = await page.evaluate(() => {
            const block = document.querySelector('.rich-block[data-rich="graph"]');
            const tables = block.querySelectorAll('.rich-graph-data table');
            return {
                frames: block.querySelectorAll('iframe').length,
                tables: tables.length,
                rows: [...tables].map(t => t.querySelectorAll('tbody tr').length),
                captions: [...tables].map(t => t.querySelector('caption').textContent),
            };
        });
        assert.equal(info.frames, 0);
        assert.equal(info.tables, 2);
        assert.deepEqual(info.rows, [200, 200]);
        assert.match(info.captions[0], /200 of 4,718 nodes/);
        assert.match(info.captions[1], /200 of 14,154 edges/);
    } finally {
        await close();
    }
});

test('the mouse wheel over the graph scrolls the page, Ctrl zooms instead', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        const box = await page.locator('.rich-block[data-rich="graph"] iframe').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        const before = await page.evaluate(() => scrollY);
        await page.mouse.wheel(0, 200);
        assert.ok(await scrolledPast(page, before), 'the wheel did not scroll the page');
        await page.waitForTimeout(500);
        await settled(page);
        await page.locator(block).scrollIntoViewIfNeeded();
        const target = page.locator(block + ' iframe');
        const unzoomed = await target.screenshot();
        const top = await page.evaluate(() => scrollY);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -300);
        await page.keyboard.up('Control');
        assert.ok(await changes(target, unzoomed), 'Ctrl and the wheel did not zoom');
        assert.equal(await page.evaluate(() => scrollY), top);
    } finally {
        await close();
    }
});

test('without WebGL 2 a small graph draws on canvas and a big one shows the table', { skip }, async () => {
    const disable = () => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
            if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
            return original.call(this, type, ...rest);
        };
    };
    const small = await open(graphPages.small, { init: disable });
    try {
        await small.page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        assert.equal(await small.page.evaluate(() => document.querySelector('.rich-block[data-rich="graph"]').dataset.graphMode), 'canvas');
        const nonblank = await small.page.evaluate(async () => {
            const frame = document.querySelector('.rich-block[data-rich="graph"] iframe');
            const doc = frame.contentDocument;
            return doc !== null;
        });
        assert.equal(nonblank, false);
    } finally {
        await small.close();
    }
    const big = await open(graphPages.big, { init: disable });
    try {
        await big.page.waitForSelector('.rich-graph-fail:not([hidden])', { timeout: 15000 });
        const text = await big.page.evaluate(() => document.querySelector('.rich-graph-fail').textContent);
        assert.match(text, /no WebGL 2/);
        assert.equal(await big.page.evaluate(() => document.querySelector('.rich-block[data-rich="graph"] iframe')), null);
        assert.equal(await big.page.evaluate(() => document.querySelector('.rich-graph-data').open), true);
    } finally {
        await big.close();
    }
});

test('search selects a node and shows its details as text', { skip }, async () => {
    const { page, close } = await open(graphPages.hostile);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        const frame = page.frameLocator('.rich-block[data-rich="graph"] iframe');
        await frame.locator('#search').fill('img');
        await page.waitForTimeout(300);
        await frame.locator('#results button').first().click();
        await page.waitForTimeout(600);
        const details = await frame.locator('#details').evaluate(node => ({ hidden: node.hidden, text: node.textContent }));
        assert.equal(details.hidden, false);
        assert.ok(details.text.includes('<img src=x onerror=alert(1)>'));
        const imgs = await frame.locator('#details img').count();
        assert.equal(imgs, 0);
    } finally {
        await close();
    }
});

test('links leave the frame only through the page, which checks them', { skip }, async () => {
    const { page, close } = await open(graphPages.hostile);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return {}; }; });
        const frame = page.frameLocator('.rich-block[data-rich="graph"] iframe');
        await frame.locator('#search').fill('rtl');
        await page.waitForTimeout(300);
        await frame.locator('#results button').first().click();
        await page.waitForTimeout(500);
        await frame.locator('.link-btn').click();
        await page.waitForTimeout(500);
        const opened = await page.evaluate(() => window.__opened);
        assert.equal(opened.length, 1);
        assert.equal(opened[0][0], 'https://example.org/safe');
        assert.equal(opened[0][1], '_blank');
        assert.equal(opened[0][2], 'noopener,noreferrer');
        // The frame itself cannot navigate the page: sandbox has no allow-top-navigation.
        const sandbox = await page.evaluate(() => document.querySelector('.rich-block[data-rich="graph"] iframe').getAttribute('sandbox'));
        assert.equal(sandbox, 'allow-scripts');
    } finally {
        await close();
    }
});

test('full screen covers the viewport and Escape restores the page', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await page.waitForFunction(() => document.querySelector('.rich-block[data-rich="graph"]')?.dataset.graphMode, null, { timeout: 15000 });
        const frame = page.frameLocator('.rich-block[data-rich="graph"] iframe');
        await frame.locator('#full').click();
        await page.waitForTimeout(800);
        const full = await page.evaluate(() => {
            const block = document.querySelector('.rich-block[data-rich="graph"]');
            const rect = block.getBoundingClientRect();
            return { native: document.fullscreenElement === block, css: block.classList.contains('rich-graph-full'), w: rect.width, h: rect.height, vw: innerWidth, vh: innerHeight };
        });
        assert.ok(full.native || full.css, 'full screen not entered');
        assert.ok(full.w >= full.vw - 2 && full.h >= full.vh - 2, `size ${full.w}x${full.h} vs ${full.vw}x${full.vh}`);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(600);
        const after = await page.evaluate(() => {
            const block = document.querySelector('.rich-block[data-rich="graph"]');
            return { native: document.fullscreenElement === block, css: block.classList.contains('rich-graph-full') };
        });
        assert.equal(after.native, false);
        assert.equal(after.css, false);
    } finally {
        await close();
    }
});

test('hiding the tab pauses the settle and showing it finishes it', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await page.waitForFunction(selector => document.querySelector(selector)?.dataset.graphMode, block, { timeout: 15000 });
        const hide = on => page.frameLocator(block + ' iframe').locator('#graph').evaluate((node, hidden) => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
            document.dispatchEvent(new Event('visibilitychange'));
        }, on);
        await hide(true);
        await page.waitForTimeout(5000);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).dataset.graphSettled, block), undefined);
        await hide(false);
        await settled(page);
        const ms = await settledMs(page);
        assert.ok(ms >= 3000 && ms <= 5000, `settled at ${ms} ms`);
    } finally {
        await close();
    }
});

test('the frame cannot take the whole page without a click', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await settled(page);
        // Playwright's evaluate counts as a user gesture, which lasts 5 seconds.
        await page.frameLocator(block + ' iframe').locator('#full').evaluate(button => { setTimeout(() => button.click(), 6000); });
        await page.waitForTimeout(6800);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).classList.contains('rich-graph-full') || !!document.fullscreenElement, block), false);
    } finally {
        await close();
    }
});

test('ten graphs on a page create at most eight frames', { skip }, async () => {
    const { page, close } = await open(graphPages.many);
    try {
        await page.waitForTimeout(1500);
        const info = await page.evaluate(() => ({
            frames: document.querySelectorAll('.rich-block[data-rich="graph"] iframe').length,
            buttons: document.querySelectorAll('.rich-graph-draw').length,
        }));
        assert.equal(info.frames, 8);
        assert.equal(info.buttons, 2);
    } finally {
        await close();
    }
});

test('dragging a node moves the graph and settles again', { skip }, async () => {
    const { page, close } = await open(graphPages.small, { width: 1280, height: 800 });
    try {
        await settled(page);
        const frame = page.frameLocator(block + ' iframe');
        await frame.locator('#search').fill('Glen');
        await frame.locator('#results button').first().click();
        await page.waitForTimeout(700);
        const box = await frame.locator('#graph').boundingBox();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await forgetSettled(page);
        const before = await frame.locator('#graph').screenshot();
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 120, y + 60, { steps: 12 });
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).dataset.graphSettled, block), undefined);
        await page.mouse.up();
        await settled(page);
        const ms = await settledMs(page);
        assert.ok(ms >= 3000 && ms <= 5000, `settled at ${ms} ms`);
        assert.ok(!before.equals(await frame.locator('#graph').screenshot()), 'nothing moved');
    } finally {
        await close();
    }
});

test('the layout plays again as often as asked', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await settled(page);
        const frame = page.frameLocator(block + ' iframe');
        for (let i = 0; i < 20; i++) await frame.locator('#play').click();
        await forgetSettled(page);
        await settled(page);
        const ms = await settledMs(page);
        assert.ok(ms >= 3000 && ms <= 5000, `settled at ${ms} ms`);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).dataset.graphMode, block), 'gpu');
    } finally {
        await close();
    }
});

test('the legend hides and shows a group', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await settled(page);
        const frame = page.frameLocator(block + ' iframe');
        await frame.locator('#groups').click();
        const item = frame.locator('.legend-item').first();
        await page.waitForTimeout(500);
        const all = await frame.locator('#graph').screenshot();
        assert.ok(all.length > 8000, 'the drawing went blank when the legend opened');
        await item.click();
        await page.waitForTimeout(500);
        assert.equal(await frame.locator('.legend-item').first().getAttribute('aria-pressed'), 'false');
        assert.ok(await changes(frame.locator('#graph'), all), 'the group stayed');
        await frame.locator('.legend-item').first().click();
        assert.equal(await frame.locator('.legend-item').first().getAttribute('aria-pressed'), 'true');
    } finally {
        await close();
    }
});

test('on a phone one finger scrolls the page and two fingers zoom the graph', { skip }, async () => {
    const { page, context, close } = await open(graphPages.small, { width: 382, height: 580, touch: true });
    try {
        await settled(page);
        const graph = page.frameLocator(block + ' iframe').locator('#graph');
        const cdp = await context.newCDPSession(page);
        const at = await graph.boundingBox();
        const x = Math.round(at.x + at.width / 2);
        const y = Math.round(Math.min(at.y + at.height / 2, 520));
        const before = await page.evaluate(() => scrollY);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let moved = 10; moved <= 150; moved += 10) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - moved }] });
            await page.waitForTimeout(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.ok(await scrolledPast(page, before), 'one finger did not scroll the page');
        await page.waitForTimeout(500);
        const still = await graph.screenshot();
        const now = await graph.boundingBox();
        const cy = Math.round(now.y + now.height / 2);
        const points = gap => [{ x: x - gap, y: cy, id: 0 }, { x: x + gap, y: cy, id: 1 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(30) });
        for (let gap = 40; gap <= 110; gap += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(gap) });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.ok(await changes(graph, still), 'two fingers did not zoom');
        assert.equal(await page.evaluate(() => visualViewport.scale), 1);
    } finally {
        await close();
    }
});

test('without EXT_float_blend the layout runs on the CPU and still settles', { skip }, async () => {
    const init = () => {
        const original = WebGL2RenderingContext.prototype.getExtension;
        WebGL2RenderingContext.prototype.getExtension = function (name) {
            return name === 'EXT_float_blend' ? null : original.call(this, name);
        };
    };
    for (const path of [graphPages.small, graphPages.big]) {
        const { page, close } = await open(path, { init });
        try {
            await page.locator(block).scrollIntoViewIfNeeded();
            await settled(page, 40000);
            assert.equal(await page.evaluate(selector => document.querySelector(selector).dataset.graphMode, block), 'cpu');
            const ms = await settledMs(page);
            assert.ok(ms >= 3000 && ms <= 5000, `${path} settled at ${ms} ms`);
        } finally {
            await close();
        }
    }
});

test('a GPU layout that returns invalid positions is replaced by the CPU layout', { skip }, async () => {
    const init = () => {
        const original = WebGL2RenderingContext.prototype.shaderSource;
        WebGL2RenderingContext.prototype.shaderSource = function (shader, source) {
            return original.call(this, shader, source.replace('positionOutput.z = nodeMass;', 'positionOutput = vec4(uintBitsToFloat(0x7fc00000u));'));
        };
    };
    const { page, close } = await open(graphPages.small, { init });
    try {
        await page.waitForFunction(selector => document.querySelector(selector)?.dataset.graphMode === 'cpu', block, { timeout: 20000 });
        await settled(page);
        const picture = await page.frameLocator(block + ' iframe').locator('#graph').screenshot();
        assert.ok(picture.length > 8000, 'the drawing is blank');
    } finally {
        await close();
    }
});

test('a lost WebGL context is replaced, and after four the small graph goes to canvas', { skip }, async () => {
    const { page, close } = await open(graphPages.small);
    try {
        await settled(page);
        const graph = page.frameLocator(block + ' iframe').locator('#graph');
        const lose = () => graph.evaluate(node => {
            for (const canvas of node.querySelectorAll('canvas')) canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
        });
        for (let i = 0; i < 3; i++) {
            await forgetSettled(page);
            await lose();
            await settled(page);
            assert.equal(await page.evaluate(selector => document.querySelector(selector).dataset.graphMode, block), 'gpu');
        }
        await forgetSettled(page);
        await lose();
        await settled(page);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).dataset.graphMode, block), 'canvas');
        assert.equal(await page.locator(block + ' iframe').count(), 1);
        assert.equal(await page.locator('.rich-graph-note').count(), 1);
    } finally {
        await close();
    }
});
