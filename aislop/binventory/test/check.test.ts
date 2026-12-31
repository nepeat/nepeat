import { existsSync, globSync } from 'node:fs';
import { expect, it } from 'vitest';
import { browserTests, prChecks } from '../dev/selection.js';

it('checks all matching areas and the changed tests even when they belong to another page', () => {
  const changed = ['src/client/pages/thing.tsx', 'test/cat-browser.test.ts', 'test/client/slots.test.tsx'];
  const plan = prChecks(changed)!;
  const browser = plan.browser.split(' ');
  expect(browser).toContain('test/shelves-browser.test.ts');
  expect(browser).toContain('test/item-actions-browser.test.ts');
  expect(browser).toContain('test/cat-browser.test.ts');
  expect(new Set(browser).size).toBe(browser.length);
  expect(plan.server).toContain('test/client/slots.test.tsx');
  expect(plan.server).toContain('src/client/pages/thing.tsx');
  expect(plan.server).not.toContain('cat-browser');
  expect(plan.lint).toBe(changed.join(' '));
});

it('keeps both PostgreSQL shards populated and runs every slice of a selected browser file', () => {
  const plan = prChecks(['src/client/pages/household.css'])!;
  expect(plan.server.split(' ').filter((file) => file.endsWith('.test.ts'))).toHaveLength(2);
  expect(plan.lint).toBe('');
  expect(plan.browser).toContain('test/households-browser.test.ts');
  expect(plan.slices).toEqual(['1/4', '2/4', '3/4', '4/4']);
  const food = prChecks(['src/client/pages/dates.tsx'])!;
  expect(food.browser).toContain('test/dates-browser.test.ts');
  expect(food.slices).toEqual(['1/7', '2/7', '3/7', '4/7', '5/7', '6/7', '7/7']);
  expect(prChecks(['src/client/take-or-stow.tsx'])?.browser).toContain('test/search-results-browser.test.ts');
  expect(prChecks(['test/moves.test.ts'])?.browser).toBe('none');
});

it('maps only to real browser tests', () => {
  const files = globSync('src/**/*').flatMap((file) => browserTests([file]) ?? []);
  expect([...new Set(files)].filter((file) => !existsSync(file))).toEqual([]);
});

it('checks drawer sketches in search as well as on the bin', () => {
  expect(browserTests(['src/client/bin-sketches.tsx'])).toEqual([
    'test/drawers-browser.test.ts', 'test/slots-browser.test.ts', 'test/search-results-browser.test.ts',
  ]);
});

it('directs shipping changes to their tests, but keeps the full fallback for the selector', () => {
  const plan = prChecks(['dev/ship.ts', 'test/ship.test.ts']);
  expect(plan?.browser).toBe('none');
  expect(plan?.server).toContain('test/ship.test.ts');
  expect(prChecks(['dev/selection.ts'])).toBeUndefined();
});

it('falls back to the full suite for unknown, shared, build and harness changes, even beside a known page', () => {
  expect(prChecks([])).toBeUndefined();
  for (const file of [
    'src/client/styles.css', 'src/shared/types.ts', 'src/server/app.ts', 'src/client/pages/unknown.tsx',
    'aislop/frontend/src/base.css', 'migrations/sqlite/0001.sql', 'vitest.config.ts', 'test/site.ts',
    'Dockerfile', 'package.json', 'test/a file.test.ts', 'test/a\nb.test.ts',
  ]) {
    expect(prChecks([file, 'src/client/pages/dates.tsx']), file).toBeUndefined();
  }
});
