import { SIGNATURE } from '../protocol/code-types.js';
import type { Picture, Scan } from '../protocol/types.js';

const FORMATS: Record<number, Picture['format']> = { 1: 'jpeg', 3: 'bmp', 4: 'tiff' };
const HEADER = 6;

export interface Signature {
  format: Picture['format'];
  /** The pattern type of the box, 2 to 9. */
  type: number;
  data: Uint8Array;
}

/** The data of a signature scan: format, type, length (4, big-endian), then the file. */
export function parseSignature(data: Uint8Array): Signature {
  if (data.length < HEADER) throw new Error('Broken signature scan');
  const format = FORMATS[data[0]!];
  if (!format) throw new Error(`Unknown signature picture format ${data[0]}`);
  const size = new DataView(data.buffer, data.byteOffset).getUint32(2);
  if (size < 1 || size > data.length - HEADER) throw new Error(`Signature picture is cut off: ${data.length - HEADER} of ${size} bytes`);
  return { format, type: data[1]!, data: data.slice(HEADER, HEADER + size) };
}

export function signaturePicture({ at, codeType, data }: Scan): Picture | undefined {
  if (codeType !== SIGNATURE) return undefined;
  const signature = parseSignature(data);
  return { at, mode: 'image', format: signature.format, header: data.slice(0, HEADER), data: signature.data };
}
