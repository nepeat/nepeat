import type { Reading } from './read.js';

export { arrange } from './arrange.js';
export { homography } from './homography.js';

export async function readRack(file: Blob, signal: AbortSignal, progress: (fraction: number, reading: Reading) => void): Promise<Reading> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  try {
    return await new Promise<Reading>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort);
      worker.onerror = () => reject(new Error('Could not start the label reader.'));
      worker.onmessage = ({ data }: MessageEvent<{ fraction: number; reading: Reading } | Reading | { problem: string }>) => {
        if ('fraction' in data) progress(data.fraction, data.reading);
        else if ('problem' in data) reject(new Error(data.problem));
        else resolve(data);
      };
      worker.postMessage(file);
    });
  } finally {
    signal.removeEventListener('abort', abort!);
    worker.terminate();
  }
}
