import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Sheet } from './contact.js';
import { directive, sizes, split } from './selection.js';

export function options(args: string[]) {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true,
    options: {
      help: { type: 'boolean' }, webkit: { type: 'boolean' }, demo: { type: 'boolean' }, check: { type: 'boolean' },
      base: { type: 'string' }, devices: { type: 'string' }, sizes: { type: 'string' }, crop: { type: 'string' },
      out: { type: 'string' }, shard: { type: 'string' }, pr: { type: 'boolean' }, exercise: { type: 'boolean' }, align: { type: 'boolean' },
    },
  });
  const pr = values.pr ? directive(process.env['PR_BODY'] ?? '') : undefined;
  return {
    ...values, check: values.check || values.exercise, positionals,
    names: pr?.names ?? (values.exercise && !positionals.length ? ['all'] : positionals.flatMap(split)),
    wanted: sizes(pr?.devices ?? values.devices ?? values.sizes),
    crop: pr?.crop ?? values.crop,
    demo: values.demo || pr?.demo || values.check || values.exercise,
  };
}

export function save(out: string, sheets: Sheet[], unchanged: string[]) {
  const index = join(out, 'sheets.json');
  if (existsSync(index)) {
    const previous = JSON.parse(readFileSync(index, 'utf8')) as Sheet[];
    for (const { file } of previous) {
      if (dirname(file) === out && file.endsWith('.webp') && !sheets.some((sheet) => sheet.file === file)) rmSync(file, { force: true });
    }
  }
  writeFileSync(index, JSON.stringify(sheets));
  writeFileSync(join(out, 'unchanged.txt'), unchanged.join('\n'));
  for (const sheet of sheets) console.log(sheet.file);
  for (const line of unchanged) console.log('Unchanged: ' + line);
}
