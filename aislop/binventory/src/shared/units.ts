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
const UBIQUITI_BARCODE = /^\d{4}[A-Z] ?([0-9A-F]{12})$/;

export interface UbiquitiTag {
  /** The MAC address without separators, which is what the devices report as their serial number. */
  serialNumber: string;
  /** Only for setting the device up. It is not a number to know it by. */
  setupCode: string | null;
}

export function readUbiquiti(text: string): UbiquitiTag | null {
  const tag = text.trim();
  const link = UBIQUITI_LINK.exec(tag);
  const [, mac, setupCode = null] = link ?? UBIQUITI_QR.exec(tag) ?? UBIQUITI_BARCODE.exec(tag) ?? [];
  if (!mac) return null;
  // Other serial numbers can have these forms by chance, but not with a MAC address of theirs or a code in small letters.
  const isTheirs = link !== null || isUbiquitiMac(mac) || /[a-z]/.test(setupCode ?? '');
  return isTheirs ? { serialNumber: mac.toUpperCase(), setupCode } : null;
}

/** Stored as the serial number of something whose number nobody can find out. An empty one was only never filled in. */
export const UNKNOWN_NUMBER = 'Unknown';

const isUnknown = (text: string) => text.trim().toLowerCase() === UNKNOWN_NUMBER.toLowerCase();

/** Gives a serial number the one form that is stored. */
export const cleanUnitNumber = (text: string) =>
  (readPpid(text) ?? readUbiquiti(text))?.serialNumber ?? (isUnknown(text) ? UNKNOWN_NUMBER : text.trim());

/** Takes a stored serial number apart, so that the word for an unknown one is never taken for a number. */
export const readSerial = (stored: string) => ({ serialNumber: isUnknown(stored) ? '' : stored, serialUnknown: isUnknown(stored) });

export const serialToStore = ({ serialNumber, serialUnknown }: { serialNumber: string; serialUnknown: boolean }) =>
  serialUnknown ? UNKNOWN_NUMBER : serialNumber;

/** Empty for what is not a number, which is the same as nothing. */
export const unitKey = (text: string) => (isUnknown(text) ? '' : plainNumber(cleanUnitNumber(text)));

export const isUnitNumberOf = (text: string, thing: { serialNumber: string; identifiers: string[] }) => {
  const key = unitKey(text);
  return key !== '' && [thing.serialNumber, ...thing.identifiers].some((value) => unitKey(value) === key);
};
