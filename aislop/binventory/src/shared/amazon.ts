export function gtinCheck(body: string) {
  const sum = [...body].reverse().reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 1 : 3), 0);
  return String((10 - sum % 10) % 10);
}

export const isGtin = (text: string) =>
  /^(?:\d{8}|\d{12,14})$/.test(text) && gtinCheck(text.slice(0, -1)) === text.at(-1);

export function isbnCheck(body: string) {
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (10 - i), 0);
  const check = (11 - sum % 11) % 11;
  return check === 10 ? 'X' : String(check);
}

const STORE = /^(?:[\w-]+\.)*amazon\.(?:com(?:\.au|\.br|\.mx|\.tr|\.be)?|co\.(?:uk|jp|za)|ca|de|fr|in|it|es|nl|se|pl|sg|ae|sa|eg|ie|jp|cn)$/i;
const PRODUCT = /\/(?:dp|gp\/(?:product|aw\/d|offer-listing)|exec\/obidos\/ASIN)\/([a-z0-9]{10})(?:\/|$)/i;

export const isFnsku = (text: string) => /^X00[A-Z0-9]{7}$/i.test(text.trim());

export function asin(text: string): string | null {
  let code = text.trim();
  if (/^https?:\/\//i.test(code)) {
    const link = URL.parse(code);
    if (!link || !STORE.test(link.hostname)) return null;
    code = PRODUCT.exec(link.pathname)?.[1] ?? link.searchParams.get('asin') ?? '';
  }
  if (/^B0[A-Z0-9]{8}$/i.test(code)) return code.toUpperCase();
  if (!/^\d(?:[ -]?\d){8}[ -]?[\dX]$/i.test(code)) return null;
  const isbn = code.replace(/[ -]/g, '').toUpperCase();
  return isbn.length === 10 && !/^(\d)\1+$/.test(isbn) && isbnCheck(isbn.slice(0, 9)) === isbn[9] ? isbn : null;
}

/** One in eleven ordinary numbers of ten digits passes the check of an ISBN-10, so none of them is changed or moved for it. */
export const clearAsin = (text: string) => /^[\d -]+X?$/i.test(text.trim()) ? null : asin(text);

export function retailKey(text: string): string {
  if (isGtin(text)) return text.padStart(14, '0');
  const number = asin(text);
  if (!number || number.startsWith('B')) return number ?? text;
  const body = '978' + number.slice(0, 9);
  return '0' + body + gtinCheck(body);
}

export function retailForms(text: string): string[] {
  const key = retailKey(text);
  if (!isGtin(key)) return /^B0[A-Z0-9]{8}$/.test(key) ? [key] : [];
  const forms = [8, 12, 13, 14].map((size) => key.slice(-size)).filter((form) => form.padStart(14, '0') === key);
  if (key.startsWith('0978')) {
    const body = key.slice(4, 13);
    forms.push(body + isbnCheck(body));
  }
  return forms;
}

export interface PieceLabel {
  identifier: string;
  gtin?: string;
}

const GS1 = /^(?:01(\d{14})\x1d?21|\(01\)\s*(\d{14})\s*\(21\)\s*)([A-Za-z0-9!"%&'()*+,./:;<=>?_-]{1,20})\x1d?$/;

export function pieceLabel(text: string): PieceLabel | null {
  const code = text.trim().replace(/^\](?:d[12]|Q[13]|C1|e0)/, '').replace(/^\x1d/, '');
  if (/^(?:AZ|ZA):[A-Z0-9]{26}$/i.test(code)) return { identifier: code.toUpperCase() };
  const match = GS1.exec(code);
  if (!match) return null;
  const gtin = match[1] ?? match[2]!;
  if (!isGtin(gtin) || /^0+$/.test(gtin)) return null;
  return { gtin, identifier: `(01)${gtin}(21)${match[3]}` };
}

export const containsPieceLabel = (text: string) => pieceLabel(text) !== null ||
  /(?<![A-Z\d])(?:AZ|ZA)\s*:\s*(?:[A-Z\d]{20}|(?=[A-Z]*\d)[A-Z\d]{8})|(?<!\d)(?:\(01\)|01)\s*\d{14}[\s\x1d]*(?:\(21\)|21)\s*[^\s\x1d]/i.test(text);
