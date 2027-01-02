import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { run } from '@aislop/frontend/shots/run';
import { build } from 'vite';
import { startLocal } from './local.js';
import { openDirectory } from '../src/server/directory.js';
import { propose } from '../src/server/suggestions.js';
import { sendInvoices } from './invoices.js';
import type { Proposal } from '../src/shared/suggestions.js';
import { areas, pages } from './selection.js';
import { data, tours } from './tours.js';

export { SIZES } from '@aislop/frontend/shots/contact';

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

await run({
  areas, pages, tours, data,
  out: file => file ? join(dirname(resolve(file)), basename(file, '.mjs')) : 'dist/shots',
  help: `  pnpm exec tsx dev/shots.ts bins,food orders.receipt
  pnpm exec tsx dev/shots.ts stow.dates --crop 'dialog[open]'
  pnpm run shots --exercise     exercise every tour without sheets
Both sides use the current server. A list's data({ call, find }) can supply path(data) and do(page, data).`,
  buildBefore(cwd, output) {
    for (const target of ['client', 'splash']) {
      const config = target === 'client' ? 'vite.config.ts' : 'vite.splash.config.ts';
      execFileSync('node_modules/.bin/vite', ['build', '--config', config, '--logLevel', 'error', '--outDir', join(output, target)], { cwd });
    }
  },
  async start(files, list) {
    const site = join(files, 'client');
    const splash = join(files, 'splash');
    await Promise.all([
      build({ logLevel: 'error', build: { outDir: site } }),
      build({ configFile: 'vite.splash.config.ts', logLevel: 'error', build: { outDir: splash } }),
    ]);
    const app = await startLocal({ env: { DATA_DIR: files }, files, site, splash, signedIn: true, secondSignIn: true, thinking: 0 });
    try {
      const call = async (method: string, path: string, body?: unknown) => {
        const headers = { 'x-requested-with': 'XMLHttpRequest', ...(body instanceof FormData
          ? { 'idempotency-key': crypto.randomUUID() } : { 'content-type': 'application/json' }) };
        const response = await fetch(app.url + path, { method, headers, body: body instanceof FormData ? body : JSON.stringify(body) });
        if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
        return response.json().catch(() => null) as Promise<unknown>;
      };
      const find = async (name: string) => {
        const thing = await app.db.first<{ id: string }>('SELECT id FROM things WHERE name = ?', name);
        if (!thing) throw new Error(`Nothing is called ${name}`);
        return thing.id;
      };
      const suggest = async (rows: Proposal[]) => {
        if (list.shots.some(shot => shot.name.startsWith('suggestions.'))) {
          await app.db.transaction(db => propose({ db, userId: 1, now: Date.now() - 300_000 }, rows));
        }
      };
      if (list.shots.some(shot => shot.name.startsWith('invoices.'))) await sendInvoices(app.db, openDirectory(files));
      const input = await list.data?.({ call, find, suggest });
      await call('PUT', '/api/cat/visit', {});
      return {
        url: app.url,
        steps: list.shots.map(shot => ({
          ...shot,
          path: typeof shot.path === 'string' ? shot.path : shot.path(input!),
          do: shot.do && (page => shot.do!(page, input!)),
        })),
        check: page => page.evaluate<string[]>(spacing),
        show: (root = files) => app.show(join(root, 'client'), join(root, 'splash')),
        close: app.close,
      };
    } catch (error) {
      await app.close();
      throw error;
    }
  },
});
