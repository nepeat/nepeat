import { availableParallelism } from 'node:os';
import { browserProjects } from '@aislop/frontend/test/projects';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';
import LongestFirst from './test/order.js';

const BROWSER = 'test/**/*-browser.test.ts';

export default defineConfig({
  plugins: [preact()],
  test: {
    setupFiles: ['test/first-household.ts'],
    sequence: { sequencer: LongestFirst },
    // More than processors, because the tests often wait for a page.
    maxWorkers: Math.ceil(availableParallelism() * 1.25),
    // A test only waits this long for something that never happens. A busy computer may need more than a moment.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    expect: { poll: { timeout: 10_000 } },
    projects: [
      {
        extends: true,
        test: { name: 'server', include: ['test/**/*.test.{ts,tsx}'], exclude: [BROWSER], globalSetup: 'test/template.ts' },
      },
      ...browserProjects(BROWSER, ['test/template.ts', 'test/site.ts']),
    ],
  },
});
