import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { describePackages } from '../dev/licenses.js';

it('has the license of the repository, which the build of the image cannot reach', () => {
  expect(readFileSync('LICENSE', 'utf8')).toBe(readFileSync('../../LICENSE', 'utf8'));
});

it('lists each package once with its license and text, and stops at one without', () => {
  const list = describePackages(['node_modules/hono', 'node_modules/hono', 'node_modules/@fontsource/barlow-semi-condensed']);
  expect(list.match(/^## hono /gm)).toHaveLength(1);
  expect(list).toMatch(/^\| hono [\d.]+ \| MIT \| https:/m);
  expect(list).toMatch(/SIL OPEN FONT LICENSE/i);

  const folder = mkdtempSync(join(tmpdir(), 'binventory-license-'));
  try {
    writeFileSync(join(folder, 'package.json'), '{"name":"unknown","version":"1.0.0"}');
    expect(() => describePackages([folder])).toThrow('unknown does not say what its license is');
  } finally {
    rmSync(folder, { recursive: true });
  }
});
