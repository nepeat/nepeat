import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    /** The built app, for a page to load. */
    site: string;
    /** The built page that is shown before anybody has signed in. */
    splash: string;
    /** Where the photos are that were drawn already. */
    photos: string;
  }
}

/** Builds the app once for all tests that open a page. */
export default async function buildSite({ vitest }: TestProject) {
  if ('site' in vitest.getProvidedContext()) return;
  const directory = mkdtempSync(join(tmpdir(), 'binventory-site-'));
  const [site, splash] = [join(directory, 'client'), join(directory, 'splash')];
  await Promise.all([
    build({ logLevel: 'error', build: { outDir: site } }),
    build({ configFile: 'vite.splash.config.ts', logLevel: 'error', build: { outDir: splash } }),
  ]);
  vitest.provide('site', site);
  vitest.provide('splash', splash);
  vitest.provide('photos', join(directory, 'photos'));
  return () => rmSync(directory, { recursive: true });
}
