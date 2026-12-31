import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { expect, it } from 'vitest';
import { compareSteps } from '@aislop/frontend/shots/contact';
import { affected, directive, select, sizes } from '@aislop/frontend/shots/selection';
import { bounds, combine } from '@aislop/frontend/shots/shards';
import { options, save } from '@aislop/frontend/shots/shot-options';
import { areas, pages } from '../dev/selection.js';
import { tours } from '../dev/tours.js';

it('maps changed files to areas and covers every step once even for overlapping areas', () => {
  const names = affected(['src/client/toolbox.css', 'src/client/pages/stow.tsx', 'src/client/lot-fields.css', 'test/ship.test.ts'], pages, areas);
  expect(names).toEqual(['bins', 'food']);
  expect(select(tours, names, areas).map(({ name }) => name)).toContain('stow.dates');
  expect(affected(['src/client/styles.css'], pages, areas)).toEqual(['all']);
  expect(affected(['aislop/frontend/ui.tsx'], pages, areas)).toEqual(['all']);
  expect(affected(['src/client/pages/thing.tsx'], pages, areas).sort()).toEqual(['bins', 'things']);
  expect(affected(['dev/shots.ts'], pages, areas)).toEqual([]);
  const steps = select(tours, Object.keys(areas), areas);
  expect(steps).toHaveLength(Object.values(tours).flat().length);
  expect(select(tours, ['labels', 'printer', 'tour:labels'], areas)).toHaveLength(2);
});

it('accepts only named steps and devices in a PR, without treating text as a command or path', () => {
  const request = directive('Example\r\nTours: toolbox, orders.receipt; devices: closed, wide; crop: dialog[open]\r\nMore')!;
  expect(select(tours, request.names, areas).map(({ name }) => name)).toEqual(['toolbox.cases', 'orders.receipt']);
  expect(request.crop).toBe('dialog[open]');
  expect(sizes(request.devices)).toEqual(['closed', 'wide']);
  expect(() => sizes('closed,typo')).toThrow('devices');
  for (const name of ['orders.unknown', 'orders.list.extra', 'constructor', '/tmp/input.mjs']) {
    expect(() => select(tours, [name], areas)).toThrow('Unknown');
  }
  expect(directive('No Tours: statement')).toBeUndefined();
});

it('names and omits identical themes independently, with one full-resolution sheet per changed step', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sheets-'));
  try {
    const canvas = createCanvas(382, 580);
    const before = canvas.encodeSync('png');
    canvas.getContext('2d').fillRect(0, 0, 10, 10);
    const after = canvas.encodeSync('png');
    const original = new Map([['dialog closed light', before], ['dialog closed dark', before]]);
    const changed = new Map(original).set('dialog closed dark', after);
    const { sheets, unchanged } = await compareSteps(dir, [{ name: 'dialog', path: '/', sizes: ['closed'] }], original, changed);
    expect(unchanged).toEqual(['dialog: closed (light)']);
    expect(sheets.map(({ caption }) => caption)).toEqual(['Overview', 'dialog']);
    const image = await loadImage(sheets[1]!.file);
    expect(image.width).toBeGreaterThanOrEqual(2 * 382);
    expect(image.height).toBeLessThan(2 * 580);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('partitions the selected steps once in order, including small and empty selections', () => {
  const steps = select(tours, ['all'], areas);
  for (const length of [0, 1, 2, 7, steps.length]) {
    const selected = steps.slice(0, length);
    const parts = [1, 2, 3, 4].map(i => {
      const { shard } = options(['--shard', `${i}/4`]);
      return selected.slice(...bounds(length, shard));
    });
    expect(parts.flat()).toEqual(selected);
    expect(Math.max(...parts.map(part => part.length))).toBe(Math.ceil(length / 4));
  }
  for (const shard of ['0/4', '4/3', '1/0', '1', '1/4/5']) expect(() => bounds(10, shard)).toThrow('shard');
});

it('collects changed and unchanged views from every part, keeping all overviews before the sheets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'parts-'));
  try {
    const parts = ['a', 'b', 'c'].map(prefix => mkdtempSync(join(dir, prefix)));
    const out = join(dir, 'pictures');
    const png = createCanvas(32, 32).encodeSync('png');
    for (const [i, part] of parts.entries()) {
      const name = `view.${i}`;
      const before = new Map([[`${name} closed light`, png]]);
      const after = new Map(before).set(`${name} closed dark`, png);
      if (i === 1) before.set(`${name} closed dark`, png);
      const { sheets, unchanged } = await compareSteps(part, [{ name, path: '/', sizes: ['closed'] }], before, after);
      save(part, sheets, unchanged);
    }
    combine(out, parts);
    const sheets = JSON.parse(readFileSync(join(out, 'sheets.json'), 'utf8'));
    expect(sheets).toEqual([
      { file: join(out, 'overview-1.webp'), caption: 'Overview' },
      { file: join(out, 'overview-3.webp'), caption: 'Overview' },
      { file: join(out, 'view.0.webp'), caption: 'view.0' },
      { file: join(out, 'view.2.webp'), caption: 'view.2' },
    ]);
    for (const { file } of sheets) expect((await loadImage(file)).width).toBeGreaterThan(0);
    expect(readFileSync(join(out, 'unchanged.txt'), 'utf8')).toBe('view.0: closed (light)\nview.1: closed\nview.2: closed (light)');
    expect(() => combine(join(dir, 'missing'), [...parts, join(dir, 'absent')])).toThrow('ENOENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
