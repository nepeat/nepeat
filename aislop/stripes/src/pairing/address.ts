/** Bluetooth addresses and the barcodes that carry them. */

/** Twelve hex digits from any usual spelling, also from the text of a pairing barcode. Throws with a short reason. */
export function parseAddress(input: string): string {
  let text = input.trim().toUpperCase().replace(/^(<FNC ?3>|\{FNC3\})/, '');
  const extended = /^P(?:D[FR])?(?:H[0-9A-F]{2})?A([0-9A-F]{12})$/.exec(text);
  if (extended) return check(extended[1]!);
  text = text.replace(/^LNKB/, '');
  if (/^(P[0-9A-F]{12}|B[0-9A-F]{12})$/.test(text)) text = text.slice(1);
  text = text.replace(/^0X/, '');
  const groups = text.split(/[:-]/);
  if (groups.length === 6 && groups.every(group => /^[0-9A-F]{1,2}$/.test(group))) return check(groups.map(group => group.padStart(2, '0')).join(''));
  if (/^([0-9A-F]{4}\.){2}[0-9A-F]{4}$/.test(text) || /^([0-9A-F]{2} ){5}[0-9A-F]{2}$/.test(text)) text = text.replace(/[. ]/g, '');
  if (/[^0-9A-F:. -]/.test(text)) throw new Error('Only 0–9 and A–F');
  if (groups.length > 1) throw new Error(groups.length === 6 ? 'Pairs of two digits' : `${groups.length} of 6 pairs`);
  if (/[^0-9A-F]/.test(text)) throw new Error('Uneven groups');
  if (text.length !== 12) throw new Error(`${text.length} of 12 digits`);
  return check(text);
}

function check(address: string): string {
  if (address === '000000000000' || address === 'FFFFFFFFFFFF') throw new Error('Not a device address');
  return address;
}

export const formatAddress = (address: string) => address.match(/../g)?.join(':') ?? address;

/** Text of the barcode that makes the scanner call the address. Printed with FNC3. */
export const pairingText = (address: string) => `B${address}`;

/** The longer form, which also sets the host mode (attribute 383). Zebra does not name the DS2278 for it. */
export const extendedText = (address: string, host: number) => `PH${host.toString(16).toUpperCase().padStart(2, '0')}A${address}`;

/** Attribute 541 as the scanner gives it: six bytes, or text. */
export function addressFromAttribute(value: unknown): string | undefined {
  const text = Array.isArray(value) ? value.map(byte => Number(byte).toString(16).padStart(2, '0')).join('') : typeof value === 'string' ? value : '';
  try {
    return parseAddress(text);
  } catch {
    return undefined;
  }
}
