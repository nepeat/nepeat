import type { Reading } from './read.js';

export { arrange } from './arrange.js';
export { homography } from './homography.js';

export async function readRack(file: Blob, signal: AbortSignal, progress: (fraction: number) => void): Promise<Reading> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  try {
    return await new Promise<Reading>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort);
      worker.onerror = () => reject(new Error('Could not start the label reader.'));
      worker.onmessage = ({ data }: MessageEvent<number | Reading | { problem: string }>) => {
        if (typeof data === 'number') progress(data);
        else if ('problem' in data) reject(new Error(data.problem));
        else resolve(data);
      };
      progress(0);
      worker.postMessage(file);
    });
  } finally {
    signal.removeEventListener('abort', abort!);
    worker.terminate();
  }
}
