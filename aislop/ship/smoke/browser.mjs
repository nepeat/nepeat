import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(resolve(process.env.PW || 'aislop/papers/web', 'package.json'));
const { chromium } = require('playwright-core');
const address = process.argv[2];
assert.match(address, /^127\.0\.0\.1:\d+$/);
const origin = `http://${address}`;
const passed = [];

async function api(path, options = {}, status = 200) {
  const response = await fetch(`${origin}/api/v1/${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(15000), ...options,
  });
  assert.equal(response.status, status, `${path} returned ${response.status}`);
  return response.json();
}

async function completed(upload) {
  assert.ok(upload.job);
  for (let i = 0; i < 120; i++) {
    if (upload.state === 'done') {
      assert.equal(upload.papers.length, 1);
      const [paper] = upload.papers;
      assert.ok(paper.id && paper.title);
      return paper;
    }
    assert.ok(['waiting', 'reading'].includes(upload.state), `Upload ${upload.state}: ${upload.error}`);
    await sleep(500);
    upload = await api(`uploads/${encodeURIComponent(upload.job)}`);
  }
  throw new Error('Upload never finished');
}

async function documentPDF(page, name, subject) {
  await page.setContent(`<body style="padding:60px;font:24px sans-serif">
    <h1>${subject}</h1><p>${name}</p><p>Alder Water Company</p>
    <p>December 1, 2026</p><p>Amount due: $16.50</p></body>`);
  return page.pdf();
}

function watchCovers(quad) {
  const counts = { leaves: 0, viewer: 0 };
  window.framesChecked = counts;
  function check() {
    if (/Morgan\s+Example/i.test(document.body?.innerText ?? '')) throw new Error('Name visible as text');
    for (const image of document.querySelectorAll('.leaves img, .viewer img')) {
      const bounds = image.getBoundingClientRect();
      if (!bounds.width || !bounds.height) continue;
      const cover = image.parentElement.querySelector('.dust.on-image');
      const svg = cover?.querySelector('svg');
      const mask = svg?.querySelector('rect');
      const box = mask?.getBoundingClientRect();
      if (!image.src.startsWith('data:') || !mask ||
          !mask.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
          !getComputedStyle(mask).fill.startsWith('rgb(') || getComputedStyle(mask).fillOpacity !== '1' ||
          getComputedStyle(svg).opacity !== '1' || getComputedStyle(cover).opacity !== '1' ||
          getComputedStyle(cover).position !== 'absolute' ||
          !quad.every(([x, y]) => {
            const left = bounds.left + bounds.width * x;
            const top = bounds.top + bounds.height * y;
            return box.left <= left + 1 && box.right >= left - 1 && box.top <= top + 1 && box.bottom >= top - 1;
          })) throw new Error('Missing or misplaced redaction on a frame');
      if (image.complete && image.naturalWidth) counts[image.closest('.viewer') ? 'viewer' : 'leaves']++;
    }
    requestAnimationFrame(check);
  }
  requestAnimationFrame(check);
}

async function redaction(page, id, quad) {
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Settings').click();
  await page.getByRole('checkbox', { name: 'Redaction', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.addInitScript(watchCovers, quad);
  const plain = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.includes(`/papers/${id}/`) &&
        (request.resourceType() === 'image' || /\/pages\/\d+(\/original)?$/.test(path))) plain.push(path);
  });
  const delayed = new Set();
  for (const [path, ms] of [['**/api/v1/redaction', 800], ['**/layout?**', 400]]) {
    await page.route(path, async route => {
      delayed.add(path);
      await sleep(ms);
      await route.fallback();
    });
  }
  for (const [size, width, height] of [['desktop', 1280, 800], ['phone', 390, 844]]) {
    await page.setViewportSize({ width, height });
    delayed.clear();
    await page.goto(`/papers/${id}`);
    await page.waitForFunction(() => window.framesChecked.leaves >= 20);
    await button('Page 1').click();
    await page.waitForFunction(() => window.framesChecked.viewer >= 20);
    assert.equal(delayed.size, 2, 'Did not exercise slow settings and layout requests');
    assert.deepEqual(plain, []);
    console.error(`ok: ${size} first-frame covers, no plain images`, await page.evaluate(() => window.framesChecked));
    passed.push(size);
  }
}

async function main(browser) {
  const page = await browser.newPage({ baseURL: origin, serviceWorkers: 'block' });
  page.setDefaultTimeout(15000);
  const problems = [];
  page.on('pageerror', error => {
    console.error(error.message);
    problems.push(error.message);
  });
  page.on('console', message => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('requestfailed', request => {
    const reason = request.failure().errorText;
    if (reason !== 'net::ERR_ABORTED') problems.push(`${reason} ${request.url()}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    problems.push(`External request: ${route.request().url()}`);
    return route.abort();
  });
  assert.deepEqual((await api('catalog')).papers, []);
  const seed = await documentPDF(page, 'Morgan Example', 'Water bill');
  const second = await documentPDF(page, 'Robin Sample', 'Garden invoice');
  const body = new FormData();
  body.set('file', new Blob([seed], { type: 'application/pdf' }), 'water.pdf');
  const paper = await completed(await api('uploads', { method: 'POST', headers: { origin }, body }, 202));
  const layout = await api(`papers/${paper.id}/pages/1/layout?size=full`);
  const name = layout.lines.find(line => line.text === 'Morgan Example');
  assert.ok(name?.quad?.length === 4, 'Reader did not locate the invented name');
  const { profile, revision } = await api('redaction');
  await api('redaction', {
    method: 'PUT', headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile, revision, rules: [{ kind: 'text', text: name.text, enabled: true, label: '' }] }),
  });
  const card = `[data-id="${paper.id}"]`;
  await page.goto('/');
  await page.locator(`.time ${card} h3`).getByText(paper.title, { exact: true }).waitFor();
  passed.push('timeline');
  await page.getByRole('searchbox', { name: 'Find a paper' }).fill('Morgan');
  await page.locator(`.found${card}`).waitFor();
  passed.push('search');
  await page.goto('/library#view=shelves');
  await page.locator(`.shelf-row .covers ${card}`).click();
  passed.push('shelves');
  await page.locator('.paper h1').waitFor();
  assert.equal(new URL(page.url()).pathname, `/papers/${paper.id}`);
  passed.push('paper');
  await page.goto('/unsure');
  await page.locator('.review-list').getByText(paper.title, { exact: true }).first().waitFor();
  passed.push('unsure');
  console.error('ok: timeline, library shelves, search, paper and unsure');
  await page.goto('/');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add', exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'garden.pdf', mimeType: 'application/pdf', buffer: second });
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === `${origin}/api/v1/uploads` && r.request().method() === 'POST'),
    page.locator('.upload .main').click(),
  ]);
  assert.equal(response.status(), 202);
  const added = await completed(await response.json());
  assert.notEqual(added.id, paper.id);
  assert.deepEqual((await api('catalog')).papers.map(p => p.id).sort(), [paper.id, added.id].sort());
  await page.locator(`.time [data-id="${added.id}"] h3`).waitFor();
  passed.push('add');
  console.error('ok: Add uploaded a second PDF and it appeared in the timeline');
  await redaction(page, paper.id, name.quad);
  assert.deepEqual(problems, []);
}

const browser = await chromium.launch();
try {
  await main(browser);
} finally {
  await browser.close();
}
console.log(passed.join(' '));
