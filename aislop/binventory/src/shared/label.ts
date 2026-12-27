import { encode } from 'uqr';

export const SMALLEST_MODULE_MM = 0.375;
export const QUIET_MODULES = 4;
const CODE_SHARE = 0.9;

/** What the QR code of a label holds. In capitals, so that it takes the fewest squares: 35 characters are the most for 29 x 29 at level H. */
export const labelAddress = (publicUrl: string, code: string) => `${publicUrl}/${code}`.toUpperCase();

export function layOut(width: number, height: number) {
  const tall = width < height * 1.3;
  const unit = tall ? Math.min(width / 1.3, height / 2) : Math.min(height, width / 2);
  return { tall, unit, codeSize: unit * CODE_SHARE };
}

export function encodeLabel(text: string, codeSize: number, isPlace: boolean) {
  const levels = isPlace ? (['H'] as const) : (['H', 'Q', 'M'] as const);
  const candidates = levels.map((level) => {
    const { data, size, version } = encode(text, { ecc: level, border: QUIET_MODULES });
    return { level, version, data, size, moduleSize: codeSize / size };
  });
  return candidates.find(({ moduleSize }) => moduleSize >= SMALLEST_MODULE_MM) ?? candidates.at(-1)!;
}
