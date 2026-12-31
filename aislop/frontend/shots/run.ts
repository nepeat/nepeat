import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright-core';
import { measure, summary, type Finding } from './align.js';
import { openBrowser } from './browser.js';
import { capture, compareSteps, devices, SIZES, type Step } from './contact.js';
import { changedPages, parting, siteOf } from './git.js';
import { affected, select, type Areas } from './selection.js';
import { bounds } from './shards.js';
import { options, save } from './shot-options.js';

interface Site {
  url: string;
  steps: Step[];
  show: (before?: string) => void;
  check?: (page: Page) => Promise<string[]>;
  close?: () => Promise<void>;
}

interface List<S, D> {
  data?: D;
  shots: (S | Step)[];
}

interface App<S, D> {
  areas: Areas;
  pages: RegExp;
  tours: Record<string, S[]>;
  data?: D;
  out: (file?: string) => string;
  help: string;
  buildBefore: (cwd: string, out: string) => void;
  start: (files: string, list: List<S, D>) => Promise<Site> | Site;
}

function help<S extends { name: string }, D>({ areas, tours, out, help }: App<S, D>) {
  return `Before and after, with invented data. Compares the branch point with this tree.

  pnpm exec tsx dev/shots.ts                 automatic, from changed files
  pnpm exec tsx dev/shots.ts / --demo        local path, after only
  pnpm exec tsx dev/shots.ts all --check     exercise steps without sheets
${help}

Areas (tour:NAME selects the tour alone):
${Object.entries(areas).map(([name, area]) => '  ' + name + ': ' + area.tours.join(', ')).join('\n')}
Steps:
${Object.entries(tours).map(([name, shots]) => '  ' + shots.map(shot => name + '.' + shot.name).join(', ')).join('\n')}
Devices (both themes, all by default; --sizes is an alias for --devices):
${devices.map(size => '  ' + size + ' ' + SIZES[size].join(' x ')).join('\n')}

--base COMMIT    compare with this revision
--out DIRECTORY  save overview and changed sheets here (default ${out()})
--devices LIST   choose devices, e.g. closed,open,desktop
--shard I/N      draw part I of N, keeping each step's comparisons together
--crop SELECTOR  capture a component at actual size
--webkit         use Safari's engine (installed or Docker)
--align          list what is off by a few pixels: edges, middles, heights, padding
--demo           show current pages even without changes, instead of comparing
--check          exercise current pages without writing sheets

PR override: Tours: all; devices: closed,desktop; crop: main
Fields after semicolons are optional. Use "; demo" for current screens only.
A missing step on the old pages is marked. A missing step on the new pages fails.
A list.mjs file can export const shots = [{ name: 'home', path: '/' }];`;
}

export async function run<S extends { name: string }, D>(config: App<S, D>, args = process.argv.slice(2)) {
  const flags = options(args);
  if (flags.help) return console.log(help(config));
  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(1) + 's';
  const first = flags.positionals[0];
  const file = first?.endsWith('.mjs') ? first : undefined;
  const base = flags.base ?? (flags.demo && flags.names.length ? 'HEAD' : parting());
  const names = flags.names.length ? flags.names : affected(changedPages(base), config.pages, config.areas);
  const list: List<S, D> = file ? await import(pathToFileURL(resolve(file)).href)
    : first?.startsWith('/') ? { shots: [{ name: 'page', path: first }] }
    : { data: config.data, shots: select(config.tours, names, config.areas) };
  const out = resolve(flags.out ?? config.out(file));
  if (!flags.check) mkdirSync(out, { recursive: true });
  const [start, end] = bounds(list.shots.length, flags.shard);
  if (start === end) {
    if (!flags.check) save(out, [], []);
    return console.log('No screens changed. Name a tour or a path to draw it.');
  }
  console.log(list.shots.slice(start, end).map(({ name }) => name).join(', '));
  const previous = flags.demo ? undefined : siteOf(base, config.buildBefore);
  const files = mkdtempSync(join(tmpdir(), 'shots-'));
  try {
    const app = await config.start(files, list);
    try {
      const steps = app.steps.slice(start, end).map(step => ({ ...step, sizes: flags.wanted ?? step.sizes, crop: flags.crop ?? step.crop }));
      const warnings = new Set<string>();
      const found: { view: string; findings: Finding[] }[] = [];
      const check = async (page: Page, name: string) => {
        if (flags.align && name.endsWith(' light')) found.push({ view: name.slice(0, -6), findings: await measure(page) });
        const width = await page.evaluate<number>('document.documentElement.scrollWidth - innerWidth');
        if (width > 0) warnings.add(`${name}: ${width} pixels wider than the screen`);
        for (const note of await app.check?.(page) ?? []) warnings.add(`SPACING ${name}: ${note}`);
      };
      const browser = await openBrowser(flags.webkit);
      try {
        console.log(`Ready at ${elapsed()}`);
        const now = Date.now();
        let before;
        if (previous) {
          app.show(previous);
          before = await capture(browser, app.url, steps, check, now, true);
          app.show();
          console.log(`Before at ${elapsed()}`);
        }
        const after = await capture(browser, app.url, steps, check, now);
        console.log(`After at ${elapsed()} (${after.size} views)`);
        for (const note of warnings) console.log(note);
        for (const line of summary(found)) console.log(line);
        if (!flags.check) {
          const { sheets, unchanged } = await compareSteps(out, steps, before, after);
          save(out, sheets, unchanged);
        }
      } finally {
        await browser.close();
      }
    } finally {
      await app.close?.();
    }
  } finally {
    rmSync(files, { recursive: true, force: true });
    console.log(`Total ${elapsed()}`);
  }
}
