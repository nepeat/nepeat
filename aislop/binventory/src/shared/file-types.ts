export const WRONG_FILE_TYPE = 'The file type does not match the contents. Choose the original photo or PDF.';

const heif = (head: string) => head.length >= 16 && /^ftyp(heic|heix|heim|heis|mif1)/.test(head.slice(4));
const signatures = new Map<string, (head: string) => boolean>([
  ['image/jpeg', (head) => head.startsWith('\xff\xd8\xff')],
  ['image/png', (head) => head.startsWith('\x89PNG\r\n\x1a\n')],
  ['image/webp', (head) => head.startsWith('RIFF') && /^WEBPVP8[ LX]/.test(head.slice(8))],
  ['image/gif', (head) => /^GIF8[79]a/.test(head)],
  ['image/heic', heif],
  ['image/heif', heif],
  // Some programs leave an empty line or a byte order mark in front.
  ['application/pdf', (head) => /^(\xef\xbb\xbf)?[\s\0]*%PDF-/.test(head)],
]);
const HEAD_BYTES = 1024;
const headOf = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, HEAD_BYTES));

export const isAttachmentType = (type: string) => signatures.has(type);
export const matchesFileType = (type: string, bytes: Uint8Array) =>
  signatures.get(type)?.(headOf(bytes)) ?? false;

/** Goes by what is in a file, because its name can say another type. */
export async function withTrueType(file: File): Promise<File> {
  const bytes = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (matchesFileType(file.type, bytes)) return file;
  const type = [...signatures.keys()].find((each) => matchesFileType(each, bytes));
  if (type) return new File([file], file.name, { type });
  if (isAttachmentType(file.type)) throw new Error(WRONG_FILE_TYPE);
  return file;
}
