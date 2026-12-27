export function zebraWidth(dpi: 203 | 300): number {
  if (dpi === 203) return 48 * 8;
  if (dpi === 300) return 2 * dpi;
  throw new Error('The printer must have 203 or 300 dpi');
}

export const zebraBytes = (dpi: 203 | 300): number => (zebraWidth(dpi) / 8) * dpi;

export function zebraCommands(dpi: 203 | 300, picture: Uint8Array): Uint8Array {
  const width = zebraWidth(dpi);
  const bytes = zebraBytes(dpi);
  if (picture.length !== bytes) throw new Error('The picture does not have the size of the label');
  const hex = Array.from(picture, (byte) => (byte ^ 0xff).toString(16).padStart(2, '0')).join('').toUpperCase();
  const setup = `^XA^PW${width}^LL${dpi}^LH0,0^PON^FWN^LRN^JZN`;
  return new TextEncoder().encode(`${setup}^FO0,0^GFA,${bytes},${bytes},${width / 8},${hex}^FS^PQ1^XZ`);
}
