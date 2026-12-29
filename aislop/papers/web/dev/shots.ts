import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '@aislop/frontend/shots/run';
import { areas, pages, tours } from './tours.js';

function build(cwd: string) {
  execFileSync('node_modules/.bin/tsx', ['dev/demo.ts'], { cwd });
  return join(cwd, '.data/papers.html');
}

if (process.argv[2] === '--exercise' || process.argv[2]?.endsWith('.html')) {
  await import('./exercise.js');
} else {
  await run({
    areas, pages, tours,
    out: () => '.data/shots',
    help: `  pnpm run shots browse receipt.hotel
  pnpm run shots reader.page --devices closed,desktop --crop '.paper'
  pnpm run shots --exercise     offline and HTTP checks after pnpm run demo
  pnpm run shots design.html    also compare the design to the offline demo`,
    buildBefore(cwd, output) {
      copyFileSync(build(cwd), join(output, 'papers.html'));
    },
    start(_files, list) {
      const current = readFileSync(build(process.cwd()));
      let html = current;
      return {
        url: 'https://papers.invalid',
        show: root => { html = root ? readFileSync(join(root, 'papers.html')) : current; },
        steps: list.shots.map(step => ({
          ...step,
          async prepare(page) {
            await page.route(/^https?:/, route => route.request().isNavigationRequest()
              ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) : route.abort());
            await step.prepare?.(page);
          },
          async do(page) {
            await page.locator(step.path === '/' ? '.today' : '#app > *').first().waitFor();
            await step.do?.(page);
            await page.evaluate(async () => {
              await document.fonts.ready;
              await Promise.all([...document.images].filter(img => {
                const r = img.getBoundingClientRect();
                return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
              }).map(img => img.decode()));
            });
          },
        })),
      };
    },
  });
}
