import { encode } from 'uqr';

export const QUIET_MODULES = 4;

/** What the QR code of a label holds. In capitals, so that it takes the fewest squares: 35 characters are the most for 29 x 29 at level H. */
export const labelAddress = (publicUrl: string, code: string) =>
  `${code.endsWith('-example') ? 'https://preview.invalid' : publicUrl}/${code}`.toUpperCase();

/** With the strongest correction, because labels get dirty and scratched. */
export const encodeLabel = (text: string) => encode(text, { ecc: 'H', border: QUIET_MODULES });
