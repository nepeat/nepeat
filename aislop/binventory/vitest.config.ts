import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [preact()],
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    globalSetup: 'test/template.ts',
    // A test only waits this long for something that never happens. A busy computer may need more than a moment.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
