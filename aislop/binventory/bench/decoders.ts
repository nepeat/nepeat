import { getDefaultScanner, scanImageData } from '@undecaf/zbar-wasm';
import * as rxing from 'rxing-wasm';
import { readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import { readCodes } from '../src/client/scanning/read.js';
import type { Picture } from '../src/client/scanning/types.js';
import { PICTURE, visiblePart } from './cases.js';

export interface Decoder {
  name: string;
  /** Work that the browser's canvas does in the app. It is not timed. */
  prepare: (picture: Picture) => Picture;
  read: (picture: Picture) => Promise<string[]>;
}

const zxing = async (picture: Picture, options: ReaderOptions) =>
  (await readBarcodes(picture as ImageData, options)).filter(({ isValid }) => isValid).map(({ text }) => text);

const FORMATS: ReaderOptions = { formats: ['QRCode', 'DataMatrix', 'Aztec', 'EANUPC', 'Code128', 'Code39'] };

/** Each new pixel is the average of the old pixels it covers. */
function shrink({ data, width: oldWidth, height: oldHeight }: Picture, width: number): Picture {
  const scale = oldWidth / width;
  const height = Math.round(oldHeight / scale);
  const small = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let sy = Math.floor(y * scale); sy < Math.min(oldHeight, (y + 1) * scale); sy++) {
        for (let sx = Math.floor(x * scale); sx < Math.min(oldWidth, (x + 1) * scale); sx++) {
          sum += data[(sy * oldWidth + sx) * 4]!;
          count++;
        }
      }
      const at = (y * width + x) * 4;
      small[at] = small[at + 1] = small[at + 2] = sum / count;
      small[at + 3] = 255;
    }
  }
  return { data: small, width, height };
}

/** Samples the picture along axes that are turned about its centre. */
export function turn({ data, width, height }: Picture, degrees: number): Picture {
  const cos = Math.cos((degrees * Math.PI) / 180);
  const sin = Math.sin((degrees * Math.PI) / 180);
  const stride = width * 4;
  const turned = new Uint8ClampedArray(width * height * 4).fill(128);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = width / 2 + (x - width / 2) * cos - (y - height / 2) * sin;
      const sy = height / 2 + (x - width / 2) * sin + (y - height / 2) * cos;
      if (sx < 0 || sy < 0 || sx >= width - 1 || sy >= height - 1) continue;
      const left = Math.floor(sx);
      const top = Math.floor(sy);
      const from = top * stride + left * 4;
      const upper = data[from]! + (data[from + 4]! - data[from]!) * (sx - left);
      const lower = data[from + stride]! + (data[from + stride + 4]! - data[from + stride]!) * (sx - left);
      const at = (y * width + x) * 4;
      turned[at] = turned[at + 1] = turned[at + 2] = upper + (lower - upper) * (sy - top);
    }
  }
  return { data: turned, width, height };
}

const scanner = await getDefaultScanner();
const hints = new rxing.DecodeHintDictionary();
hints.set_hint(rxing.DecodeHintTypes.TryHarder, 'true');
hints.set_hint(rxing.DecodeHintTypes.PossibleFormats, 'qrcode,datamatrix,aztec,upca,upce,ean13,ean8,code128,code39');

function readWithRxing({ data, width, height }: Picture): string[] {
  const light = new Uint8Array(width * height);
  for (let at = 0; at < light.length; at++) light[at] = data[at * 4]!;
  try {
    return rxing.decode_multi(light, width, height, hints, false).map((result) => result.text());
  } catch {
    return [];
  }
}

export const THIS_MODULE: Decoder = {
  name: 'this module',
  prepare: visiblePart,
  read: async (picture) => (await readCodes(picture)).map(({ code }) => code),
};

export const ZXING: Decoder = { name: 'zxing-wasm alone', prepare: visiblePart, read: (picture) => zxing(picture, FORMATS) };

export const DECODERS: Decoder[] = [
  {
    name: 'before this module',
    prepare: (picture) => shrink(picture, (PICTURE.width * 1280) / PICTURE.height),
    read: (picture) => zxing(picture, { tryHarder: true, maxNumberOfSymbols: 1 }),
  },
  ZXING,
  {
    name: 'zxing-wasm twice, turned 45°',
    prepare: visiblePart,
    read: async (picture) => [...(await zxing(picture, FORMATS)), ...(await zxing(turn(picture, 45), FORMATS))],
  },
  {
    name: 'zbar-wasm',
    prepare: visiblePart,
    read: async (picture) => (await scanImageData(picture as ImageData, scanner)).map((symbol) => symbol.decode()),
  },
  { name: 'rxing-wasm', prepare: visiblePart, read: async (picture) => readWithRxing(picture) },
  THIS_MODULE,
];
