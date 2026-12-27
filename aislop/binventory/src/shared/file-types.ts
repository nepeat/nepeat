export const WRONG_FILE_TYPE = 'The file type does not match the contents. Choose the original photo or PDF.';

const heif = (head: string) => head.length >= 16 && /^ftyp(heic|heix|heim|heis|mif1)/.test(head.slice(4));
const signatures = new Map<string, (head: string) => boolean>([
  ['image/jpeg', (head) => head.startsWith('\xff\xd8\xff')],
  ['image/png', (head) => head.startsWith('\x89PNG\r\n\x1a\n')],
  ['image/webp', (head) => head.startsWith('RIFF') && /^WEBPVP8[ LX]/.test(head.slice(8))],
  ['image/gif', (head) => /^GIF8[79]a/.test(head)],
  ['image/heic', heif],
  ['image/heif', heif],
  ['application/pdf', (head) => head.startsWith('%PDF-')],
]);

export const isAttachmentType = (type: string) => signatures.has(type);
export const matchesFileType = (type: string, bytes: Uint8Array) =>
  signatures.get(type)?.(String.fromCharCode(...bytes.subarray(0, 16))) ?? false;
