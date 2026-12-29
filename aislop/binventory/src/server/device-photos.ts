import { Worker } from 'node:worker_threads';
import { canReadPrint, readPixels, type Page, type readMarkings } from './unifi.js';

async function prepare(photo: Buffer, signal: AbortSignal) {
  const source = import.meta.url.endsWith('.ts');
  const worker = new Worker(new URL(`./unifi-worker.${source ? 'ts' : 'js'}`, import.meta.url), {
    workerData: photo, execArgv: source ? ['--import', 'tsx'] : [],
  });
  const { promise, resolve } = Promise.withResolvers<Page | undefined>();
  const stop = () => resolve(undefined);
  signal.addEventListener('abort', stop, { once: true });
  worker.once('message', ({ width, height, pixels }: Page) => resolve({ width, height, pixels: Buffer.from(pixels.buffer) }));
  worker.once('error', stop);
  worker.once('exit', stop);
  try {
    return await promise;
  } finally {
    signal.removeEventListener('abort', stop);
    if (signal.aborted) await worker.terminate();
  }
}

let active = 0;

export async function readDevice(photos: Buffer[], signal: AbortSignal, serial?: string) {
  if (!canReadPrint || active >= 2) return;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
  let result: ReturnType<typeof readMarkings>;
  active++;
  try {
    for (const photo of photos) {
      if (limit.aborted) break;
      if (photo.length < 1024) continue;
      const page = await prepare(photo, limit);
      if (!page || limit.aborted) continue;
      const print = await readPixels(page, limit, serial);
      if (!print) continue;
      result = { ...result, ...print };
      if (result.model && result.serialNumber) break;
    }
    return result;
  } finally {
    active--;
  }
}
