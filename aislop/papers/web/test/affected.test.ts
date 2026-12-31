import { expect, it } from 'vitest';
import { affected } from '../dev/affected.js';

const files = ['viewer', 'text', 'redaction', 'admin', 'notice'].map(name => `test/${name}-browser.test.ts`);

it('unites affected pages, keeps changed tests and runs no pages for a pure test', () => {
  expect(affected(['src/client/viewer.tsx', 'src/client/text-view.tsx', files[3]!], files)).toEqual(files.slice(0, 4));
  expect(affected(['test/arrange.test.ts'], files)).toEqual([]);
});

it('falls back to every browser test for unknown, shared or missing inputs', () => {
  for (const path of ['src/client/new.tsx', 'src/client/app.tsx', 'aislop/frontend/src/dialog.ts', 'test/gone-browser.test.ts',
    'src/client/arrange.tsx', 'test/browser.ts', 'package.json']) {
    expect(affected(['src/client/admin.tsx', path], files)).toEqual(files);
  }
  expect(affected([], files)).toEqual(files);
});
