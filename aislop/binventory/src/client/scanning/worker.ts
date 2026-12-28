import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { prepareZXingModule } from 'zxing-wasm/reader';
import { readCodes } from './read.js';
import type { Picture, Sighting } from './types.js';

export interface Request {
  id: number;
  picture: Picture;
  isThorough: boolean;
}

export type Answer = { isUnusable: true } | ({ id: number } & ({ sightings: Sighting[] } | { problem: string } | { trying: true }));

const answer = (message: Answer) => postMessage(message);

prepareZXingModule({ overrides: { locateFile: () => wasmUrl }, fireImmediately: true }).catch(() => answer({ isUnusable: true }));

addEventListener('message', ({ data: { id, picture, isThorough } }: MessageEvent<Request>) => {
  let announced = false;
  readCodes(picture, isThorough, () => {
    if (!announced) answer({ id, trying: true });
    announced = true;
  })
    .then((sightings) => answer({ id, sightings }))
    .catch((error: unknown) => answer({ id, problem: String(error) }));
});
