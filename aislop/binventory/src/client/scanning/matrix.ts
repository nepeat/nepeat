import { readBarcodes, type ReaderOptions, type ReadResult } from 'zxing-wasm/reader';
import type { Picture } from './types.js';

export const readWith = (picture: Picture, options: ReaderOptions) =>
  readBarcodes(picture as Parameters<typeof readBarcodes>[0], options);

export function reliable({ isValid, text, format, extra }: ReadResult): boolean {
  if (!isValid || !text.trim()) return false;
  const { UEC } = JSON.parse(extra || '{}') as { UEC?: number };
  return typeof UEC === 'number' && UEC >= (format === 'QRCode' ? 0.15 : 0.25);
}
