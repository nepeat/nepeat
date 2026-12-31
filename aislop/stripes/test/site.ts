import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { build } from '../dev/site.js';

declare module 'vitest' {
  interface ProvidedContext {
    site: string;
  }
}

export default function setup(project: TestProject) {
  const out = mkdtempSync(join(tmpdir(), 'stripes-'));
  const remove = () => rmSync(out, { recursive: true, force: true });
  try {
    build(out);
    project.provide('site', out);
    return remove;
  } catch (error) {
    remove();
    throw error;
  }
}
