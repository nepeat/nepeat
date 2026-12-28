import { globSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';
import LongestFirst from './test/order.js';

const BROWSER = 'test/**/*-browser.test.ts';
/** Set when each slice of the browser tests has a computer of its own, which takes a part of every file. */
const computers = process.env['TEST_SLICES'];
const slices = Number(computers ?? 2);
/** What is cut into slices. On one computer only long files are, because each slice needs its own processes. */
const long = globSync(BROWSER).filter((file) => computers || statSync(file).size > 13_000);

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
      ...Array.from({ length: slices }, (_, number) => ({
        extends: true as const,
        test: {
          name: `browser ${number + 1}/${slices}`,
          include: number === 0 ? [BROWSER] : long,
          globalSetup: ['test/template.ts', 'test/site.ts'],
          runner: 'test/slice.ts',
          provide: { slice: { number, of: slices, long } },
          isolate: false,
        },
      })),
    ],
  },
});
