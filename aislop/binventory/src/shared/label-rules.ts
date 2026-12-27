import { parseScan } from './codes.js';
import type { CodeGuess, LabelCode, LabelFinding, LabelReader } from './labels.js';
import { isUbiquitiMac, plainNumber, readPpid, readUbiquiti } from './units.js';

const GROUP = '\u001d';
const MESSAGE = /^\[\)>\u001e?06\u001d/;
const NVIDIA_PART = /^\d{3}-[A-Z0-9]{5}-\d{4}-[A-Z0-9]{3}$/;
const NVIDIA_BOX = /^NV\d{4}X\d{5}$/;
/** On the back of NVIDIA cards. Nothing shows that it is different on every card, so it never becomes a unit number. */
const BOARD_CODE = /^\d{3}X\d{10}$/;
/** Makers by the code that Dell gives them in a PPID. */
const DELL_MAKERS: Record<string, string> = { '74031': 'NVIDIA' };

/** Retail numbers (UPC and EAN) end in a check digit. */
export function isProductCode(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const sum = [...code].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

function isMacAddress(text: string): boolean {
  if (/^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/i.test(text)) return true;
  return /^[0-9A-F]{12}$/i.test(text) && /[A-F]/i.test(text) && /\d/.test(text);
}

type Found = Omit<LabelFinding, 'codes'>;

/** Reads a value whose first characters say what it is, as in ANSI MH10.8.2. */
function readMarked(text: string): Found | null {
  const [, mark, value] = /^(1P|S|P)(.{2,})$/.exec(text) ?? [];
  if (!mark || !value) return null;
  return { field: mark === 'S' ? 'serialNumber' : 'partNumber', value };
}

const readAsUbiquiti = (value: string, vendorNote: string): Found[] => [
  { field: 'serialNumber', value, note: 'MAC address, which is the serial number of UniFi devices' },
  { field: 'vendor', value: 'Ubiquiti', note: vendorNote },
];

function readOne({ text }: LabelCode, hasMarks: boolean): Found[] {
  if ('code' in parseScan(text)) return [];
  if (MESSAGE.test(text)) {
    const parts = text.replace(MESSAGE, '').replace(/[\u001e\u0004]+$/, '').split(GROUP);
    return parts.map(readMarked).filter((found) => found !== null);
  }
  const ppid = readPpid(text);
  if (ppid) {
    const maker = DELL_MAKERS[ppid.manufacturer];
    return [
      { field: 'serialNumber', value: ppid.serialNumber, note: 'Dell part identification number (PPID)' },
      { field: 'partNumber', value: ppid.partNumber, note: 'Dell part number, from the PPID' },
      ...(maker ? [{ field: 'vendor' as const, value: maker, note: `Maker ${ppid.manufacturer} in the PPID` }] : []),
    ];
  }
  if (NVIDIA_PART.test(text)) {
    return [
      { field: 'partNumber', value: text, note: 'NVIDIA part number' },
      { field: 'vendor', value: 'NVIDIA', note: 'From the form of the part number' },
    ];
  }
  if (NVIDIA_BOX.test(text)) return [{ field: 'identifier', value: text, note: 'Number on the NVIDIA box' }];
  const ubiquiti = readUbiquiti(text);
  if (ubiquiti) return readAsUbiquiti(ubiquiti.serialNumber, 'From the form of the code');
  if (isMacAddress(text)) {
    if (isUbiquitiMac(text)) return readAsUbiquiti(plainNumber(text).toUpperCase(), 'The MAC address is one of theirs');
    return [{ field: 'identifier', value: text, note: 'MAC address' }];
  }
  const marked = hasMarks && !isProductCode(text) ? readMarked(text) : null;
  return marked ? [marked] : [];
}

export const builtInRules: LabelReader = {
  id: 'rules',
  name: 'Built-in rules',
  read: async (codes) => {
    // "S" and "P" are ordinary first letters, unless another code on the label has the unmistakable "1P".
    const hasMarks = codes.some(({ text }) => /^1P./.test(text));
    return codes.flatMap((code, index) =>
      readOne(code, hasMarks).map((found) => ({ ...found, codes: [index] })),
    );
  },
};

const UNIT_GUESSES: CodeGuess[] = [
  { field: 'serialNumber', text: 'Serial number' },
  { field: 'partNumber', text: 'Part number' },
  { field: 'identifier', text: 'Another number of this unit' },
];

export const isBoardCode = (text: string) => BOARD_CODE.test(text);

export function guessCode({ text }: Pick<LabelCode, 'text'>, host?: string): CodeGuess[] {
  const only = (guess: string): CodeGuess[] => [{ field: null, text: guess }];
  if (text.includes('://')) return 'code' in parseScan(text, host) ? only('A binventory label') : only('A web link');
  if ('code' in parseScan(text)) return only('A binventory label');
  if (isProductCode(text)) return [{ field: null, text: 'Retail barcode (UPC or EAN)' }, ...UNIT_GUESSES];
  if (isBoardCode(text)) return only('Probably a factory board code');
  if (/^[A-Z]{2}$/.test(text)) return only('A country');
  if (/^\d{1,3}$/.test(text)) return only('A quantity');
  if (/^[A-Z]\d{1,2}$/.test(text)) return only('A revision');
  return UNIT_GUESSES;
}
