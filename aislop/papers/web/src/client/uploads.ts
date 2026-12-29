import { uploadBytes } from './api.js';

const target = 30_000_000;
export const pdf = (file: File) => file.type === 'application/pdf' || (!file.type && /\.pdf$/i.test(file.name));

export function uploadParts(files: File[], starts: number[]) {
  const breaks = new Set(starts);
  const parts: { files: File[]; starts: number[] }[] = [];
  let from = 0;
  for (let end = 1; end <= files.length; end++) {
    if (end < files.length && !pdf(files[end - 1]!) && !pdf(files[end]!) && !breaks.has(end + 1)) continue;
    const paper = files.slice(from, end);
    const previous = parts.at(-1);
    if (previous && uploadBytes([...previous.files, ...paper]) <= target) {
      if (breaks.has(from + 1)) previous.starts.push(previous.files.length + 1);
      previous.files.push(...paper);
    } else parts.push({ files: paper, starts: [] });
    from = end;
  }
  return parts;
}

/** What is sent at once of a long page. Its photos stay as they are, because the server joins them. */
export function longParts(files: File[]) {
  const parts: File[][] = [];
  for (const file of files) {
    const last = parts.at(-1);
    if (last && uploadBytes([...last, file]) <= target) last.push(file);
    else parts.push([file]);
  }
  return parts;
}

async function smaller(file: File, fraction: number, quality: number) {
  const canvas = document.createElement('canvas');
  const photo = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const floor = 3000 / Math.max(photo.width, photo.height);
    const canvasLimit = 16_000_000 / (photo.width * photo.height);
    const scale = Math.min(1, Math.max(floor, Math.sqrt(Math.min(fraction, canvasLimit))));
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error();
    return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: blob.type });
  } finally {
    photo.close();
    canvas.width = canvas.height = 0;
  }
}

export async function fitPaper(files: File[]) {
  const bytes = uploadBytes(files);
  if (bytes <= target || pdf(files[0]!)) return files;
  const pages = files.slice();
  const largest = [...files.keys()].sort((a, b) => files[b]!.size - files[a]!.size);
  for (const [fraction, quality] of [[target / bytes, .94], [0, .85], [0, .72]] as const) {
    for (const i of largest) {
      const file = files[i]!;
      const page = await smaller(file, fraction, quality)
        .catch(() => { throw new Error('A photo could not be resized. Choose a JPEG or PNG instead.'); });
      if (page.size < pages[i]!.size) pages[i] = page;
      if (uploadBytes(pages) <= target) return pages;
    }
  }
  throw new Error('This letter is still over 30 MB. Check the letter breaks or choose smaller photos.');
}
