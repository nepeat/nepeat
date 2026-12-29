import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { freePort } from './database.js';
import { startLocal } from './local.js';
import { git, parting } from './master.js';

const HELP = `Pictures of a change, before and after, side by side, with invented data.

  pnpm exec tsx dev/shots.ts <list.mjs> [--out <directory>] [--base <commit>] [--sizes closed,desktop] [--webkit]

The list says what to look at:

  export async function data({ call, find }) {                  // optional: more invented things
    const box = await call('POST', '/api/things', { type: 'bin', name: 'Red box', parent: await find('Garage') });
    return { box };                                             // what the shots below get
  }
  export const shots = [
    { name: 'home', path: '/' },
    { name: 'edit', path: ({ box }) => '/' + box.code, do: async (page) => page.getByRole('button', { name: 'Edit' }).click() },
  ];

find gives the ID of a thing from dev/seed.ts or of one of yours by its name, and call sends to
the API. Each shot opens in every size and both themes, with the pages of the base commit (where
master and the branch parted) and with those of the working tree, both on the server of the
working tree. If "do" fails on the pages before, the picture says that it was not there yet.

A sheet has before and after in light, then in dark. Sizes in which nothing changed get none.
Sheets are listed in sheets.json with a caption. Wide pages and tight gaps near headings, dialogs
and menus get warnings. Scripts or a "do" that failed on the new pages are an error.`;

export const SIZES = { closed: [382, 580], open: [669, 867], side: [951, 585], desktop: [1280, 800] } as const;
type Size = keyof typeof SIZES;
const THEMES = ['light', 'dark'] as const;

interface Shot {
  name: string;
  path: string | ((data: unknown) => string);
  do?: (page: Page, data: unknown) => Promise<unknown>;
  sizes?: Size[];
}
interface List {
  data?: (tools: { call: (method: string, path: string, body?: unknown) => Promise<unknown>; find: (name: string) => Promise<string> }) => Promise<unknown>;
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
  const tree = git('ls-tree', commit, 'src/client', 'src/shared', 'package.json', 'pnpm-lock.yaml', 'vite.config.ts');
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
    execFileSync('node_modules/.bin/vite', ['build', '--logLevel', 'error', '--outDir', own], { cwd: app });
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

async function main(args: string[]): Promise<number> {
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = args[0];
  if (!file || file.startsWith('--')) {
    console.log(HELP);
    return 0;
  }
  const list = (await import(pathToFileURL(resolve(file)).href)) as List;
  const out = resolve(option('--out') ?? join(dirname(resolve(file)), basename(file).replace(/\.\w+$/, '')));
  const base = option('--base') ?? parting();
  const wanted = option('--sizes')?.split(',') as Size[] | undefined;
  const files = mkdtempSync(join(tmpdir(), 'binventory-shots-'));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const [before] = await Promise.all([
    siteOf(base),
    build({ logLevel: 'error', build: { outDir: join(files, 'after') } }),
    build({ configFile: 'vite.splash.config.ts', logLevel: 'error', build: { outDir: join(files, 'splash') } }),
  ]);
  const after = join(files, 'after');
  // Without DATABASE_URL, so that this never touches another database.
  const app = await startLocal({ env: { DATA_DIR: files }, files, site: before, splash: join(files, 'splash'), signedIn: true, thinking: 50 });
  const own = args.includes('--webkit') ? await openWebkit() : undefined;
  const browser = own?.browser ?? (await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' })));
  const problems: string[] = [];
  const tight = new Set<string>();
  const sheets: { file: string; caption: string }[] = [];
  let same = 0;
  try {
    const call = async (method: string, path: string, body?: unknown) => {
      const headers = { 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' };
      const response = await fetch(app.url + path, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.json().catch(() => null) as Promise<unknown>;
    };
    const find = async (name: string) => {
      const thing = await app.db.first<{ id: string }>('SELECT id FROM things WHERE name = ?', name);
      if (!thing) throw new Error(`Nothing is called ${name}`);
      return thing.id;
    };
    const data = await list.data?.({ call, find });

    const views = list.shots.flatMap((shot) => (wanted ?? shot.sizes ?? (Object.keys(SIZES) as Size[])).map((size) => ({ shot, size })));
    const pictures = new Map<string, Buffer | null>();
    const take = async (side: 'before' | 'after') => {
      const waiting = views.flatMap((view) => THEMES.map((theme) => ({ ...view, theme })));
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const { shot, size, theme } = next;
          const [width, height] = SIZES[size];
          const name = `${shot.name} ${size} ${theme}`;
          const context = await browser.newContext({ baseURL: app.url, viewport: { width, height }, colorScheme: theme, hasTouch: size !== 'desktop', reducedMotion: 'reduce' });
          context.setDefaultTimeout(5000);
          const page = await context.newPage();
          if (side === 'after') page.on('pageerror', (error) => problems.push(`${name}: ${error.message}`));
          try {
            await page.goto(typeof shot.path === 'string' ? shot.path : shot.path(data), { waitUntil: 'networkidle' });
            await shot.do?.(page, data);
            await page.evaluate('document.fonts.ready');
            await page.waitForTimeout(150);
            const wide = (await page.evaluate('document.documentElement.scrollWidth - innerWidth')) as number;
            if (side === 'after' && wide > 0) console.log(`${name}: ${wide} pixels wider than the screen`);
            if (side === 'after' && theme === 'light') {
              for (const note of await page.evaluate<string[]>(spacing)) tight.add(`${shot.name} ${size}: ${note}`);
            }
            pictures.set(`${side} ${name}`, await page.screenshot({ animations: 'disabled', caret: 'hide' }));
          } catch (error) {
            pictures.set(`${side} ${name}`, null);
            if (side === 'before') continue;
            const names = (await page.evaluate(`[...document.querySelectorAll('button, a, summary')].filter((e) => e.checkVisibility())
              .map((e) => e.tagName.toLowerCase() + ' "' + (e.ariaLabel || e.innerText).trim().split('\\n')[0].slice(0, 30) + '"')`).catch(() => [])) as string[];
            const line = (error as Error).message.split('\n').filter((text) => /Error|waiting for|strict|resolved/.test(text)).slice(0, 2).join(' ').replace(/\u001b\[\d+m/g, '');
            problems.push(`${shot.name}: ${line}\n  on the page: ${[...new Set(names)].slice(0, 24).join(', ')}`);
          } finally {
            await context.close();
          }
        }
      }));
    };
    await take('before');
    app.show(after);
    await take('after');

    const page = await browser.newPage();
    for (const { shot, size } of views) {
      const pair = THEMES.map((theme) => (['before', 'after'] as const).map((side) => pictures.get(`${side} ${shot.name} ${size} ${theme}`) ?? null));
      if (pair.every(([old, now]) => old && now?.equals(old))) {
        same++;
        continue;
      }
      const [width, height] = SIZES[size];
      const tile = (picture: Buffer | null, label: string) =>
        `<figure><figcaption>${label}</figcaption>${picture ? `<img src="data:image/png;base64,${picture.toString('base64')}">` : `<p>not there</p>`}</figure>`;
      await page.setViewportSize({ width: 4 * width + 80, height: height + 60 });
      await page.setContent(`<style>body{margin:0;padding:16px;display:flex;gap:16px;background:#8a9391;font:14px "DejaVu Sans",sans-serif;width:max-content}
        figure{margin:0}figcaption{margin-bottom:6px;color:#fff}img,p{display:block;margin:0;width:${width}px;height:${height}px}p{display:grid;place-items:center;background:#aab2b0}</style>
        ${pair.map(([old, now], theme) => tile(old!, `before, ${THEMES[theme]}`) + tile(now!, `after, ${THEMES[theme]}`)).join('')}`);
      // WebKit draws the page before it has read the pictures in it.
      await page.evaluate('Promise.all([...document.images].map((image) => image.decode()))');
      const name = `${shot.name}-${size}.png`.replaceAll(' ', '-');
      await page.screenshot({ path: join(out, name), fullPage: true });
      sheets.push({ file: join(out, name), caption: `${shot.name}, ${size} (${width} x ${height})` });
    }
  } finally {
    await browser.close();
    own?.stop();
    await app.close();
    rmSync(files, { recursive: true, force: true });
  }
  writeFileSync(join(out, 'sheets.json'), JSON.stringify(sheets));
  for (const sheet of sheets) console.log(sheet.file);
  if (same) console.log(`${same} sizes look the same as before`);
  for (const note of [...tight].slice(0, 8)) console.log(`SPACING ${note}`);
  for (const problem of [...new Set(problems)].slice(0, 6)) console.log(`PROBLEM ${problem}`);
  return problems.length ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));
