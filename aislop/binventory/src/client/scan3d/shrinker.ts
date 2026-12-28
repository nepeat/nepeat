import type { Answer, Opened, Posed, Request, Tip } from './worker.js';

export interface Shrinker {
  open: (file: Blob) => Promise<Opened>;
  /** Makes a scan that stands upright and is as high as this, in meters. */
  pose: (pose: { height: number; tip?: Tip }) => Promise<Posed>;
  close: () => void;
}

/** Reads and shrinks one scan beside the page. It takes one request at a time, and closing it gives all memory back. */
export function openShrinker(onStep: (text: string) => void): Shrinker {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const send = (request: Request) => new Promise<Extract<Answer, { opened: Opened } | { posed: Posed }>>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      if ('step' in data) onStep(data.step);
      else if ('error' in data) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onerror = () => reject(new Error('This scan could not be read. It may be too large for this device.'));
    worker.postMessage(request);
  });
  return {
    open: async (file) => (await send({ file }) as { opened: Opened }).opened,
    pose: async (pose) => (await send(pose) as { posed: Posed }).posed,
    close: () => worker.terminate(),
  };
}
