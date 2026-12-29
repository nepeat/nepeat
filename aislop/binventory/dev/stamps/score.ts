/**
 * How the app answers for a folder of test photos: sure and right, uncertain, nothing, or sure and wrong, which must never be.
 *
 * Usage: tsx dev/stamps/score.ts FOLDER IMAGE [--only TEXT] [--list] [--keep FOLDER]
 * FOLDER holds the photos and key.jsonl from gather/tests.py, IMAGE is a Docker image with the package reader.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseOutput } from '../../src/server/package-reader.js';

const [folder, image, ...options] = process.argv.slice(2);
if (!folder || !image) throw new Error('Usage: score.ts FOLDER IMAGE [--only TEXT] [--list]');
const only = options.includes('--only') ? options[options.indexOf('--only') + 1]! : '';
const key = readFileSync(path.join(folder, 'key.jsonl'), 'utf8').trim().split('\n')
  .map((line) => JSON.parse(line) as { file: string; days: string[]; view: string; kind: string; print: string | null })
  .filter((photo) => JSON.stringify(photo).includes(only));

// With --keep it goes on where an earlier run stopped. The .time file is empty until a photo is done.
const keep = options.includes('--keep') ? path.resolve(options[options.indexOf('--keep') + 1]!) : null;
const out = keep ?? mkdtempSync(path.join(tmpdir(), 'score-'));
if (keep) mkdirSync(keep, { recursive: true });
const left = key.filter((photo) => !statSync(path.join(out, photo.file + '.time'), { throwIfNoEntry: false })?.size);
const command = 'cd /in && xargs -P 8 -I{} sh -c \'/usr/bin/time -f "%U %S %M" -o "/out/$1.time" package-reader < "$1" > "/out/$1.txt" 2>/dev/null || echo "$1" >> /out/failed; true\' _ {}';
execFileSync('docker', ['run', '--rm', '-i', '--network', 'none', '--user', String(process.getuid!()), '-e', 'OMP_THREAD_LIMIT=1', '-v', path.resolve(folder) + ':/in:ro', '-v', out + ':/out',
  image, 'sh', '-c', command], { input: left.map((photo) => photo.file).join('\n') + '\n', stdio: ['pipe', 'inherit', 'inherit'] });

const results = ['sure, right', 'read, asks which', 'sure, WRONG', 'uncertain, right first', 'uncertain, right later', 'uncertain, not right', 'nothing'] as const;
const count = new Map<string, Map<string, number>>();
const seconds: number[] = [], memory: number[] = [];
for (const photo of key) {
  const text = readFileSync(path.join(out, photo.file + '.txt'), 'utf8');
  const time = readFileSync(path.join(out, photo.file + '.time'), 'utf8').trim().split('\n').at(-1)!.split(' ').map(Number);
  seconds.push(time[0]! + time[1]!);
  memory.push(time[2]! / 1024);
  const dates = (parseOutput(text)?.extras ?? []).filter((extra) => extra.crop);
  const values = dates.map((extra) => extra.value.split(':')[1]!);
  // Only the best-by date counts, a day as a day and a month as a month.
  const place = values.findIndex((value) => photo.days.includes(value));
  const isSure = dates[0]?.origin?.startsWith('Read here') ?? false;
  const result: (typeof results)[number] = !dates.length ? 'nothing' : isSure ? (place < 0 ? 'sure, WRONG' : values.length > 1 ? 'read, asks which' : 'sure, right') : place === 0 ? 'uncertain, right first' : place > 0 ? 'uncertain, right later' : 'uncertain, not right';
  for (const group of ['all', photo.view, photo.kind, photo.print ?? '?']) {
    if (!count.has(group)) count.set(group, new Map());
    count.get(group)!.set(result, (count.get(group)!.get(result) ?? 0) + 1);
  }
  if (options.includes('--list') || result === 'sure, WRONG') console.log(photo.file, photo.days.join(' or ') || 'none', '|', result, '|', values.join(' or '));
}
if (existsSync(path.join(out, 'failed'))) console.log('stopped early:', readFileSync(path.join(out, 'failed'), 'utf8').trim().split('\n').join(' '));
if (!keep) rmSync(out, { recursive: true });
for (const [group, numbers] of count) {
  const sum = [...numbers.values()].reduce((a, b) => a + b);
  console.log(group.padEnd(14), String(sum).padStart(5), ...results.map((result) => (numbers.get(result) ?? 0) + ' ' + result + ' |'));
}
const mean = seconds.reduce((a, b) => a + b, 0) / seconds.length;
console.log('seconds: mean ' + mean.toFixed(2) + ', most ' + Math.max(...seconds).toFixed(2) + '; memory: most ' + Math.max(...memory).toFixed(0) + ' MiB');
