const decoder = new TextDecoder('latin1');

/** By what is in it, as the server does. Some phones do not say what they give. */
async function typeOf(file: File) {
  const head = decoder.decode(await file.slice(0, 1024).arrayBuffer());
  if (head.includes('%PDF-')) return 'application/pdf';
  if (head.startsWith('\u00ff\u00d8\u00ff')) return 'image/jpeg';
  if (head.startsWith('\u2030PNG\r\n')) return 'image/png';
  if (head.startsWith('RIFF') && head.startsWith('WEBP', 8)) return 'image/webp';
  if (/^.{4}ftyp(hei[cxms]|hev[cxms]|mif1|msf1)/s.test(head)) return 'image/heic';
}

/** More than this some phones cannot draw. */
const MOST_POINTS = 16_000_000;

/** Only Safari opens HEIC, and the server does not. */
async function jpegOf(file: File) {
  const picture = new Image();
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    picture.src = url;
    await picture.decode();
    const { naturalWidth: width, naturalHeight: height } = picture;
    const scale = Math.min(1, Math.sqrt(MOST_POINTS / (width * height)));
    canvas.width = Math.floor(width * scale);
    canvas.height = Math.floor(height * scale);
    canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .95));
    if (!blob) throw new Error();
    return new File([blob], `${file.name.replace(/\.hei[cf]$/i, '')}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}

async function check(file: File): Promise<File | string> {
  let type: string | undefined;
  try { type = await typeOf(file); }
  catch { return 'can’t be read'; }
  if (type === 'image/heic') return jpegOf(file).catch(() => 'HEIC doesn’t work here');
  if (!type) return 'not a PDF or photo';
  return type === file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
}

/** Gives each file that can be sent to `take` as soon as it is known, until that says no. Returns what to say about the others. */
export async function intake(files: File[], take: (file: File) => boolean) {
  const reasons = new Map<string, string[]>();
  for (const file of files) {
    const result = await check(file);
    if (typeof result === 'string') reasons.set(result, [...reasons.get(result) ?? [], file.name]);
    else if (!take(result)) break;
  }
  return [...reasons].map(([reason, names]) => `${names.length > 1 ? `${names.length} files` : names[0]}: ${reason}`).join('. ');
}
