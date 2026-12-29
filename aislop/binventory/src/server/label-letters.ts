import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isEastern } from '../shared/letters.js';
import { fail } from './context.js';

const resolve = createRequire(import.meta.url).resolve;

type Script = 'jp' | 'sc' | 'tc';
/** The same character looks different in Japan, China and Taiwan. The others only help out with what the first one lacks. */
const ORDER: Record<Script, readonly Script[]> = { jp: ['jp', 'sc', 'tc'], sc: ['sc', 'tc', 'jp'], tc: ['tc', 'sc', 'jp'] };

interface Part {
  file: string;
  ranges: (readonly [from: number, to: number])[];
}

const once = <K, V>(read: (key: K) => V) => {
  const known = new Map<K, V>();
  return (key: K) => {
    if (!known.has(key)) known.set(key, read(key));
    return known.get(key)!;
  };
};

/** The font comes in about a hundred files, and its style sheet says which characters each has. */
const partsOf = once((script: Script): Part[] => {
  const folder = `@fontsource-variable/noto-sans-${script}`;
  const sheet = readFileSync(resolve(`${folder}/index.css`), 'utf8');
  return Array.from(sheet.matchAll(/files\/([\w-]+\.woff2)[^}]*unicode-range: ([^;}]+)/g), ([, file, ranges]) => ({
    file: resolve(`${folder}/files/${file}`),
    ranges: ranges!.split(',').map((range) => {
      const [from, to = from] = range.trim().slice(2).split('-').map((code) => parseInt(code, 16));
      return [from!, to!];
    }),
  }));
});

const partWith = (script: Script, letter: string) => {
  const code = letter.codePointAt(0)!;
  return partsOf(script).find(({ ranges }) => ranges.some(([from, to]) => code >= from && code <= to))?.file;
};

/** What the character sets from before Unicode had, by the first of the two bytes of a character. */
const SETS = {
  simplified: ['gbk', [0xb0, 0xf7]],
  japanese: ['euc-jp', [0xb0, 0xcf]],
  traditional: ['big5', [0xa4, 0xf9]],
} as const;
const lettersIn = once((set: keyof typeof SETS) => {
  const [encoding, [first, last]] = SETS[set];
  const bytes: number[] = [];
  for (let lead = first; lead <= last; lead++) {
    for (let trail = 0x40; trail <= 0xfe; trail++) {
      if (trail >= 0xa1 || (set === 'traditional' && trail <= 0x7e)) bytes.push(lead, trail);
    }
  }
  return new Set(new TextDecoder(encoding).decode(new Uint8Array(bytes)));
});

/**
 * Kana is Japanese. A name without it is simplified Chinese if it can be, then Japanese if all of it is in daily use there,
 * such as 東京 and 電気, and then traditional Chinese, such as 電腦.
 */
export function scriptOf(text: string): Script {
  if (/[ぁ-ゖァ-ヺｦ-ﾝ]/.test(text)) return 'jp';
  const letters = text.match(/\p{Script=Han}/gu) ?? [];
  const isAll = (set: keyof typeof SETS) => letters.every((letter) => lettersIn(set).has(letter));
  if (isAll('simplified')) return 'sc';
  if (isAll('japanese')) return 'jp';
  return isAll('traditional') ? 'tc' : 'sc';
}

export interface Letters {
  /** The files that have them, each with the name under which the picture asks for it. */
  parts: { data: Buffer; family: string }[];
  /** Whether there is something else in the text that no font here has, such as Korean or an emoji. */
  isIncomplete: boolean;
}

/** What a label needs besides its own fonts. Only a text with Japanese or Chinese in it needs anything. */
export async function lettersFor(text: string): Promise<Letters> {
  if (!isEastern(text)) return { parts: [], isIncomplete: false };
  const [first, ...others] = ORDER[scriptOf(text)];
  const files = new Map<string, string>();
  const missing: string[] = [];
  for (const letter of new Set(text.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, ''))) {
    const own = partWith(first!, letter);
    const file = own ?? others.map((script) => partWith(script, letter)).find(Boolean);
    if (file) files.set(file, own ? 'Label letters' : 'More label letters');
    else missing.push(letter);
  }
  const unknown = missing.filter(isEastern);
  if (unknown.length > 0) throw fail(400, `No label font has ${unknown.join(' ')}`);
  const parts = await Promise.all([...files].map(async ([file, family]) => ({ data: await readFile(file), family })));
  return { parts, isIncomplete: missing.length > 0 };
}
