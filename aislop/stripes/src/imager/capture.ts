/** Signature capture, switched on for as long as the box page is open. */
import type { Scanner } from '../protocol/types.js';
import { borrowed, inTurn } from './borrow.js';
import { SHAPES, type Shape } from './box.js';

const Id = { enable: 93, format: 313, bits: 314, width: 366, height: 367, quality: 421 } as const;
const ALL = Object.values(Id);

export interface CaptureOptions {
  shape: Shape;
  /** 1 JPEG, 3 BMP, 4 TIFF. */
  format: 1 | 3 | 4;
  /** 0, 1, 2 for 1, 4 and 8 bits. Not for JPEG. */
  bits: number;
  /** JPEG only, 5 to 100. */
  quality: number;
}

/** Returns the numbers of the settings that stay as they are. */
export function startCapture(scanner: Scanner, { shape, format, bits, quality }: CaptureOptions): Promise<number[]> {
  const [width, height] = SHAPES[shape].pixels;
  return inTurn(scanner, async () => {
    const borrow = borrowed(scanner);
    try {
      const failed = await borrow.set([
        [Id.format, format],
        format === 1 ? [Id.quality, quality] : [Id.bits, bits],
        [Id.width, width],
        [Id.height, height],
        [Id.enable, 1],
      ]);
      if (failed.includes(Id.enable)) throw new Error('This model has no signature capture, or did not switch it on');
      return failed;
    } catch (error) {
      await borrow.restore(ALL).catch(() => {});
      throw error;
    }
  });
}

export const stopCapture = (scanner: Scanner) => inTurn(scanner, () => borrowed(scanner).restore(ALL));
