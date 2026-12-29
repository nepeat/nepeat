import { withTrueType } from '../shared/file-types.js';

const LONGEST_SIDE = 2000;

export const openRackImage = (file: Blob) => createImageBitmap(file).catch(() =>
  createImageBitmap(file, { resizeWidth: 4032, resizeQuality: 'high' }));

export async function redrawPhoto(file: File, longestSide = LONGEST_SIDE, open = (file: Blob) => createImageBitmap(file)): Promise<{ photo: Blob; shrunk: boolean } | null> {
  const image = await open(file).catch(() => null);
  if (!image) return null;
  const scale = Math.min(1, longestSide / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const pen = canvas.getContext('2d')!;
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  // WebKit opens a photo that ends early, and then draws nothing.
  if (!pen.getImageData(0, 0, 1, 1).data[3] && !pen.getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean)) {
    throw new Error(`${file.name} is empty or incomplete. Choose it again.`);
  }
  // A JPEG has nothing see-through, and would be black there.
  pen.globalCompositeOperation = 'destination-over';
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  const photo = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  canvas.width = 0;
  return photo && { photo, shrunk: scale < 1 };
}

export async function shrinkPhoto(chosen: File): Promise<Blob> {
  const file = await withTrueType(chosen);
  const redrawn = file.type.startsWith('image/') ? await redrawPhoto(file) : null;
  return redrawn && (redrawn.photo.size < file.size || redrawn.shrunk) ? redrawn.photo : file;
}
