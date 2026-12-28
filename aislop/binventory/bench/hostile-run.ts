import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { prepareZXingModule as prepareReader } from 'zxing-wasm/reader';
import { prepareZXingModule as prepareWriter, writeBarcode } from 'zxing-wasm/writer';
import { readCodes } from '../src/client/scanning/read.js';
import type { Sighting } from '../src/client/scanning/types.js';
import { CONDITIONS, FORMATS, corrupt, hostile } from './hostile.js';

const wasm = (path: string) => new Uint8Array(readFileSync(createRequire(import.meta.url).resolve(path))).buffer;
prepareWriter({ overrides: { wasmBinary: wasm('zxing-wasm/writer/zxing_writer.wasm') } });
await prepareReader({ overrides: { wasmBinary: wasm('zxing-wasm/reader/zxing_reader.wasm') }, fireImmediately: true });

const count = Number(process.argv[2] ?? 4);
const first = Number(process.argv[3] ?? 100);
const path = process.argv[4];
const before = path && path !== '-' ? (await import(pathToFileURL(path).href) as typeof import('../src/client/scanning/read.js')).readCodes : undefined;
const isMatrix = ({ format }: Sighting) => /QRCode|DataMatrix|Aztec/.test(format);

async function stress() {
  const text = `CASE-${first}`;
  const symbols = await Promise.all(FORMATS.map(async (format) =>
    (await writeBarcode(text, { format, addQuietZones: false, scale: 1, options: format === 'DataMatrix' ? 'forceSquare' : '' })).symbol));
  for (const damage of [false, true]) {
    let right = 0;
    let wrong = 0;
    let linear = 0;
    let fitting = 0;
    for (let n = first; n < first + count; n++) {
      const picture = corrupt(symbols[n % symbols.length]!, n, damage);
      let tried = false;
      const results = await readCodes(picture, true, () => { tried = true; });
      if (tried) fitting++;
      for (const result of results) {
        if (!isMatrix(result)) linear++;
        else if (damage && result.raw === text && result.format === FORMATS[n % 3]) right++;
        else {
          console.log({ first, n, tried, format: FORMATS[n % 3], raw: result.raw, read: result.format });
          wrong++;
        }
      }
    }
    console.log({ damage, count, right, wrong, linear, fitting });
    if (wrong || linear) process.exitCode = 1;
  }
}

async function compare() {
  for (const reader of before ? [before, readCodes] : [readCodes]) {
    let wrong = 0;
    const times: number[] = [];
    const totals = [0, 0, 0];
    for (const condition of CONDITIONS) {
      const hits = [0, 0, 0];
      for (const [i, format] of FORMATS.entries()) {
        for (let seed = first; seed < first + count; seed++) {
          const { picture, expected } = await hostile(format, condition, seed);
          const start = performance.now();
          const results = await reader(picture, true);
          times.push(performance.now() - start);
          if (results.some((r) => r.raw === expected && r.format === format)) {
            hits[i]!++;
            totals[i]!++;
          }
          wrong += results.filter((r) => r.raw !== expected || r.format !== format).length;
        }
      }
      console.log(condition.padEnd(22), hits.join(' '));
    }
    times.sort((a, b) => a - b);
    console.log({ totals, wrong, frames: times.length, ms: [0.5, 0.95].map((q) => times[Math.floor(q * times.length)]!.toFixed(1)) });
  }
}

if (process.argv.includes('--stress')) await stress();
else await compare();
