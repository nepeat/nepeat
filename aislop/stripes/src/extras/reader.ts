import { field, type Card } from './reader-card.js';
import { elements, GS } from './reader-gs1.js';
import { checked, parcels, retail } from './reader-numbers.js';
import { homekit, matter } from './reader-setup.js';
import { address, contact, geo, licence, wifi } from './reader-text.js';

export type { Card, Field } from './reader-card.js';

const CONTROLS = ['NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'TAB', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI', 'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US'];
const control = /[\x00-\x1f\x7f]/g;

export const visible = (text: string) => text.replace(control, char => `⟨${CONTROLS[char.charCodeAt(0)] ?? 'DEL'}⟩`);

/** Typed or copied text names FNC1 in one of these ways. */
export const typed = (text: string) => text.replace(/<GS>|\{GS\}|⟨GS⟩|␝|\\x1d/gi, GS);

const GS1_TYPES = new Set([15, 48, 49, 50, 81, 84, 85, 86, 89, 97, 100, 101, 102]);
/** Code types of the retail codes, with the length of the main number. */
const RETAIL: Record<number, 8 | 12 | 13> = { 8: 12, 72: 12, 136: 12, 10: 8, 74: 8, 138: 8, 11: 13, 22: 13, 75: 13, 139: 13 };

function gs1(text: string, codeType?: number): Card | undefined {
  const marked = /^(\]C1|\]d2|\]Q3|\]e0|\x1d)/.exec(text)?.[0] ?? '';
  const body = text.slice(marked.length);
  const sure = marked !== '' || GS1_TYPES.has(codeType ?? 0) || body.includes(GS) || /^\(\d{2,4}\)/.test(body)
    || (/^01\d{14}/.test(body) && checked(body.slice(2, 16))) || (/^00\d{18}$/.test(body) && checked(body.slice(2)));
  const fields = sure ? elements(body) : undefined;
  return fields && { title: 'GS1', fields };
}

function numbers(text: string, codeType?: number): Card[] {
  const length = RETAIL[codeType ?? 0];
  if (length && /^\d+$/.test(text) && text.length >= length) return [retail(text, length)];
  const found = parcels(text);
  if (/^\d+$/.test(text)) {
    const guess = ([8, 12, 13] as const).find(one => text.length === one && checked(text));
    if (guess) found.unshift(retail(text, guess));
    else if (text.length === 14 && checked(text)) found.unshift({ title: 'GTIN-14', fields: [field('GTIN', text), field('Check digit', 'Correct')] });
  }
  return found;
}

/** Every way to read `text`, the most telling first. */
export function read(text: string, codeType?: number): Card[] {
  const trimmed = text.trim();
  const special = licence(text) ?? wifi(trimmed) ?? contact(trimmed) ?? geo(trimmed) ?? matter(trimmed) ?? homekit(trimmed);
  const element = special ? undefined : gs1(text, codeType);
  const cards = special ? [special] : element ? [element] : [...address(trimmed), ...numbers(trimmed, codeType)];
  const controls = text.match(control);
  cards.push({
    title: 'Text',
    secret: cards.some(card => card.secret),
    fields: [
      field('Characters', String([...text].length)),
      ...controls ? [field('Control characters', String(controls.length))] : [],
      field('Content', visible(text), { secret: cards.some(card => card.secret) }),
    ],
  });
  return cards;
}
