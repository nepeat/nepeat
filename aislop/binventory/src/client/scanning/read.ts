import { readBarcodes, type ReaderOptions, type ReadResult } from 'zxing-wasm/reader';
import { completeCode } from '../../shared/codes.js';
import { cleanPictureCode } from './codes.js';
import { straightenPole } from './pole.js';
import { findStripes, straighten } from './stripes.js';
import type { Picture, Point, Sighting } from './types.js';

const MATRIX: ReaderOptions = {
  formats: ['QRCode', 'DataMatrix', 'Aztec'],
  textMode: 'Plain',
  tryInvert: false,
  downscaleFactor: 2,
  returnErrors: true,
};
const POLE: ReaderOptions = {
  formats: ['QRCode'], textMode: 'Plain', tryDownscale: false, tryInvert: false, maxNumberOfSymbols: 1,
};
const LINEAR: ReaderOptions = {
  formats: ['EANUPC', 'Code128', 'Code39'],
  textMode: 'Plain',
  tryRotate: false,
  tryDownscale: false,
};
const WHOLE_LINEAR: ReaderOptions = { formats: LINEAR.formats!, textMode: 'Plain' };
const MOST_STRIPES = 6;

const toSighting = ({ text, format, position, contentType }: ReadResult, locate = (point: Point) => point): Sighting => ({
  code: cleanPictureCode(text, format),
  raw: text,
  ...(contentType === 'GS1' && { gs1: true }),
  format,
  outline: [position.topLeft, position.topRight, position.bottomRight, position.bottomLeft].map(({ x, y }) =>
    locate([x, y]),
  ),
});

/** ZXing takes any object with these three fields, but its types ask for a browser's ImageData. */
const readWith = (picture: Picture, options: ReaderOptions) =>
  readBarcodes(picture as Parameters<typeof readBarcodes>[0], options);
const valid = ({ isValid, text }: ReadResult) => isValid && text.trim();

/**
 * Finds every code in a picture. ZXing reads linear codes only along the rows
 * and columns of a picture, so those are found and straightened first. A photo
 * is read thoroughly: no area is skipped, and linear codes are also looked for in
 * the whole picture, because each way finds codes on a crowded label that the
 * other misses.
 */
export async function readCodes(picture: Picture, isThorough = false): Promise<Sighting[]> {
  const fromCentre = ({ middle: [x, y] }: { middle: Point }) =>
    Math.hypot(x - picture.width / 2, y - picture.height / 2);
  const stripes = findStripes(picture).sort((a, b) => fromCentre(a) - fromCentre(b));
  const sightings: Sighting[] = [];
  for (const area of isThorough ? stripes : stripes.slice(0, MOST_STRIPES)) {
    const offsets = [0];
    if (isThorough && area.length > 1.5 * area.depth) {
      if (area.length > 1000) offsets.push(-Math.PI / 36, Math.PI / 36);
      offsets.push(-Math.PI / 18, Math.PI / 18);
    }
    for (const offset of offsets) {
      const strip = straighten(picture, { ...area, angle: area.angle + offset });
      const results = (await readWith(strip.picture, LINEAR)).filter(valid);
      for (const result of results) sightings.push(toSighting(result, strip.locate));
      if (results.length) break;
    }
  }
  const matrix = await readWith(picture, { ...MATRIX, tryInvert: isThorough });
  for (const result of matrix.filter(valid)) sightings.push(toSighting(result));
  if (isThorough) {
    for (const result of (await readWith(picture, WHOLE_LINEAR)).filter(valid)) sightings.push(toSighting(result));
  }
  if (!sightings.length && matrix.some(({ format, isValid }) => format === 'QRCode' && !isValid)) {
    for (const strip of straightenPole(picture)) {
      const result = (await readWith(strip.picture, POLE)).find(valid);
      if (result && /^https?:\/\//i.test(result.text) && completeCode(result.text)) {
        sightings.push(toSighting(result, strip.locate));
        break;
      }
    }
  }
  return sightings;
}
