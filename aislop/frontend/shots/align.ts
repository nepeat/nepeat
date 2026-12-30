import { readFileSync } from 'node:fs';
import type { Page } from 'playwright-core';

export interface Finding {
  kind: string;
  where: string;
  detail: string;
}

const script = readFileSync(new URL('./align-page.js', import.meta.url), 'utf8');

/** Lists what is off by a few pixels on the page as it is now. A finding is a hint to look, not an error. */
export const measure = (page: Page) => page.evaluate<Finding[]>(script);

export function summary(found: { view: string; findings: Finding[] }[]) {
  const all = new Map<string, Finding & { views: string[] }>();
  for (const { view, findings } of found) {
    for (const finding of findings) {
      const key = `${finding.kind}  ${finding.where}`;
      const known = all.get(key);
      if (known) known.views.push(view);
      else all.set(key, { ...finding, views: [view] });
    }
  }
  return [...all.values()]
    .sort((a, b) => a.kind.localeCompare(b.kind) || b.views.length - a.views.length)
    .map(({ kind, where, detail, views }) => `${kind.padEnd(10)} ${where}\n           ${detail}  [${views.length} x, ${views[0]!}]`);
}
