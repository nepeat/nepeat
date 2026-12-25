import type { Picture, Sighting } from './types.js';
import type { Answer, Request } from './worker.js';

interface Waiting {
  resolve: (sightings: Sighting[]) => void;
  reject: (error: Error) => void;
}

const waiting = new Map<number, Waiting>();
let worker: Worker | undefined;
let lastId = 0;

function startWorker(): Worker {
  const started = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  started.onmessage = ({ data }: MessageEvent<Answer>) => {
    const { resolve, reject } = waiting.get(data.id)!;
    waiting.delete(data.id);
    if ('problem' in data) reject(new Error(data.problem));
    else resolve(data.sightings);
  };
  started.onerror = () => {
    for (const { reject } of waiting.values()) reject(new Error('The barcode reader could not be started.'));
    waiting.clear();
    worker = undefined;
  };
  return started;
}

/** Loads the reader early, so that it is ready when the first picture arrives. */
export const prepareReader = (): Worker => (worker ??= startWorker());

/** Reads a picture on this device, away from the main thread. The picture cannot be used afterwards. */
export function readPicture(picture: Picture, isThorough: boolean): Promise<Sighting[]> {
  const id = ++lastId;
  const request: Request = { id, picture, isThorough };
  prepareReader().postMessage(request, [picture.data.buffer]);
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}
