import { readBarcodes, type ReaderOptions, type ReadResult } from 'zxing-wasm/reader';
import type { Picture } from './types.js';

export const readWith = (picture: Picture, options: ReaderOptions) =>
  readBarcodes(picture as Parameters<typeof readBarcodes>[0], options);

/** The standard keeps some check words of these back to notice a misread. ZXing uses them up as well. */
const SMALLEST_QR = ['1L', '1M', '2L'];

export function reliable({ isValid, text, format, extra }: ReadResult): boolean {
  if (!isValid || !text.trim()) return false;
  const { UEC, Version, ECLevel } = JSON.parse(extra || '{}') as { UEC?: number; Version?: string; ECLevel?: string };
  const spare = format !== 'QRCode' ? 0.25 : SMALLEST_QR.includes(`${Version}${ECLevel}`) ? 0.15 : 0;
  return typeof UEC === 'number' && UEC >= spare;
}
