import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';
import { prepareZXingModule } from 'zxing-wasm/writer';
import { pictureOf, type Case } from './cases.js';

const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });

parentPort!.on('message', async (test: Case) => {
  const picture = await pictureOf(test);
  parentPort!.postMessage(picture, [picture.data.buffer]);
});
