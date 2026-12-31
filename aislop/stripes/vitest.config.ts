import { defineConfig } from 'vitest/config';

const browser = 'test/**/*browser.test.ts';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/**/*.test.ts'], exclude: [browser] } },
      { extends: true, test: { name: 'browser', include: [browser], globalSetup: 'test/site.ts' } },
    ],
  },
});
