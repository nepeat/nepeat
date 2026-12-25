import type { LabelCode } from '../shared/labels.js';
import { nearestCentre } from './scanning/aim.js';
import { openPhoto } from './scanning/pictures.js';
import { readPicture } from './scanning/reader.js';
import type { Picture, Sighting } from './scanning/types.js';

/** Small codes need a large picture. Glare and blur can be easier to read in a small one. */
const SIZES = [3000, 2000];
/** Marks the separators of a structured label, which its readers need. */
const SEPARATOR = /[\u001c-\u001e]/;

/** Reads the code nearest the centre of a photo. The photo stays on this device. */
export async function decode(photo: Blob): Promise<string | null> {
  const picture = await openPhoto(photo);
  const { width, height } = picture;
  return nearestCentre(await readPicture(picture, true), width, height)?.code ?? null;
}

function toLabelCode({ code, raw, format, outline }: Sighting, { width, height }: Omit<Picture, 'data'>): LabelCode {
  const across = outline.map(([x]) => Math.min(1, Math.max(0, x / width)));
  const down = outline.map(([, y]) => Math.min(1, Math.max(0, y / height)));
  const [x, y] = [Math.min(...across), Math.min(...down)];
  return {
    text: SEPARATOR.test(raw) ? raw : code,
    format,
    box: { x, y, width: Math.max(...across) - x, height: Math.max(...down) - y },
  };
}

/** Reads every code in photos of one thing. A code that is there more than once is reported once. */
export async function decodeAll(photos: Blob[]): Promise<LabelCode[]> {
  const found = new Map<string, LabelCode>();
  for (const photo of photos) {
    for (const size of SIZES) {
      const picture = await openPhoto(photo, size);
      const { width, height } = picture;
      for (const sighting of await readPicture(picture, true)) {
        const code = toLabelCode(sighting, { width, height });
        const key = `${code.format} ${code.text}`;
        if (code.text && !found.has(key)) found.set(key, code);
      }
    }
  }
  return [...found.values()];
}
