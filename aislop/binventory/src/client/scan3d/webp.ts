import createEncoder from '@jsquash/webp/codec/enc/webp_enc_simd.js';
import address from '@jsquash/webp/codec/enc/webp_enc_simd.wasm?url';
import { defaultOptions } from '@jsquash/webp/meta.js';
import { STILL_TYPE } from '../../shared/scan3d.js';

let encoder: ReturnType<typeof createEncoder> | undefined;

/** Safari gives a PNG when it is asked for a WebP. So the type of the answer decides, and then a library writes it. */
export async function toWebP(canvas: OffscreenCanvas, quality: number): Promise<Blob> {
  const own = await canvas.convertToBlob({ type: STILL_TYPE, quality: quality / 100 });
  if (own.type === STILL_TYPE) return own;
  encoder ??= createEncoder({ noInitialRun: true, locateFile: () => address });
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
  const bytes = (await encoder).encode(data, width, height, { ...defaultOptions, quality });
  if (!bytes) throw new Error('The picture could not be saved');
  return new Blob([new Uint8Array(bytes)], { type: STILL_TYPE });
}
