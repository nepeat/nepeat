/** The built app in a browser, with no server: every request is answered from the build. */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';

export const SITE = 'https://stripes.invalid';

export function build(out: string, cwd = process.cwd(), config = 'vite.config.ts', page = 'index') {
  execFileSync('node_modules/.bin/vite', ['build', '--config', config, '--logLevel', 'error', '--outDir', out], { cwd, stdio: 'inherit', env: { ...process.env, PAGE: page } });
}

export async function serve(page: Page, root: () => string) {
  await page.route(/^https?:/, route => {
    const { origin, pathname } = new URL(route.request().url());
    const file = join(root(), pathname === '/' ? 'index.html' : pathname);
    return origin === SITE && existsSync(file) ? route.fulfill({ path: file }) : route.abort();
  });
}

export const bench = (page: Page) => page.getByRole('complementary', { name: 'Simulated scanner' });

/** Small screens start with the simulated scanner folded away. */
export async function onBench(page: Page, ...buttons: string[]) {
  const fold = page.getByRole('button', { name: 'Simulated', exact: true });
  await fold.or(bench(page)).first().waitFor();
  const folded = await fold.isVisible();
  if (folded) await fold.click();
  for (const name of buttons) await bench(page).getByRole('button', { name, exact: true }).click();
  if (folded) await bench(page).getByRole('button', { name: 'Fold' }).click();
}
