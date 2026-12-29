import { pieceLabel } from './amazon.js';

const PPID = /^([A-Z]{2})(0[A-Z0-9]{5})([A-Z0-9]{5})(\d[1-9A-C][1-9A-V])([A-Z0-9]{4})([A-Z]\d{2})?$/;

/** The form in which numbers are compared. Labels print the same number with and without separators. */
export const plainNumber = (text: string) => text.toLowerCase().replace(/[\s:-]/g, '');

export interface Ppid {
  /** The 20 characters that Dell devices report as their serial number: no dashes and no revision. */
  serialNumber: string;
  partNumber: string;
  manufacturer: string;
  revision: string | null;
}

/** Reads a Dell part identification number (PPID), in any of the forms that labels use. */
export function readPpid(text: string): Ppid | null {
  const match = PPID.exec(plainNumber(text).toUpperCase());
  if (!match) return null;
  const [, country, partNumber, manufacturer, date, sequence, revision = null] = match;
  return {
    serialNumber: `${country}${partNumber}${manufacturer}${date}${sequence}`,
    partNumber: partNumber!,
    manufacturer: manufacturer!,
    revision,
  };
}

/** The first half of every MAC address that IEEE has registered for Ubiquiti, as of December 2026. */
const UBIQUITI_BLOCKS = new Set(
  `00156D 002722 0418D6 0CEA14 18E829 1C0B8B 1C6A1B 245A4C 24A43C 28704E 2CE5BD 44D9E7 58D61F 602232 682E3C 687251
  68D79A 6C63F8 70A741 7483C2 74ACB9 74F92C 74FA29 784558 788A20 802AA8 847848 8C3066 8CEDE1 9041B2 942A6F 9C05D6
  A4F8FF A89C6C AC8BA9 B4FBE4 CC35D9 D021F9 D489C1 D8B370 D8C262 DC9FDB E063DA E43883 F09FC2 F492BF F4E2C6 FCECDA`.split(/\s+/),
);

export const isUbiquitiMac = (text: string) => UBIQUITI_BLOCKS.has(plainNumber(text).toUpperCase().slice(0, 6));

/** The QR code on a device: its MAC address and the code for pairing it. */
const UBIQUITI_QR = /^([0-9A-F]{12})-([0-9A-Za-z]{6})$/;
/** The QR code on newer devices: the kind of device, its MAC address and the code for adopting it. */
const UBIQUITI_LINK = /^https:\/\/qr\.ui\.com\/[0-9A-F]{4}\/1\/([0-9A-F]{12})([0-9A-Z]{9})$/i;
/** The barcode on older devices: the year and week, a letter and the MAC address. */
const UBIQUITI_BARCODE = /^\d{4}[A-Z] ?([0-9A-F]{12})(?:-([0-9A-Za-z]{6}))?$/;
const UBIQUITI_MAC = /^(?:MAC(?: ID)?\s*[:#]?\s*)?([0-9A-F]{9}\s*[0-9A-F]{3}|(?:[0-9A-F]{2}:){5}[0-9A-F]{2}|(?:[0-9A-F]{2}-){5}[0-9A-F]{2})$/i;

export interface UbiquitiTag {
  /** The MAC address without separators, which is what the devices report as their serial number. */
  serialNumber: string;
  /** Only for setting the device up. It is not a number to know it by. */
  setupCode: string | null;
}

export function readUbiquiti(text: string): UbiquitiTag | null {
  const tag = text.trim();
  const link = UBIQUITI_LINK.exec(tag);
  const qr = UBIQUITI_QR.exec(tag);
  const [, mac, setupCode = null] = link ?? qr ?? UBIQUITI_BARCODE.exec(tag) ?? UBIQUITI_MAC.exec(tag) ?? [];
  if (!mac) return null;
  const local = (parseInt(mac.slice(0, 2), 16) & 3) === 2;
  if (!link && !isUbiquitiMac(mac) && !(local && qr && /[a-z]/.test(setupCode!))) return null;
  return { serialNumber: plainNumber(mac).toUpperCase(), setupCode };
}

/** Seven digits and capitals. Dell leaves out the vowels, so no word is taken for one. */
const SERVICE_TAG = '[0-9B-DF-HJ-NP-TV-Z]{7}';
/** The QR code on servers, and the page for one device at Dell. Their other addresses name a model. */
const DELL_LINK = new RegExp(`^https?://(?:qrl\\.dell\\.com|(?:[a-z0-9-]+\\.)*dell\\.com(?:/[^?#]*)?/servicetag)/(${SERVICE_TAG})(?:[/?#]|$)`, 'i');

/** Reads the service tag, which is the serial number of a Dell device, from an address at Dell. */
export const readDellLink = (text: string) => DELL_LINK.exec(text.trim())?.[1]!.toUpperCase() ?? null;

const HP_TAG = /^([A-Z0-9]{3}\d{3}[A-Z0-9]{4}),([A-Z0-9]{7}#[A-Z0-9]{3}),(?:HP ([A-Za-z0-9][^,\p{Cc}]{0,199})(?:,\dy\dy\dy)?|\dy\dy\dy)$/u;

export function readHpTag(text: string) {
  const match = HP_TAG.exec(text.trim());
  if (!match) return null;
  const [, serialNumber, partNumber, name] = match;
  return { serialNumber: serialNumber!, partNumber: partNumber!, name: name?.trimEnd() ?? null };
}

/** Reads the express service code of Dell, which is the service tag as a number: the same characters in base 36. */
function readExpressCode(text: string): string | null {
  const digits = plainNumber(text);
  const tag = /^\d{10,11}$/.test(digits) ? Number(digits).toString(36).toUpperCase() : '';
  return new RegExp(`^${SERVICE_TAG}$`).test(tag) ? tag : null;
}

export interface MachineCode {
  /** The type and model of a machine, or the part number of a part. */
  product: string;
  serialNumber: string;
  kind: 'machine' | 'part';
}

/**
 * The barcodes of IBM and Lenovo with two numbers in one: 1S for a machine and 11S for a part. Their guides give the
 * exact lengths. Anything else that begins like this is some other number.
 */
const MACHINE_CODE = /^1S(?:(\d[0-9A-Z]{6})([0-9A-Z]{7})|(\d[0-9A-Z]{9})([0-9A-Z]{8}))$/;
const PART_CODE = /^11S([0-9A-Z]{7})([YZ][0-9A-Z]{11})$/;

export function readMachineCode(text: string): MachineCode | null {
  const code = text.trim();
  const [, short, shortSerial, long, longSerial] = MACHINE_CODE.exec(code) ?? [];
  const machine = short ?? long;
  if (machine) return { product: machine, serialNumber: (shortSerial ?? longSerial)!, kind: 'machine' };
  const [, part, serialNumber] = PART_CODE.exec(code) ?? [];
  return part ? { product: part, serialNumber: serialNumber!, kind: 'part' } : null;
}

/** ISO/IEC 15434 with the marks of ANSI MH10.8.2. Lenovo writes spaces in place of the separators. */
const MESSAGE = /^\[\)>[\u001e ]?06([\u001d ])/;

/** Takes a message of several values apart. Each value begins with a mark, such as S for a serial number. */
export function readMessage(text: string): string[] | null {
  const message = text.trim();
  const [start, separator] = MESSAGE.exec(message) ?? [];
  return start ? message.slice(start.length).replace(/[\u001e\u0004 ]+$/, '').split(separator!) : null;
}

function readSerialInMessage(text: string): string | null {
  const serials = readMessage(text)?.filter((value) => /^S.{2}/.test(value)) ?? [];
  // A label for several units does not say which one is meant.
  return serials.length === 1 ? serials[0]!.slice(1) : null;
}

/** The serial number in a code that holds more than that, in the form that the device reports. */
export const readSerialIn = (text: string): string | null =>
  (readPpid(text) ?? readUbiquiti(text) ?? readMachineCode(text) ?? readHpTag(text))?.serialNumber ??
  readDellLink(text) ?? readSerialInMessage(text);

/** Stored as the serial number of something whose number nobody can find out. An empty one was only never filled in. */
export const UNKNOWN_NUMBER = 'Unknown';

const isUnknown = (text: string) => text.trim().toLowerCase() === UNKNOWN_NUMBER.toLowerCase();

/** Gives a serial number the one form that is stored. */
export const cleanUnitNumber = (text: string) =>
  pieceLabel(text)?.identifier ?? readSerialIn(text) ?? (isUnknown(text) ? UNKNOWN_NUMBER : text.trim());

/** Takes a stored serial number apart, so that the word for an unknown one is never taken for a number. */
export const readSerial = (stored: string) => ({ serialNumber: isUnknown(stored) ? '' : stored, serialUnknown: isUnknown(stored) });

export const serialToStore = ({ serialNumber, serialUnknown }: { serialNumber: string; serialUnknown: boolean }) =>
  serialUnknown ? UNKNOWN_NUMBER : serialNumber;

/** Empty for what is not a number, which is the same as nothing. */
export const unitKey = (text: string) => {
  const label = pieceLabel(text);
  if (label?.gtin) return label.identifier;
  return isUnknown(text) ? '' : plainNumber(label?.identifier ?? readSerialIn(text) ?? text);
};

/** Everything that a scanned or typed number can be stored as. An express service code is only looked up, never changed. */
export const unitKeys = (text: string): [key: string, alternate: string] => {
  const key = unitKey(text);
  if (!key) return ['', ''];
  if (key.startsWith('(01)')) return [key, ''];
  const raw = plainNumber(text);
  return [key, raw !== key ? raw : plainNumber(readExpressCode(text) ?? '')];
};

export const isSameUnitNumber = (text: string, stored: string) => {
  const key = unitKey(stored);
  if (!key) return false;
  const keys = unitKeys(text);
  if (key.startsWith('(01)')) return keys[0] === key;
  return keys.includes(key) || keys.includes(plainNumber(stored));
};

export const isUnitNumberOf = (text: string, thing: { serialNumber: string; identifiers: string[] }) =>
  [thing.serialNumber, ...thing.identifiers].some((stored) => isSameUnitNumber(text, stored));
