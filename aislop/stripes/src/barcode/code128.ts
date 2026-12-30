/** Code 128. A setting barcode carries FNC3 right after its start. */
const WIDTHS = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232'.split(' ');
const STOP = '2331112';
const START_B = 104;
const FNC3 = 96;
const CODE_C = 99;
const CODE_B = 100;

/** Zebra prints its barcodes in two ways: all in set B, or with set C for runs of digits. Scanners read both the same. */
export type Sets = 'B' | 'C';

/** Symbol values from the start character on, without the check character. */
export function encode128(text: string, setting = false, sets: Sets = 'B'): number[] {
  for (const char of text) {
    if (char < ' ' || char > '~') throw new Error(`Code 128 cannot hold "${char}" here`);
  }
  const values = [START_B, ...(setting ? [FNC3] : [])];
  const inB = (chars: string) => values.push(...[...chars].map(char => char.charCodeAt(0) - 32));
  if (sets === 'B') {
    inB(text);
    return values;
  }
  const parts = text.split(/(\d+)/).filter(Boolean);
  let inC = false;
  const leaveC = () => {
    if (inC) values.push(CODE_B);
    inC = false;
  };
  parts.forEach((part, index) => {
    const least = index === parts.length - 1 && !values.includes(CODE_C) ? 2 : 4;
    if (!/^\d/.test(part) || part.length < least) {
      leaveC();
      inB(part);
      return;
    }
    const odd = part.length % 2;
    if (odd) {
      leaveC();
      inB(part[0]!);
    }
    if (!inC) values.push(CODE_C);
    inC = true;
    for (let at = odd; at < part.length; at += 2) values.push(Number(part.slice(at, at + 2)));
  });
  return values;
}

/** Set C only where it saves at least two symbols. */
export function shortest128(text: string, setting = false): number[] {
  const b = encode128(text, setting);
  const c = encode128(text, setting, 'C');
  return c.length + 1 < b.length ? c : b;
}

export const check128 = (values: number[]) => values.reduce((sum, value, index) => sum + value * Math.max(1, index), 0) % 103;

/** Widths of bars and spaces in modules, starting with a bar. */
export const widths128 = (values: number[]) =>
  [...[...values, check128(values)].map(value => WIDTHS[value]!).join(''), ...STOP].map(Number);
