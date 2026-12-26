const LONGEST_SIDE = 2000;

export async function redrawPhoto(file: File, longestSide = LONGEST_SIDE): Promise<{ photo: Blob; shrunk: boolean } | null> {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) return null;
  const scale = Math.min(1, longestSide / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const photo = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  canvas.width = 0;
  return photo && { photo, shrunk: scale < 1 };
}

export async function shrinkPhoto(file: File): Promise<Blob> {
  const redrawn = file.type.startsWith('image/') ? await redrawPhoto(file) : null;
  return redrawn && (redrawn.photo.size < file.size || redrawn.shrunk) ? redrawn.photo : file;
}
