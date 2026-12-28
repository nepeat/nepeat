import { clearAsin, isFnsku, isGtin, pieceLabel } from './amazon.js';
import { parseScan } from './codes.js';
import { privateReading, type LabelReading } from './label-values.js';
import { isFactoryField, type CodeGuess, type LabelCode, type LabelFinding, type LabelReader } from './labels.js';
import { isUbiquitiMac, plainNumber, readDellLink, readHpTag, readMachineCode, readMessage, readPpid, readUbiquiti, type MachineCode } from './units.js';

const NVIDIA_PART = /^\d{3}-[A-Z0-9]{5}-\d{4}-[A-Z0-9]{3}$/;
export const isNvidiaPart = (text: string) => NVIDIA_PART.test(text);
const NVIDIA_BOX = /^NV\d{4}X\d{5}$/;
export const isNvidiaBox = (text: string) => NVIDIA_BOX.test(text);
/** On the back of NVIDIA cards. Nothing shows that it is different on every card, so it never becomes a unit number. */
const BOARD_CODE = /^\d{3}X\d{10}$/;
/** Makers by the code that Dell gives them in a PPID. */
const DELL_MAKERS: Record<string, string> = { '74031': 'NVIDIA' };
/**
 * Who marks the type and model of a server with 31P, by their GS1 company prefix without its zeros. The one of IBM is
 * also on servers that Lenovo sold, so it names nobody.
 */
const SERVER_MAKERS: Record<string, string | null> = { '889488': 'Lenovo', '435': null };

export function isProductCode(code: string): boolean {
  return isGtin(code) || clearAsin(code) !== null;
}

function isMacAddress(text: string): boolean {
  if (/^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/i.test(text)) return true;
  return /^[0-9A-F]{12}$/i.test(text) && /[A-F]/i.test(text) && /\d/.test(text);
}

type Found = Omit<LabelFinding, 'codes'>;

/** Reads a value whose first characters say what it is, as in ANSI MH10.8.2. */
function readMarked(text: string): Found | null {
  const [, mark, value] = /^(31P|1P|S|P)(.{2,})$/.exec(text) ?? [];
  if (!mark || !value) return null;
  return { field: mark === 'S' ? 'serialNumber' : 'partNumber', value };
}

const TYPE_AND_MODEL = 'Machine type and model';

function readAsMachine({ product, serialNumber, kind }: MachineCode): Found[] {
  if (kind === 'part') {
    return [
      { field: 'serialNumber', value: serialNumber, note: 'From the 11S code of a part' },
      { field: 'partNumber', value: product, note: 'From the 11S code of a part' },
    ];
  }
  return [
    { field: 'serialNumber', value: serialNumber, note: 'From the 1S code of a machine' },
    { field: 'partNumber', value: product, note: TYPE_AND_MODEL },
    { field: 'model', value: product, note: TYPE_AND_MODEL },
    // The type and model of an IBM machine have 7 characters.
    ...(product.length === 10 ? [{ field: 'vendor' as const, value: 'Lenovo', note: 'From the length of the type and model' }] : []),
  ];
}

function readFields(fields: string[]): Found[] {
  const prefix = fields.map((field) => /^3V0*(\d+)$/.exec(field)?.[1]).find((digits) => digits !== undefined && digits in SERVER_MAKERS);
  const vendor = prefix === undefined ? null : SERVER_MAKERS[prefix];
  return [
    ...fields.flatMap((field): Found[] => {
      const found = readMarked(field);
      if (!found) return [];
      if (prefix === undefined || !field.startsWith('31P')) return [found];
      return [{ ...found, note: TYPE_AND_MODEL }, { field: 'model', value: found.value, note: TYPE_AND_MODEL }];
    }),
    ...(vendor ? [{ field: 'vendor' as const, value: vendor, note: 'From the company prefix in the code' }] : []),
  ];
}

const readAsUbiquiti = (value: string, vendorNote: string): Found[] => [
  { field: 'serialNumber', value, note: 'MAC address, which is the serial number of UniFi devices' },
  { field: 'vendor', value: 'Ubiquiti', note: vendorNote },
];

function readOne({ text }: LabelCode, hasMarks: boolean): Found[] {
  if ('code' in parseScan(text)) return [];
  const label = pieceLabel(text);
  if (label) {
    const unit: Found = { field: 'identifier', value: label.identifier, note: label.gtin ? 'Serialized GS1 label' : 'Amazon Transparency' };
    return label.gtin ? [unit, { field: 'partNumber', value: label.gtin, note: 'GTIN from the GS1 label' }] : [unit];
  }
  const product = clearAsin(text);
  if (product) return [{ field: 'partNumber', value: product, note: product.startsWith('B') ? 'Amazon ASIN' : 'ISBN-10' }];
  const fields = readMessage(text);
  if (fields) return readFields(fields);
  const ppid = readPpid(text);
  if (ppid) {
    const maker = DELL_MAKERS[ppid.manufacturer];
    return [
      { field: 'serialNumber', value: ppid.serialNumber, note: 'Dell part identification number (PPID)' },
      { field: 'partNumber', value: ppid.partNumber, note: 'Dell part number, from the PPID' },
      ...(maker ? [{ field: 'vendor' as const, value: maker, note: `Maker ${ppid.manufacturer} in the PPID` }] : []),
    ];
  }
  if (isNvidiaPart(text)) {
    return [
      { field: 'partNumber', value: text, note: 'NVIDIA part number' },
      { field: 'vendor', value: 'NVIDIA', note: 'From the form of the part number' },
    ];
  }
  if (isNvidiaBox(text)) return [{ field: 'identifier', value: text, note: 'Number on the NVIDIA box' }];
  const ubiquiti = readUbiquiti(text);
  if (ubiquiti) return readAsUbiquiti(ubiquiti.serialNumber, 'From the form of the code');
  const serviceTag = readDellLink(text);
  if (serviceTag) {
    return [
      { field: 'serialNumber', value: serviceTag, note: 'Service tag, from the address' },
      { field: 'vendor', value: 'Dell', note: 'The address is at Dell' },
    ];
  }
  const hp = readHpTag(text);
  if (hp) {
    return [
      { field: 'serialNumber', value: hp.serialNumber },
      { field: 'partNumber', value: hp.partNumber, note: 'HP product number' },
      { field: 'vendor', value: 'HP' },
      ...(hp.name ? [{ field: 'name' as const, value: hp.name }] : []),
    ];
  }
  const machine = readMachineCode(text);
  if (machine) return readAsMachine(machine);
  if (isMacAddress(text)) {
    if (isUbiquitiMac(text)) return readAsUbiquiti(plainNumber(text).toUpperCase(), 'The MAC address is one of theirs');
    return [{ field: 'identifier', value: text, note: 'MAC address' }];
  }
  const marked = hasMarks && !isProductCode(text) ? readMarked(text) : null;
  return marked ? [marked] : [];
}

const ILO_HOST = /^ILO[A-Z0-9]{8,12}$/i;
export const isCode39 = (format: string) => /^Code ?39(?:Std|Ext)?$/i.test(format);

export function readFactoryLabel(
  codes: readonly Pick<LabelCode, 'text' | 'format'>[],
  confirmed: readonly Pick<LabelFinding, 'field'>[] = [],
): LabelReading | null {
  if (confirmed.some(({ field }) => isFactoryField(field))) return privateReading([]);
  const host = codes.find(({ text }) => ILO_HOST.test(text))?.text;
  if (!host) return null;
  const serial = host.slice(3);
  const indexes = (value: string) => codes.flatMap(({ text }, index) => text.toUpperCase() === value.toUpperCase() ? [index] : []);
  const dns = indexes(host);
  const serialCodes = indexes(serial);
  const others = codes.filter((_, index) => !dns.includes(index) && !serialCodes.includes(index));
  if (others.some(({ text }) => ILO_HOST.test(text))) return privateReading([]);
  const sources = [{ id: builtInRules.id, name: builtInRules.name }];
  const findings: LabelReading['findings'] = [
    { field: 'serialNumber', value: serial, codes: [...serialCodes, ...dns], sources, check: false, note: 'From the iLO DNS name' },
    { field: 'factoryHostname', value: host, codes: dns, sources, check: false },
    { field: 'factoryUsername', value: 'Administrator', codes: [], sources, check: true, note: 'Guess: the usual iLO name. Check the sticker' },
  ];
  const candidates = others.filter(({ text }) => !/^[A-Z0-9]{6}-[A-Z0-9]{3}$/i.test(text));
  const [candidate] = candidates;
  if (candidate && isCode39(candidate.format) && candidates.every(({ text }) => text === candidate.text)) {
    findings.push({
      field: 'factoryPassword', value: candidate.text, codes: indexes(candidate.text), sources, check: true,
      note: 'Possible match. Check every character',
    });
  }
  return privateReading(findings);
}

export const builtInRules: LabelReader = {
  id: 'rules',
  name: 'Built-in rules',
  read: async (codes) => {
    const login = readFactoryLabel(codes);
    if (login) return login.findings;
    // "S" and "P" are ordinary first letters, unless another code on the label has an unmistakable mark.
    const hasMarks = codes.some(({ text }) => /^(31P|1P)./.test(text) || readMachineCode(text) !== null);
    return codes.flatMap((code, index) =>
      readOne(code, hasMarks).map((found) => ({ ...found, codes: [index] })),
    );
  },
};

const UNIT_GUESSES: CodeGuess[] = [
  { field: 'serialNumber', text: 'Serial number' },
  { field: 'assetTag', text: 'Asset tag' },
  { field: 'partNumber', text: 'Part number' },
  { field: 'identifier', text: 'Another number of this unit' },
];

export const isBoardCode = (text: string) => BOARD_CODE.test(text);

export function guessCode({ text }: Pick<LabelCode, 'text'>, host?: string): CodeGuess[] {
  const only = (guess: string): CodeGuess[] => [{ field: null, text: guess }];
  if (isFnsku(text)) return only('Amazon stock label (FNSKU)');
  if (clearAsin(text)) return [{ field: 'partNumber', text: 'ASIN or ISBN-10' }];
  if (pieceLabel(text)) return [{ field: 'identifier', text: 'Unit label' }];
  if (text.includes('://')) return 'code' in parseScan(text, host) ? only('A binventory label') : only('A web link');
  if ('code' in parseScan(text)) return only('A binventory label');
  if (isProductCode(text)) return [{ field: null, text: 'Retail barcode (UPC or EAN)' }, ...UNIT_GUESSES];
  if (isBoardCode(text)) return only('Probably a factory board code');
  if (/^[A-Z]{2}$/.test(text)) return only('A country');
  if (/^\d{1,3}$/.test(text)) return only('A quantity');
  if (/^[A-Z]\d{1,2}$/.test(text)) return only('A revision');
  return UNIT_GUESSES;
}
