import { field, type Card } from './reader-card.js';

/** The GS1 check digit of the digits without it. */
export function mod10(digits: string): number {
  const sum = [...digits].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 1 : 3), 0);
  return (10 - sum % 10) % 10;
}

export const checked = (digits: string) => mod10(digits.slice(0, -1)) === Number(digits.at(-1));

export const verdict = (ok: boolean, expected: string | number) =>
  field('Check digit', ok ? 'Correct' : `Wrong, expected ${expected}`, { bad: !ok });

export function isbn10(isbn13: string): string {
  const body = isbn13.slice(3, 12);
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (10 - index), 0);
  const check = (11 - sum % 11) % 11;
  return body + (check === 10 ? 'X' : check);
}

export function issn(ean13: string): string {
  const body = ean13.slice(3, 10);
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (8 - index), 0);
  const check = (11 - sum % 11) % 11;
  return `${body.slice(0, 4)}-${body.slice(4)}${check === 10 ? 'X' : check}`;
}

const CURRENCIES: Record<string, string> = { '0': 'GBP', '1': 'GBP', '3': 'AUD', '4': 'NZD', '5': 'USD', '6': 'CAD' };

function addOn(digits: string, book: boolean): string {
  if (!book || digits.length !== 5 || !CURRENCIES[digits[0]!] || digits.startsWith('9')) return digits;
  return `${digits} (${(Number(digits.slice(1)) / 100).toFixed(2)} ${CURRENCIES[digits[0]!]})`;
}

/** EAN-13, UPC-A and EAN-8, with a supplement of 2 or 5 digits. `length` is that of the main number. */
export function retail(digits: string, length: 8 | 12 | 13): Card {
  const code = digits.slice(0, length);
  const supplement = digits.slice(length);
  const ok = checked(code);
  const ean = length === 12 ? `0${code}` : code;
  const fields = [];
  let title = length === 8 ? 'EAN-8' : length === 12 ? 'UPC-A' : 'EAN-13';
  if (length === 12) fields.push(field('As EAN-13', ean));
  fields.push(field('As GTIN-14', code.padStart(14, '0')), verdict(ok, mod10(code.slice(0, -1))));
  let book = false;
  if (length === 13 && ok) {
    if (code.startsWith('9790')) title = 'ISMN';
    else if (code.startsWith('978') || code.startsWith('979')) {
      title = 'ISBN';
      book = true;
      fields.unshift(field('ISBN-13', code));
      if (code.startsWith('978')) fields.splice(1, 0, field('ISBN-10', isbn10(code)));
    } else if (code.startsWith('977')) {
      title = 'ISSN';
      fields.unshift(field('ISSN', issn(code)), field('Variant', code.slice(10, 12)));
    }
  }
  if (supplement) fields.push(field('Add-on', addOn(supplement, book)));
  return { title, fields };
}

function upsCheck(body: string): number {
  const sum = [...body].reduce((total, char, index) => {
    const value = /\d/.test(char) ? Number(char) : (char.charCodeAt(0) - 63) % 10;
    return total + value * (index % 2 ? 2 : 1);
  }, 0);
  return (10 - sum % 10) % 10;
}

function fedexExpressCheck(body: string): number {
  return [...body].reverse().reduce((total, digit, index) => total + Number(digit) * [1, 3, 7][index % 3]!, 0) % 11 % 10;
}

const parcel = (title: string, number: string, expected: number, more: Card['fields'] = []): Card =>
  ({ title, fields: [field('Tracking number', number), ...more, verdict(expected === Number(number.at(-1)), expected)] });

/** Parcel numbers. Plain digit numbers are only offered when their check digit fits. */
export function parcels(text: string): Card[] {
  const code = text.replaceAll(' ', '').toUpperCase();
  if (/^1Z[0-9A-Z]{15}\d$/.test(code)) {
    return [parcel('UPS parcel', code, upsCheck(code.slice(2, -1)), [field('Shipper', code.slice(2, 8)), field('Service', code.slice(8, 10))])];
  }
  if (!/^\d+$/.test(code)) return [];
  const body = code.slice(0, -1);
  const fits: [number, string, (body: string) => number][] = [
    [10, 'DHL Express parcel', digits => Number(digits) % 7],
    [12, 'FedEx Express parcel', fedexExpressCheck],
    [15, 'FedEx Ground parcel', mod10],
  ];
  return fits.filter(([length, , check]) => code.length === length && check(body) === Number(code.at(-1)))
    .map(([, title, check]) => parcel(title, code, check(body)));
}
