import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';
import LongestFirst from './test/order.js';

const browser = 'test/**/*-browser.test.ts';
/** Each file that opens a browser is cut into this many slices, which run at the same time or on several computers. */
const slices = Number(process.env['TEST_SLICES'] ?? 3);

export default defineConfig({
  plugins: [preact()],
  test: {
    sequence: { sequencer: LongestFirst },
    // A test only waits this long for something that never happens. A busy computer may need more than a moment.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    expect: { poll: { timeout: 10_000 } },
    projects: [
      {
        extends: true,
        test: { name: 'server', include: ['test/**/*.test.{ts,tsx}'], exclude: [browser], globalSetup: 'test/template.ts' },
      },
      ...Array.from({ length: slices }, (_, number) => ({
        extends: true as const,
        test: {
          name: `browser ${number + 1}/${slices}`,
          include: [browser],
          globalSetup: ['test/template.ts', 'test/site.ts'],
          runner: 'test/slice.ts',
          provide: { slice: { number, of: slices } },
          isolate: false,
        },
      })),
    ],
  },
});
