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

/** Stored as the serial number of something whose number nobody can find out. An empty one was only never filled in. */
export const UNKNOWN_NUMBER = 'Unknown';

const isUnknown = (text: string) => text.trim().toLowerCase() === UNKNOWN_NUMBER.toLowerCase();

/** Gives a serial number the one form that is stored. */
export const cleanUnitNumber = (text: string) => readPpid(text)?.serialNumber ?? (isUnknown(text) ? UNKNOWN_NUMBER : text.trim());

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
