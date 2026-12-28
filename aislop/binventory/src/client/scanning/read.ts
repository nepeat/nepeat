import type { ReaderOptions, ReadResult } from 'zxing-wasm/reader';
import { completeCode } from '../../shared/codes.js';
import { cleanPictureCode } from './codes.js';
import { readWith, reliable } from './matrix.js';
import { straightenPole } from './pole.js';
import type { FrameHistory } from './stack.js';
import { analyseEdges, straighten } from './stripes.js';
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

let recovery: typeof import('./recover.js') | undefined;
const loadRecovery = () => import('./recover.js').then((part) => (recovery = part), () => undefined);

const toSighting = ({ text, format, position, contentType }: ReadResult, locate = (point: Point) => point): Sighting => ({
  code: cleanPictureCode(text, format),
  raw: text,
  ...(contentType === 'GS1' && { gs1: true }),
  format,
  outline: [position.topLeft, position.topRight, position.bottomRight, position.bottomLeft].map(({ x, y }) =>
    locate([x, y]),
  ),
});

const valid = ({ isValid, text }: ReadResult) => isValid && text.trim();

/**
 * Finds every code in a picture. ZXing reads linear codes only along the rows
 * and columns of a picture, so those are found and straightened first. A photo
 * is read thoroughly: no area is skipped, and linear codes are also looked for in
 * the whole picture, because each way finds codes on a crowded label that the
 * other misses.
 */
export async function readCodes(picture: Picture, isThorough = false, onTrying?: () => void, history?: FrameHistory): Promise<Sighting[]> {
  const fromCentre = ({ middle: [x, y] }: { middle: Point }) =>
    Math.hypot(x - picture.width / 2, y - picture.height / 2);
  const { stripes, matrixCentre } = analyseEdges(picture);
  stripes.sort((a, b) => fromCentre(a) - fromCentre(b));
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
  for (const result of matrix.filter(reliable)) sightings.push(toSighting(result));
  if (isThorough) {
    for (const result of (await readWith(picture, WHOLE_LINEAR)).filter(valid)) sightings.push(toSighting(result));
  }
  if (!sightings.length && matrix.some(({ format }) => format === 'QRCode')) {
    for (const strip of straightenPole(picture)) {
      const result = (await readWith(strip.picture, POLE)).find(valid);
      if (result && /^https?:\/\//i.test(result.text) && completeCode(result.text)) {
        sightings.push(toSighting(result, strip.locate));
        break;
      }
    }
  }
  if (isThorough && !sightings.length) {
    const hint = matrix.find((r) => (r.format === 'QRCode' || r.format === 'Aztec') && r.symbol.width >= 15);
    const centre = matrixCentre();
    if (history && !centre && !hint) history.length = 0;
    if (hint || centre) {
      const loading = recovery ?? loadRecovery();
      // The camera goes on with the next picture instead of waiting for the network.
      const fallback = history ? recovery : await loading;
      const hit = await fallback?.recover(picture, hint, centre, onTrying, history);
      if (hit) sightings.push(toSighting(hit.result, hit.locate));
    }
  }
  if (history && sightings.length) history.length = 0;
  return sightings;
}
