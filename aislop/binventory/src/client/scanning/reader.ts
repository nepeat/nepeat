import { explainMissingPart } from '../parts.js';
import type { Picture, Sighting } from './types.js';
import type { Answer, Request } from './worker.js';

interface Waiting {
  resolve: (sightings: Sighting[]) => void;
  reject: (error: Error) => void;
  onTrying?: () => void;
}

const waiting = new Map<number, Waiting>();
let worker: Worker | undefined;
let lastId = 0;

function startWorker(): Worker {
  const started = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const giveUp = async () => {
    if (worker !== started) return;
    worker = undefined;
    started.terminate();
    const unanswered = [...waiting.values()];
    waiting.clear();
    if (unanswered.length === 0) return;
    const problem = await explainMissingPart();
    for (const { reject } of unanswered) reject(problem);
  };
  started.onmessage = ({ data }: MessageEvent<Answer>) => {
    if ('isUnusable' in data) return void giveUp();
    const request = waiting.get(data.id);
    if ('trying' in data) return request?.onTrying?.();
    waiting.delete(data.id);
    if ('problem' in data) request?.reject(new Error(data.problem));
    else request?.resolve(data.sightings);
  };
  started.onerror = giveUp;
  return started;
}

/** Loads the reader early, so that it is ready when the first picture arrives. */
export const prepareReader = (): Worker => (worker ??= startWorker());

/** Reads a picture on this device, away from the main thread. The picture cannot be used afterwards. */
export const readPicture = (picture: Picture, isThorough: boolean) => readFrame(picture, isThorough);

export function readFrame(picture: Picture, isThorough: boolean, onTrying?: () => void, camera?: string): Promise<Sighting[]> {
  const id = ++lastId;
  const request: Request = { id, picture, isThorough, camera };
  prepareReader().postMessage(request, [picture.data.buffer]);
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject, onTrying }));
}
