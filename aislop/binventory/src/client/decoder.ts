import { nearestCentre } from './scanning/aim.js';
import { openPhoto } from './scanning/pictures.js';
import { readPicture } from './scanning/reader.js';

/** Reads the code nearest the centre of a photo. The photo stays on this device. */
export async function decode(photo: Blob): Promise<string | null> {
  const picture = await openPhoto(photo);
  const { width, height } = picture;
  return nearestCentre(await readPicture(picture, true), width, height)?.code ?? null;
}
