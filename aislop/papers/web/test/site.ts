import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    /** Where the built app is. */
    site: string;
  }
}

/** Builds the app once for all tests that open a page. */
export default async function buildSite({ vitest }: TestProject) {
  if ('site' in vitest.getProvidedContext()) return;
  const outDir = await mkdtemp(join(tmpdir(), 'papers-'));
  await build({ logLevel: 'silent', build: { outDir } });
  vitest.provide('site', outDir);
  return () => rm(outDir, { recursive: true });
}
