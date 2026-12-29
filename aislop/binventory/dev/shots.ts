import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { freePort } from './database.js';
import { startLocal } from './local.js';
import { changedSince, parting, git } from './master.js';
import { capture, compareSteps, devices, SIZES, type Sheet, type Size, type Step } from './contact.js';
import { affected, areas, directive, select, sizes, split } from './selection.js';
import { data, tours } from './tours.js';

export { SIZES };
const HELP = `Before and after, with invented data. Opens one app, comparing the branch point with this tree.

  pnpm exec tsx dev/shots.ts                                  automatic, from changed files
  pnpm exec tsx dev/shots.ts bins,food orders.receipt          areas, tours or single steps
  pnpm exec tsx dev/shots.ts toolbox search --devices closed,open
  pnpm exec tsx dev/shots.ts stow.dates --crop 'dialog[open]'  a component at actual size
  pnpm exec tsx dev/shots.ts '/places' --demo                  local path, after only
  pnpm exec tsx dev/shots.ts all --check                       exercise steps without sheets

Areas (tour:labels selects the tour alone):
${Object.entries(areas).map(([name, area]) => '  ' + name + ': ' + area.tours.join(', ')).join('\n')}
Steps:
${Object.entries(tours).map(([name, shots]) => '  ' + shots.map((shot) => name + '.' + shot.name).join(', ')).join('\n')}
Devices (both themes, all by default; --sizes is an alias for --devices):
${devices.map((size) => '  ' + size + ' ' + SIZES[size].join(' x ')).join('\n')}

--base COMMIT    compare with these pages instead (both sides use the current server)
--out DIRECTORY  output in dist/shots by default. See sheets.json for the overview and each changed step.
--webkit         use Safari's engine (installed or Docker)
--demo           show current pages even without changes, instead of comparing

On a pull request, override automatic selection with a line like:
Tours: toolbox, search; devices: closed,desktop; crop: main
The fields after semicolons are optional. Use "; demo" to show the current pages only.
A missing step on the old pages is marked. A missing step on the new pages fails.
The original list.mjs format still works: export const shots = [{ name: 'home', path: '/' }];
Optional data({ call, find }) returns data for path(data) and do(page, data). See dev/tours.ts.`;

type Data = Awaited<ReturnType<typeof data>>;
interface Shot {
  name: string;
  path: string | ((values: Data) => string);
  prepare?: Step['prepare'];
  do?: (page: Page, values: Data) => Promise<unknown>;
  sizes?: Size[];
  crop?: string;
}
interface List {
  data?: typeof data;
  shots: Shot[];
}
const spacing = `(() => {
  const notes = [];
  const check = (where, distance) => {
    if (distance < 7.5) notes.push(where + ': ' + Math.round(distance) + 'px (expected at least 8px)');
  };
  for (const header of document.querySelectorAll('.section-head')) {
    const before = header.previousElementSibling;
    const after = header.nextElementSibling;
    const action = header.querySelector(':scope > button');
    if (before?.matches('small') && before.offsetHeight && header.offsetHeight) {
      check('above heading', header.getBoundingClientRect().top - before.getBoundingClientRect().bottom);
    }
    if (action?.offsetHeight && after?.matches('small, p') && after.offsetHeight) {
      check('below heading button', after.getBoundingClientRect().top - action.getBoundingClientRect().bottom);
    }
  }
  for (const panel of document.querySelectorAll('.more-pages, dialog.dialog[open]:not(.viewer)')) {
    const frame = panel.getBoundingClientRect();
    const name = panel.matches('dialog') ? 'dialog' : 'menu';
    const controls = [...panel.querySelectorAll('button, a.button, li > a, h2')]
      .filter(node => !node.closest('.unseen') && node.offsetWidth && node.offsetHeight)
      .map(node => node.getBoundingClientRect());
    if (!controls.length) continue;
    if (!panel.scrollTop) check(name + ' top', Math.min(...controls.map(r => r.top)) - frame.top);
    if (panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1) {
      check(name + ' bottom', frame.bottom - Math.max(...controls.map(r => r.bottom)));
    }
  }
  return notes;
})()`;

/** The built pages of a commit. The same pages are built once. */
async function siteOf(commit: string): Promise<string> {
  const tree = git('ls-tree', commit, 'src/client', 'src/shared', 'src/splash', 'package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'vite.splash.config.ts');
  const key = execFileSync('git', ['hash-object', '--stdin'], { input: tree, encoding: 'utf8' }).trim();
  const site = join(process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'binventory-sites', key);
  if (existsSync(site)) return site;
  const checkout = mkdtempSync(join(tmpdir(), 'binventory-before-'));
  const own = `${site}-${process.pid}`;
  const top = git('rev-parse', '--show-toplevel');
  const app = join(checkout, git('rev-parse', '--show-prefix'));
  try {
    execFileSync('sh', ['-c', 'git -C "$1" archive "$2" aislop/binventory | tar -x -C "$3"', 'sh', top, commit, checkout]);
    symlinkSync(resolve('node_modules'), join(app, 'node_modules'));
    for (const target of ['client', 'splash']) {
      const config = target === 'client' ? 'vite.config.ts' : 'vite.splash.config.ts';
      execFileSync('node_modules/.bin/vite', ['build', '--config', config, '--logLevel', 'error', '--outDir', join(own, target)], { cwd: app });
    }
    renameSync(own, site);
  } catch (error) {
    // Another one may have built the same at the same time.
    if (!existsSync(site)) throw error;
  } finally {
    rmSync(own, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
  }
  return site;
}

/** Safari's engine, if it is installed, or else from Playwright's image, because it needs libraries that few computers have. */
async function openWebkit(): Promise<{ browser: Browser; stop: () => void }> {
  const installed = await webkit.launch().catch(() => undefined);
  if (installed) return { browser: installed, stop: () => {} };
  const port = await freePort();
  const name = `binventory-webkit-${port}`;
  const { version } = (await import('playwright-core/package.json', { with: { type: 'json' } })).default;
  const server = spawn('docker', ['run', '--rm', '--name', name, '--network', 'host', '--volume', `${resolve('node_modules')}:/app/node_modules:ro`,
    '--workdir', '/app', `mcr.microsoft.com/playwright:v${version}-noble`, 'node', 'node_modules/playwright-core/cli.js', 'run-server', '--host', '127.0.0.1', '--port', String(port)],
  { stdio: ['ignore', 'pipe', 'inherit'] });
  const stop = () => void spawn('docker', ['kill', name], { stdio: 'ignore' });
  await new Promise((done, fail) => {
    server.stdout.on('data', (part: Buffer) => part.toString().includes('Listening') && done(null));
    server.once('exit', () => fail(new Error('WebKit is not installed here, and Playwright did not start in Docker')));
  });
  return { browser: await webkit.connect(`ws://127.0.0.1:${port}/`), stop };
}

function save(out: string, sheets: Sheet[], unchanged: string[]) {
  const index = join(out, 'sheets.json');
  if (existsSync(index)) {
    const previous = JSON.parse(readFileSync(index, 'utf8')) as Sheet[];
    for (const { file } of previous) {
      if (dirname(file) === out && file.endsWith('.webp') && !sheets.some((sheet) => sheet.file === file)) rmSync(file, { force: true });
    }
  }
  writeFileSync(index, JSON.stringify(sheets));
  writeFileSync(join(out, 'unchanged.txt'), unchanged.join('\n'));
  for (const sheet of sheets) console.log(sheet.file);
  for (const line of unchanged) console.log('Unchanged: ' + line);
}

async function main(args: string[]) {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: {
      help: { type: 'boolean' }, webkit: { type: 'boolean' }, demo: { type: 'boolean' }, check: { type: 'boolean' },
      base: { type: 'string' }, devices: { type: 'string' }, sizes: { type: 'string' }, crop: { type: 'string' },
      out: { type: 'string' }, pr: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(HELP);
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1) + 's';
  const pr = values.pr ? directive(process.env['PR_BODY'] ?? '') : undefined;
  const base = values.base ?? parting();
  const file = positionals[0]?.endsWith('.mjs') ? positionals[0] : undefined;
  const local = !file && positionals[0]?.startsWith('/') ? positionals[0] : undefined;
  const names = pr?.names ?? positionals.flatMap(split);
  const selected = names.length ? names : affected(changedSince(base));
  const list: List = file ? await import(pathToFileURL(resolve(file)).href) as List
    : local ? { shots: [{ name: 'page', path: local }] }
    : { data, shots: select(tours, selected) };
  const wanted = sizes(pr?.devices ?? values.devices ?? values.sizes);
  const demo = values.demo || pr?.demo || values.check;
  const out = resolve(values.out ?? (file ? join(dirname(resolve(file)), basename(file, '.mjs')) : 'dist/shots'));
  if (!values.check) mkdirSync(out, { recursive: true });
  if (!list.shots.length) {
    console.log('No pages changed. Name a tour or a path to draw it.');
    if (!values.check) save(out, [], []);
    return;
  }
  console.log(list.shots.map(({ name }) => name).join(', '));
  const files = mkdtempSync(join(tmpdir(), 'binventory-shots-'));
  try {
    const after = join(files, 'after');
    const splash = join(files, 'splash');
    const [before] = await Promise.all([
      demo ? undefined : siteOf(base),
      build({ logLevel: 'error', build: { outDir: after } }),
      build({ configFile: 'vite.splash.config.ts', logLevel: 'error', build: { outDir: splash } }),
    ]);
    const app = await startLocal({ env: { DATA_DIR: files }, files, site: after, splash, signedIn: true, thinking: 0 });
    try {
      const call = async (method: string, path: string, body?: unknown) => {
        const headers = { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' };
        const response = await fetch(app.url + path, { method, headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
        return response.json().catch(() => null) as Promise<unknown>;
      };
      const find = async (name: string) => {
        const thing = await app.db.first<{ id: string }>('SELECT id FROM things WHERE name = ?', name);
        if (!thing) throw new Error(`Nothing is called ${name}`);
        return thing.id;
      };
      const input = await list.data?.({ call, find });
      const steps: Step[] = list.shots.map((shot) => ({
        name: shot.name, path: typeof shot.path === 'string' ? shot.path : shot.path(input!), prepare: shot.prepare,
        do: shot.do && ((page) => shot.do!(page, input!)), sizes: wanted ?? shot.sizes, crop: pr?.crop ?? values.crop ?? shot.crop,
      }));
      const own = values.webkit ? await openWebkit() : undefined;
      const browser = own?.browser ?? await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
      try {
        const warnings = new Set<string>();
        const check = async (page: Page, name: string) => {
          const wide = await page.evaluate<number>('document.documentElement.scrollWidth - innerWidth');
          if (wide > 0) warnings.add(`${name}: ${wide} pixels wider than the screen`);
          for (const note of await page.evaluate<string[]>(spacing)) warnings.add(`SPACING ${name}: ${note}`);
        };
        console.log(`Ready at ${elapsed()}`);
        const now = Date.now();
        let previous;
        if (before) {
          app.show(join(before, 'client'), join(before, 'splash'));
          previous = await capture(browser, app.url, steps, check, now, true);
          app.show(after, splash);
          console.log(`Before at ${elapsed()}`);
        }
        const current = await capture(browser, app.url, steps, check, now);
        console.log(`After at ${elapsed()} (${current.size} views)`);
        for (const note of warnings) console.log(note);
        if (!values.check) {
          const { sheets, unchanged } = await compareSteps(out, steps, previous, current);
          save(out, sheets, unchanged);
        }
      } finally {
        await browser.close();
        own?.stop();
      }
    } finally {
      await app.close();
    }
  } finally {
    rmSync(files, { recursive: true, force: true });
    console.log(`Total ${elapsed()}`);
  }
}

await main(process.argv.slice(2));
