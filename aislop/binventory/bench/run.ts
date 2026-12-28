import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus } from 'node:os';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { prepareZXingModule } from 'zxing-wasm/reader';
import type { Picture } from '../src/client/scanning/types.js';
import { buildCases, type Case } from './cases.js';
import { THIS_MODULE, ZXING, type Decoder } from './decoders.js';
import { createScorer, describeResults } from './suite.js';

const REPEATS = Number(process.argv[2] || 5);
const FIRST = Number(process.argv[3] || 100);

const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm'));
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });

const workers = Array.from(
  { length: Math.max(1, Math.floor(cpus().length / 2)) },
  () => new Worker(new URL('./render.ts', import.meta.url)),
);

async function draw(worker: Worker, test: Case): Promise<Picture> {
  worker.postMessage(test);
  const [picture] = (await once(worker, 'message')) as [Picture];
  return picture;
}

async function readers(): Promise<Decoder[]> {
  const path = process.argv[4];
  if (path) {
    const { readCodes } = await import(pathToFileURL(path).href) as typeof import('../src/client/scanning/read.js');
    const thorough = process.argv.includes('--thorough');
    const current = await import('../src/client/scanning/read.js');
    return [
      { ...THIS_MODULE, name: 'before', read: async (picture) => (await readCodes(picture, thorough)).map(({ code }) => code) },
      { ...THIS_MODULE, read: async (picture) => (await current.readCodes(picture, thorough)).map(({ code }) => code) },
    ];
  }
  const { ALTERNATIVES } = await import('./alternatives.js');
  const [before, ...others] = ALTERNATIVES;
  return [before!, ZXING, ...others, THIS_MODULE];
}
const decoders = await readers();
const cases = buildCases(REPEATS, FIRST);
const { results, add } = createScorer(decoders);
const warmUp = createScorer(decoders);
for (let start = 0; start < cases.length; start += workers.length) {
  const batch = cases.slice(start, start + workers.length);
  const pictures = await Promise.all(batch.map((test, at) => draw(workers[at]!, test)));
  if (start === 0) for (const [at, test] of batch.entries()) await warmUp.add(test, pictures[at]!);
  for (const [at, test] of batch.entries()) await add(test, pictures[at]!);
  process.stderr.write(`\r${start + batch.length} of ${cases.length} pictures`);
}
await Promise.all(workers.map((worker) => worker.terminate()));

console.log(`\n${cpus()[0]!.model}, Node ${process.version}, ${cases.length} pictures\n`);
console.log(describeResults(results, cases));
for (const { name, misreads } of results)
  if (misreads.length > 0) console.log(`\n${name}, wrong codes:\n- ${misreads.join('\n- ')}`);
