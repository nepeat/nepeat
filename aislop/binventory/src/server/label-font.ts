import { FIRST, requireHousehold } from './households.js';
import type { FileStore } from './storage.js';

/** Kept with the private files and never in the repository or the image, because its license does not allow that. */
const KEY = 'fonts/label.woff2';
const LARGEST = 2 * 1024 * 1024;

export async function saveLabelFont(store: FileStore, font: Uint8Array<ArrayBuffer>): Promise<void> {
  if (new TextDecoder().decode(font.subarray(0, 4)) !== 'wOF2') throw new Error('That is not a WOFF2 file');
  if (font.length > LARGEST) throw new Error('A label font can be at most 2 MB');
  await store.put(KEY, { body: new Blob([font]).stream(), size: font.length });
}

export const removeLabelFont = (store: FileStore) => store.delete(KEY);

/** The file belongs to the first household, so only its labels are drawn with it. */
export async function readLabelFont(store: FileStore): Promise<Response | null> {
  if (requireHousehold() !== FIRST) return null;
  const font = await store.get(KEY);
  return (
    font &&
    new Response(font.body, {
      headers: {
        'content-type': 'font/woff2',
        'content-length': String(font.size),
        'cache-control': 'private, max-age=3600',
      },
    })
  );
}
