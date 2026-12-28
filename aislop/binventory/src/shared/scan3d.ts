/** Where a scan comes from. Many that can be downloaded may only be shown together with this. */
export const CREDIT_FIELDS = ['title', 'author', 'license', 'source', 'copyright'] as const;
export type Credit = Partial<Record<(typeof CREDIT_FIELDS)[number], string>>;
export const CREDIT_LENGTH = 500;

/** The width, height and depth in meters. */
export type Size3d = [width: number, height: number, depth: number];

/** The 3D scan of a type. Both IDs are those of files. */
export interface Scan3d {
  id: string;
  still: string;
  size: Size3d;
  credit: Credit;
}

export const SCAN_TYPE = 'model/gltf-binary';
export const STILL_TYPE = 'image/webp';
export const STILL_SIDE = 1024;
export const MAX_STILL_BYTES = 1024 * 1024;

export const TEXTURE_SIDE = 2048;
export const MAX_TEXTURES = 16;
/** All textures of a scan together. Each pixel takes more than 4 bytes on a graphics card, however small the file is. */
export const TEXTURE_PIXELS = 8 * TEXTURE_SIDE ** 2;
/** What a scan is reduced to, and what it may have where its shape does not allow that. */
export const WANTED_TRIANGLES = 100_000;
export const MAX_TRIANGLES = 200_000;

export const LEAST_HEIGHT = 0.001;
export const MOST_HEIGHT = 10;

/** These need nothing from outside the file. */
export const SCAN_EXTENSIONS = [
  'EXT_meshopt_compression', 'EXT_texture_webp', 'KHR_materials_unlit', 'KHR_mesh_quantization', 'KHR_texture_transform',
] as const;

export function describeSize(size: Size3d): string {
  const isLarge = Math.max(...size) >= 1;
  return size.map((value) => (isLarge ? value.toFixed(2) : (value * 100).toFixed(1))).join(' × ') + (isLarge ? ' m' : ' cm');
}
