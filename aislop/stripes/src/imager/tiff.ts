/** Uncompressed grey TIFF, which Chrome does not show by itself. */
export interface Grey {
  width: number;
  height: number;
  /** One byte per pixel, 0 is black. */
  pixels: Uint8Array;
}

const Tag = { width: 256, height: 257, bits: 258, compression: 259, photometric: 262, fillOrder: 266, offsets: 273, samples: 277, counts: 279 } as const;
const LIMIT = 4096;

export function readTiff(data: Uint8Array): Grey {
  const little = data[0] === 0x49 && data[1] === 0x49;
  if (!little && !(data[0] === 0x4d && data[1] === 0x4d)) throw new Error('Not a TIFF');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if (u16(2) !== 42) throw new Error('Not a TIFF');

  const tags = new Map<number, number[]>();
  const directory = u32(4);
  for (let entry = 0; entry < u16(directory); entry++) {
    const at = directory + 2 + entry * 12;
    const size = { 1: 1, 3: 2, 4: 4 }[u16(at + 2)];
    if (!size) continue;
    const count = u32(at + 4);
    if (count > data.length) throw new Error('Broken TIFF');
    const start = count * size > 4 ? u32(at + 8) : at + 8;
    tags.set(u16(at), Array.from({ length: count }, (_, index) =>
      size === 1 ? view.getUint8(start + index) : size === 2 ? u16(start + index * 2) : u32(start + index * 4)));
  }
  const one = (tag: number, otherwise: number) => tags.get(tag)?.[0] ?? otherwise;

  const width = one(Tag.width, 0);
  const height = one(Tag.height, 0);
  const bits = one(Tag.bits, 1);
  if (!width || !height || width > LIMIT || height > LIMIT) throw new Error('Broken TIFF');
  if (one(Tag.compression, 1) !== 1) throw new Error('Compressed TIFF');
  if (one(Tag.samples, 1) !== 1 || ![1, 4, 8].includes(bits) || one(Tag.fillOrder, 1) !== 1) throw new Error('This kind of TIFF is not supported');

  const offsets = tags.get(Tag.offsets) ?? [];
  const counts = tags.get(Tag.counts) ?? [];
  const row = Math.ceil(width * bits / 8);
  const raw = new Uint8Array(row * height);
  let filled = 0;
  offsets.forEach((offset, index) => {
    const strip = data.subarray(offset, offset + Math.min(counts[index] ?? 0, raw.length - filled));
    raw.set(strip, filled);
    filled += strip.length;
  });
  if (filled < raw.length) throw new Error('TIFF is cut off');

  const max = (1 << bits) - 1;
  const whiteIsZero = one(Tag.photometric, 1) === 0;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = (raw[y * row + (x * bits >> 3)]! >> (8 - bits - (x * bits & 7))) & max;
      pixels[y * width + x] = (whiteIsZero ? max - value : value) * 255 / max;
    }
  }
  return { width, height, pixels };
}
