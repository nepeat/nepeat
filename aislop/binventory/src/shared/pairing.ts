import { labelKey } from './kinds.js';
import { containsPieceLabel, pieceLabel } from './amazon.js';
import { isProductCode } from './label-rules.js';
import { readUbiquiti } from './units.js';

export const PAIRING_NAMES = ['Matter code', 'Zigbee install code', 'Z-Wave DSK'] as const;
export const UNIFI = 'UniFi setup code';
export const PRIVATE_FIELDS = [...PAIRING_NAMES, UNIFI] as const;
type PairingName = typeof PRIVATE_FIELDS[number];
const [MATTER, ZIGBEE, ZWAVE] = PAIRING_NAMES;

export function pairingName(name: string) {
  const key = labelKey(name);
  return PRIVATE_FIELDS.find((field) => field.toLowerCase() === key);
}

export interface Pairing {
  name: PairingName;
  number: string;
  grouped: string;
  eui?: string;
  model?: string;
  payload?: string;
}

const multiply = ['0123456789', '1234067895', '2340178956', '3401289567', '4012395678',
  '5987604321', '6598710432', '7659821043', '8765932104', '9876543210'];
const permute = ['0123456789', '1576283094', '5803796142', '8916043527', '9453126870', '4286573901', '2793806415', '7046913258'];

function verhoeff(body: string) {
  let state = 0;
  for (const [i, digit] of [...body].reverse().entries()) {
    const next = permute[(i + 1) % 8]![Number(digit)]!;
    state = Number(multiply[state]![Number(next)]);
  }
  return '0432156789'[state]!;
}

function base38(text: string) {
  const bytes: number[] = [];
  for (let at = 0; at < text.length; at += 5) {
    const chunk = text.slice(at, at + 5);
    const length = chunk.length === 5 ? 3 : chunk.length === 4 ? 2 : chunk.length === 2 ? 1 : 0;
    if (!length) return;
    let value = 0;
    for (const char of [...chunk].reverse()) {
      const digit = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.'.indexOf(char);
      if (digit < 0) return;
      value = 38 * value + digit;
    }
    if (value >= 256 ** length) return;
    for (let i = 0; i < length; i++) bytes.push((value >> (8 * i)) & 255);
  }
  return bytes;
}

const validPin = (pin: number) => pin > 0 && pin <= 99999998 && pin % 11111111 !== 0 && pin !== 12345678 && pin !== 87654321;
const validIds = (vendor: number, product: number) => vendor <= 0xfff4 && product <= 65535 && (!vendor || product !== 0);
const decimal = (n: number, width = 5) => String(n).padStart(width, '0');

function manualFromQR(raw: string) {
  const bytes = base38(raw.slice(3));
  if (!bytes || bytes.length < 11 || (bytes[0]! & 7) || bytes[10]! > 15) return;
  if (bytes.length > 11 && (bytes[11] !== 0x15 || bytes.at(-1) !== 0x18)) return;
  const word = (i: number) => bytes[i]! | (bytes[i + 1]! << 8);
  const vendor = (word(0) >> 3) | ((bytes[2]! & 7) << 13);
  const product = (word(2) >> 3) | ((bytes[4]! & 7) << 13);
  const flow = (bytes[4]! >> 3) & 3;
  const discriminator = (word(6) >> 5) & 15;
  const pin = (word(7) >> 1) | (word(9) << 15);
  if (flow === 3 || !validPin(pin) || !validIds(vendor, product)) return;
  const body = String((discriminator >> 2) + (flow ? 4 : 0))
    + decimal(((discriminator & 3) << 14) | (pin & 0x3fff)) + decimal(pin >> 14, 4)
    + (flow ? decimal(vendor) + decimal(product) : '');
  return body + verhoeff(body);
}

function matter(raw: string): Pairing | undefined {
  const qr = raw.startsWith('MT:');
  const number = qr ? manualFromQR(raw) : raw.replace(/[\s-]/g, '');
  if (!number || !/^(?:[0-3]\d{10}|[4-7]\d{20})$/.test(number)) return;
  const middle = Number(number.slice(1, 6));
  if (middle > 65535 || !validPin((Number(number.slice(6, 10)) << 14) | (middle & 0x3fff))) return;
  if (number.length === 21 && !validIds(Number(number.slice(10, 15)), Number(number.slice(15, 20)))) return;
  if (verhoeff(number.slice(0, -1)) !== number.at(-1)) return;
  const grouped = number.length === 11
    ? `${number.slice(0, 4)}-${number.slice(4, 7)}-${number.slice(7)}`
    : number.replace(/^(\d{4})(\d{3})(\d{4})(\d{5})(\d{5})$/, '$1-$2-$3-$4-$5');
  return { name: MATTER, number, grouped, ...(qr && { payload: raw }) };
}

function crcMatches(code: string) {
  let crc = 0xffff;
  for (let i = 0; i < code.length - 4; i += 2) {
    crc ^= parseInt(code.slice(i, i + 2), 16);
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0x8408 : 0);
  }
  return (crc ^ 0xffff) === parseInt(code.slice(-2) + code.slice(-4, -2), 16);
}

const hex = (s: string) => s.replace(/[\s:-]/g, '').toUpperCase();
const install = (s: string) => [16, 20, 28, 36].includes(s.length) && /^[0-9A-F]+$/.test(s) && crcMatches(s);

function zigbee(raw: string): Pairing | undefined {
  const tagged = /(?:^|[$%])(?:Z|A):([0-9a-f]{16})\$I:([0-9a-f]+)(?:\$|$)/i.exec(raw)
    ?? /^RB01SG[0-9a-f]{34}([0-9a-f]{16})DLK([0-9a-f]+)$/i.exec(raw)
    ?? /^\|?([0-9a-f]{16})\|([0-9a-f]+)\|?$/i.exec(raw)
    ?? /^(?:EUI-?64|IEEE|MAC)\s*[:=]\s*([\da-f:-]{16,23})[,; \s]+(?:I|IC|install(?:ation)? code)\s*[:=]\s*([\da-f: -]+)$/i.exec(raw);
  const hue = /^HUE:Z:([0-9a-f]+)\s+M:([0-9a-f]{16})(?:\s|$)/i.exec(raw);
  let eui = tagged?.[1] ?? hue?.[2];
  let number = hex(tagged?.[2] ?? hue?.[1] ?? raw.replace(/^(?:IC|install(?:ation)? code)\s*:\s*/i, ''));
  if (!eui && !install(number) && /^[0-9A-F]{32,52}$/.test(number) && install(number.slice(16))) {
    eui = number.slice(0, 16);
    number = number.slice(16);
  }
  if (!install(number) || (eui && hex(eui).length !== 16)) return;
  const model = hue && /\sA:([\w.-]{1,60})(?:\s|$)/i.exec(raw)?.[1];
  return { name: ZIGBEE, number, grouped: number.match(/.{4}/g)!.join(' '), ...(eui && { eui: hex(eui), payload: raw }), ...(model && { model }) };
}

const wordsFit = (s: string) => s.length % 5 === 0 && s.match(/.{5}/g)?.every((group) => Number(group) <= 65535);

async function smartStart(raw: string) {
  if (!/^900[01]\d{86,}$/.test(raw) || Number(raw.slice(9, 12)) > 255) return;
  const required = new Set([0, 1]);
  for (let at = 52; at < raw.length;) {
    if (at + 4 > raw.length) return;
    const type = Number(raw.slice(at, at + 2)) >> 1;
    const length = Number(raw.slice(at + 2, at + 4));
    at += 4;
    if (at + length > raw.length) return;
    if (type <= 1 && (!required.delete(type) || length !== (type === 0 ? 10 : 20) || !wordsFit(raw.slice(at, at + length)))) return;
    at += length;
  }
  if (required.size) return;
  const sha = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(raw.slice(9)));
  if (new DataView(sha).getUint16(0) === Number(raw.slice(4, 9))) return raw.slice(12, 52);
}

async function zwave(raw: string): Promise<Pairing | undefined> {
  const digits = raw.replace(/^(?:DSK|Z-Wave DSK)\s*:\s*/i, '').replace(/[\s-]/g, '');
  const qr = digits.length > 40;
  const number = qr ? await smartStart(raw) : digits;
  if (!number || !/^\d{40}$/.test(number) || !wordsFit(number)) return;
  return { name: ZWAVE, number, grouped: number.match(/.{5}/g)!.join('-'), ...(qr && { payload: raw }) };
}

export async function readPairing(value: string, field?: PairingName): Promise<Pairing | undefined> {
  const raw = value.trim();
  if (!raw) return;
  const tag = readUbiquiti(raw);
  if (tag?.setupCode) return { name: UNIFI, number: tag.setupCode, grouped: tag.setupCode, payload: raw };
  if (field === UNIFI && /^[A-Za-z0-9]{6}$/.test(raw)) return { name: UNIFI, number: raw, grouped: raw };
  return matter(raw) ?? zigbee(raw) ?? await zwave(raw);
}

export function looksLikePairing(value: string) {
  const text = value.trim();
  if (pieceLabel(text) || readUbiquiti(text)) return false;
  return /^(?:MT:|HUE:Z:|RB01SG|G\$M:|Z:|(?:EUI-?64|IEEE|MAC|IC|install(?:ation)? code)\s*[:=]|(?:Z-Wave )?DSK:)|\$I:/i.test(text)
    || /^\|?[\da-f]{16}\|/i.test(text)
    || /^(?:\d{11}|\d{21}|\d{40}|90\d{50,}|[\da-f]{16}|[\da-f]{20}|[\da-f]{28}|[\da-f]{32,52})$/i.test(hex(text));
}

/** Serial numbers can be as long as a pairing code, so a bare number also has to pass its check. */
export function containsPairing(text: string) {
  const some = (pattern: RegExp, check: (code: string) => unknown) => (text.match(pattern) ?? []).some((code) => check(code));
  return /\b(?:MT:|HUE:Z:|RB01SG)|\$I:|\b90\d{50,}|\b(?:\d{5}[- ]){7}\d{5}\b/i.test(text)
    || some(/\b\d{4}[- ]?\d{3}[- ]?\d{4}\b/g, matter)
    || some(/\b\d{4}[- ]?\d{3}[- ]?\d{4}[- ]?\d{5}[- ]?\d{5}\b/g, matter)
    || some(/\b\d{40}\b/g, wordsFit)
    || some(/\b(?:[a-f\d]{4}[- :]?){8}[a-f\d]{4}\b/gi, zigbee)
    || !!zigbee(text);
}

export const privateSearch = (text: string) => containsPieceLabel(text) || looksLikePairing(text) || !!readUbiquiti(text)?.setupCode
  || (!isProductCode(text.trim()) && /^(?:\d[\d\s-]{5,}|[\da-f][\da-f\s:-]{11,})$/i.test(text.trim()));

export const pairingHint = {
  [UNIFI]: 'Use the six characters beside the QR code, with matching case, or the full QR code.',
  [MATTER]: 'Use 11 or 21 digits, including the check digit, or the full MT: code.',
  [ZIGBEE]: 'Check the hex digits and include the last four CRC digits.',
  [ZWAVE]: 'Use eight groups of five digits (00000–65535) or a complete SmartStart QR code.',
};
