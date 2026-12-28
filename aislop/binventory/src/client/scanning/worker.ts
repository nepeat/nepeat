import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { prepareZXingModule } from 'zxing-wasm/reader';
import { readCodes } from './read.js';
import type { FrameHistory } from './stack.js';
import type { Picture, Sighting } from './types.js';

export interface Request {
  id: number;
  picture: Picture;
  isThorough: boolean;
  camera?: string;
}

export type Answer = { isUnusable: true } | ({ id: number } & ({ sightings: Sighting[] } | { problem: string } | { trying: true }));

const answer = (message: Answer) => postMessage(message);

prepareZXingModule({ overrides: { locateFile: () => wasmUrl }, fireImmediately: true }).catch(() => answer({ isUnusable: true }));

let session: { camera: string; frames: FrameHistory } | undefined;
let expires: ReturnType<typeof setTimeout> | undefined;

addEventListener('message', ({ data: { id, picture, isThorough, camera } }: MessageEvent<Request>) => {
  if (camera && isThorough) {
    if (session?.camera !== camera) session = { camera, frames: [] };
    clearTimeout(expires);
    expires = setTimeout(() => { session = undefined; }, 1500);
  }
  let announced = false;
  readCodes(picture, isThorough, () => {
    if (!announced) answer({ id, trying: true });
    announced = true;
  }, camera === session?.camera ? session?.frames : undefined)
    .then((sightings) => answer({ id, sightings }))
    .catch((error: unknown) => answer({ id, problem: String(error) }));
});
