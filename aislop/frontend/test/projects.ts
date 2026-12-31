import { globSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

declare module 'vitest' {
  interface ProvidedContext {
    /** Which tests of each long file run here: every `of`-th one, beginning with number `number`. */
    slice: { number: number; of: number; long: string[] };
  }
}

/** Set when each slice of the browser tests has a computer of its own, which takes a part of every file. */
const computers = process.env['TEST_SLICES'];

/** The projects of the tests that open a page, "browser 1/2" and so on. `globalSetup` builds the app once for all of them. */
export function browserProjects(files: string, globalSetup: string[]) {
  const slices = Number(computers ?? 2);
  // On one computer only long files are cut, because each slice needs its own processes.
  const long = globSync(files).filter((file) => computers || statSync(file).size > 13_000);
  return Array.from({ length: slices }, (_, number) => ({
    extends: true as const,
    test: {
      name: `browser ${number + 1}/${slices}`,
      include: number === 0 ? [files] : long,
      globalSetup,
      runner: fileURLToPath(new URL('./slice.ts', import.meta.url)),
      provide: { slice: { number, of: slices, long } },
      isolate: false,
    },
  }));
}
