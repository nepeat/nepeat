import { clearAsin, pieceLabel } from '../../shared/amazon.js';
import { readUbiquiti } from '../../shared/units.js';

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
/** All but the separators, without which the values in a message run into each other. */
const NOT_SEPARATORS = /[\u0000-\u001c\u001f\u007f]/g;
const AIM_PREFIX = /^\][A-Za-z][0-9A-Za-z]/;

/** UPC-A, UPC-E and EAN-13 are one numbering system. Other codes keep every digit. */
type Family = 'retail' | 'other' | 'unknown';

const RETAIL_FORMATS = ['UPCA', 'UPCE', 'EAN13'];

function hasCheckDigit(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, at) => total + Number(digit) * (at % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

/** Writes an 8 digit UPC-E in full, as the 12 digit UPC-A it stands for. */
function expandUpcE(short: string): string | null {
  const [system, a, b, c, d, e, last, check] = [...short] as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const body =
    last <= '2'
      ? `${a}${b}${last}0000${c}${d}${e}`
      : last === '3'
        ? `${a}${b}${c}00000${d}${e}`
        : last === '4'
          ? `${a}${b}${c}${d}00000${e}`
          : `${a}${b}${c}${d}${e}0000${last}`;
  const full = system + body + check;
  return hasCheckDigit(full) ? full : null;
}

/**
 * Gives a code the one form that is stored and looked up: no control
 * characters, and 12 digits for every product number that fits in 12.
 */
export function cleanCode(raw: string, family: Family = 'unknown'): string {
  const recognized = pieceLabel(raw)?.identifier ?? clearAsin(raw) ?? readUbiquiti(raw)?.serialNumber;
  if (recognized) return recognized;
  const text = raw.replace(raw.startsWith('[)>') ? NOT_SEPARATORS : CONTROL_CHARACTERS, '').trim();
  if (family === 'other') return text;
  if (family === 'retail' && /^[01]\d{7}$/.test(text)) return expandUpcE(text) ?? text;
  return /^0\d{12}$/.test(text) && hasCheckDigit(text) ? text.slice(1) : text;
}

export const cleanPictureCode = (text: string, format: string) =>
  cleanCode(text, RETAIL_FORMATS.includes(format) ? 'retail' : 'other');

/** Hardware scanners can put a three character AIM code in front that names the kind of barcode. */
export function cleanScannerCode(raw: string): string {
  const prefix = AIM_PREFIX.exec(raw)?.[0];
  if (!prefix) return cleanCode(raw);
  return cleanCode(raw.slice(prefix.length), prefix === ']E0' ? 'retail' : 'other');
}
