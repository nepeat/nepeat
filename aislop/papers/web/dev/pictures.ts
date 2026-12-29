import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import playwright, { type Browser, type Page } from 'playwright-core';
import { capture, compareSteps, devices, SIZES, type Step } from '../../../binventory/dev/contact.js';
import { changedSince, parting } from '../../../binventory/dev/master.js';
import { select } from '../../../binventory/dev/selection.js';
import { options, save } from '../../../binventory/dev/shot-options.js';
import { affected, areas, tours } from './tours.js';

const HELP = `Compare the invented Papers demo before and after a change, in both themes.

  pnpm run shots                              choose from the diff with master
  pnpm run shots browse receipt.hotel         areas, tours or single steps
  pnpm run shots reader.page --devices closed,desktop --crop '.paper'
  pnpm run shots / --demo                     current build, even if unchanged
  pnpm run shots all --check                  exercise tours without sheets

Areas:
${Object.entries(areas).map(([name, area]) => '  ' + name + ': ' + area.tours.join(', ')).join('\n')}
Steps:
${Object.entries(tours).map(([name, steps]) => '  ' + steps.map(step => name + '.' + step.name).join(', ')).join('\n')}
Devices (--devices or --sizes; all by default):
${devices.map(size => '  ' + size + ' ' + SIZES[size].join(' x ')).join('\n')}

--base COMMIT    compare with this revision
--out DIRECTORY  write the overview, changed sheets and unchanged.txt here (default .data/shots)
--webkit         use installed WebKit instead of Chromium
--exercise       run the original offline and HTTP checks after pnpm run demo

PR override: Tours: reader.page, receipt.hotel; devices: closed,desktop; crop: .paper
Fields after semicolons are optional. Use "; demo" for current screens only.`;

function build(base?: string) {
  const cwd = base ? mkdtempSync(join(tmpdir(), 'papers-before-')) : process.cwd();
  try {
    if (base) {
      const archive = execFileSync('git', ['archive', base, 'src', 'dev', 'package.json', 'tsconfig.json'], { maxBuffer: 32 * 1024 * 1024 });
      execFileSync('tar', ['-x'], { input: archive, cwd });
      symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'));
    }
    execFileSync('node_modules/.bin/tsx', ['dev/demo.ts'], { cwd });
    return readFileSync(join(cwd, '.data/papers.html'));
  } finally {
    if (base) rmSync(cwd, { recursive: true, force: true });
  }
}

async function take(browser: Browser, steps: Step[], html: Buffer, now: number, before: boolean) {
  const views = steps.map(step => ({
    ...step,
    async prepare(page: Page) {
      await page.route(/^https?:/, route => route.request().isNavigationRequest()
        ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : route.abort());
      await step.prepare?.(page);
    },
    async do(page: Page) {
      await page.locator(step.path === '/' ? '.today' : '#app > *').first().waitFor();
      await step.do?.(page);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].filter(img => {
          const r = img.getBoundingClientRect();
          return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
        }).map(img => img.decode()));
      });
    },
  }));
  return capture(browser, 'https://papers.invalid', views, async (page, name) => {
    const width = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (width > 0) console.warn(`${name}: ${width} pixels wider than the screen`);
  }, now, before);
}

export async function pictures(args: string[]) {
  const flags = options(args);
  if (flags.help) return console.log(HELP);
  const started = performance.now();
  const base = flags.base ?? parting();
  const first = flags.positionals[0];
  const out = resolve(flags.out ?? '.data/shots');
  const selected: Step[] = first?.endsWith('.mjs') ? (await import(pathToFileURL(resolve(first)).href)).shots
    : first?.startsWith('/') ? [{ name: 'page', path: first }]
    : select(tours, flags.names.length ? flags.names : affected(changedSince(base)), areas);
  const steps = selected.map(step => ({ ...step, sizes: flags.wanted ?? step.sizes, crop: flags.crop ?? step.crop }));
  if (!flags.check) mkdirSync(out, { recursive: true });
  if (!steps.length) {
    if (!flags.check) save(out, [], []);
    return console.log('No screens changed. Name a tour or a path to draw it.');
  }
  console.log(steps.map(step => step.name).join(', '));
  const previous = flags.demo ? undefined : build(base);
  const current = build();
  const browser = flags.webkit ? await playwright.webkit.launch() : await playwright.chromium.launch({ executablePath: process.env.CHROME })
    .catch(() => playwright.chromium.launch({ channel: 'chrome' }));
  try {
    const now = Date.now();
    const before = previous && await take(browser, steps, previous, now, true);
    const after = await take(browser, steps, current, now, false);
    if (!flags.check) {
      const { sheets, unchanged } = await compareSteps(out, steps, before, after);
      save(out, sheets, unchanged);
    }
    console.log(`${after.size} views in ${((performance.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    await browser.close();
  }
}
