import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { prepareZXingModule } from 'zxing-wasm/reader';
import { readCodes } from './read.js';
import type { Picture, Sighting } from './types.js';

export interface Request {
  id: number;
  picture: Picture;
  isThorough: boolean;
}

export type Answer = { id: number } & ({ sightings: Sighting[] } | { problem: string });

void prepareZXingModule({ overrides: { locateFile: () => wasmUrl }, fireImmediately: true });

const answer = (message: Answer) => postMessage(message);

addEventListener('message', async ({ data: { id, picture, isThorough } }: MessageEvent<Request>) => {
  try {
    answer({ id, sightings: await readCodes(picture, isThorough) });
  } catch (error) {
    answer({ id, problem: String(error) });
  }
});
