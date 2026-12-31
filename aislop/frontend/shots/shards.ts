import { constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Sheet } from './contact.js';

export function bounds(length: number, shard = '1/1'): [number, number] {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  const part = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!Number.isSafeInteger(total) || part > total) throw new Error('Expected --shard I/N with 1 <= I <= N');
  return [Math.ceil((part - 1) * length / total), Math.ceil(part * length / total)];
}

export function combine(out: string, parts: string[]) {
  mkdirSync(out, { recursive: true });
  const overviews: Sheet[] = [];
  const sheets: Sheet[] = [];
  const unchanged: string[] = [];
  for (const [i, part] of parts.entries()) {
    const index = JSON.parse(readFileSync(join(part, 'sheets.json'), 'utf8')) as Sheet[];
    for (const { file, caption } of index) {
      const source = basename(file);
      const overview = source === 'overview.webp';
      const target = join(out, overview ? `overview-${i + 1}.webp` : source);
      copyFileSync(join(part, source), target, constants.COPYFILE_EXCL);
      (overview ? overviews : sheets).push({ file: target, caption });
    }
    const same = readFileSync(join(part, 'unchanged.txt'), 'utf8');
    if (same) unchanged.push(same);
  }
  writeFileSync(join(out, 'sheets.json'), JSON.stringify([...overviews, ...sheets]));
  writeFileSync(join(out, 'unchanged.txt'), unchanged.join('\n'));
}

if (import.meta.main) combine(process.argv[2]!, process.argv.slice(3));
