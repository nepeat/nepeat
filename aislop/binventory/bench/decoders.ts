import { readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import { readCodes } from '../src/client/scanning/read.js';
import type { Picture } from '../src/client/scanning/types.js';
import { visiblePart } from './cases.js';

export interface Decoder {
  name: string;
  /** Work that the browser's canvas does in the app. It is not timed. */
  prepare: (picture: Picture) => Picture;
  read: (picture: Picture) => Promise<string[]>;
}

export const FORMATS: ReaderOptions = { formats: ['QRCode', 'DataMatrix', 'Aztec', 'EANUPC', 'Code128', 'Code39'] };

export const zxing = async (picture: Picture, options: ReaderOptions) =>
  (await readBarcodes(picture as Parameters<typeof readBarcodes>[0], options))
    .filter(({ isValid }) => isValid)
    .map(({ text }) => text);

export const THIS_MODULE: Decoder = {
  name: 'this module',
  prepare: visiblePart,
  read: async (picture) => (await readCodes(picture)).map(({ code }) => code),
};

export const ZXING: Decoder = {
  name: 'zxing-wasm alone',
  prepare: visiblePart,
  read: (picture) => zxing(picture, FORMATS),
};
