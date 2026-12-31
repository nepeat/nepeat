import { browserProjects } from '@aislop/frontend/test/projects';
import { defineConfig } from 'vitest/config';

const BROWSER = 'test/**/*-browser.test.ts';

export default defineConfig({
  test: {
    testTimeout: 30_000,
    projects: [
      { extends: true, test: { name: 'pure', include: ['test/**/*.test.ts'], exclude: [BROWSER] } },
      ...browserProjects(BROWSER, ['test/site.ts']),
    ],
  },
});
