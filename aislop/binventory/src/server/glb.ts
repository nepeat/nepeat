import { z } from 'zod';
import {
  CREDIT_FIELDS, CREDIT_LENGTH, LEAST_HEIGHT, MAX_TEXTURES, MAX_TRIANGLES, MOST_HEIGHT, SCAN_EXTENSIONS, TEXTURE_PIXELS, TEXTURE_SIDE,
  type Credit, type Size3d,
} from '../shared/scan3d.js';

/** Says what is wrong with a scan or its picture. */
export class BadScan extends Error {}

const refuse = (why: string): never => {
  throw new BadScan(why);
};

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const MAX_PROFILE_BYTES = 16 * 1024;
const MOST = 1000;

const index = z.number().int().min(0).max(100_000);
const bytes = z.number().int().min(0).max(MAX_UNPACKED_BYTES);
const list = <T extends z.ZodType>(item: T, most = MOST, least = 0) =>
  z.preprocess((value) => Array.isArray(value) && value.length > most ? null : value, z.array(item).min(least));
const numbers = (length: number) => list(z.number(), length, length);
const factor = z.number().min(0).max(1);
const text = z.string().max(CREDIT_LENGTH);

const textureInfo = z.strictObject({
  index,
  texCoord: z.number().int().min(0).max(1).optional(),
  scale: z.number().optional(),
  strength: factor.optional(),
  extensions: z.strictObject({
    KHR_texture_transform: z.strictObject({
      offset: numbers(2).optional(), rotation: z.number().optional(), scale: numbers(2).optional(), texCoord: z.number().int().min(0).max(1).optional(),
    }),
  }).optional(),
});
const packed = z.strictObject({
  buffer: z.literal(0),
  byteOffset: bytes.optional(),
  byteLength: bytes,
  byteStride: z.number().int().min(1).max(256),
  count: index.or(z.number().int().max(MAX_TRIANGLES * 3)),
  mode: z.enum(['ATTRIBUTES', 'TRIANGLES', 'INDICES']),
  filter: z.enum(['NONE', 'OCTAHEDRAL', 'QUATERNION', 'EXPONENTIAL']).optional(),
});

/** Only what the app writes itself. Everything else is refused, so a file has no place for an address, a name or a note. */
const model = z.strictObject({
  asset: z.strictObject({
    version: z.literal('2.0'),
    generator: z.string().max(100).optional(),
    copyright: text.optional(),
    extras: z.strictObject({ title: text.optional(), author: text.optional(), license: text.optional(), source: text.optional(), changes: text.optional() }).optional(),
  }),
  extensionsUsed: list(z.enum(SCAN_EXTENSIONS)).optional(),
  extensionsRequired: list(z.enum(SCAN_EXTENSIONS)).optional(),
  scene: z.literal(0),
  scenes: z.tuple([z.strictObject({ nodes: list(index) })]),
  nodes: list(z.strictObject({ mesh: index, translation: numbers(3).optional(), scale: numbers(3).optional() })),
  meshes: list(z.strictObject({
    primitives: list(z.strictObject({
      attributes: z.strictObject({
        POSITION: index, NORMAL: index.optional(), TEXCOORD_0: index.optional(), TEXCOORD_1: index.optional(), COLOR_0: index.optional(),
      }),
      indices: index,
      material: index.optional(),
      mode: z.literal(4).optional(),
    })),
  })),
  materials: list(z.strictObject({
    pbrMetallicRoughness: z.strictObject({
      baseColorFactor: list(factor, 4, 4).optional(), baseColorTexture: textureInfo.optional(),
      metallicFactor: factor.optional(), roughnessFactor: factor.optional(), metallicRoughnessTexture: textureInfo.optional(),
    }).optional(),
    normalTexture: textureInfo.optional(),
    occlusionTexture: textureInfo.optional(),
    emissiveTexture: textureInfo.optional(),
    emissiveFactor: list(factor, 3, 3).optional(),
    alphaMode: z.enum(['OPAQUE', 'MASK', 'BLEND']).optional(),
    alphaCutoff: z.number().min(0).optional(),
    doubleSided: z.boolean().optional(),
    extensions: z.strictObject({ KHR_materials_unlit: z.strictObject({}) }).optional(),
  })).optional(),
  textures: list(z.strictObject({
    sampler: index.optional(),
    extensions: z.strictObject({ EXT_texture_webp: z.strictObject({ source: index }) }),
  }), MAX_TEXTURES * 4).optional(),
  images: list(z.strictObject({ bufferView: index, mimeType: z.literal('image/webp') }), MAX_TEXTURES).optional(),
  samplers: list(z.strictObject({
    magFilter: z.number().int().optional(), minFilter: z.number().int().optional(), wrapS: z.number().int().optional(), wrapT: z.number().int().optional(),
  })).optional(),
  accessors: list(z.strictObject({
    bufferView: index,
    byteOffset: bytes.optional(),
    componentType: z.literal([5120, 5121, 5122, 5123, 5125, 5126]),
    normalized: z.boolean().optional(),
    count: z.number().int().min(1).max(MAX_TRIANGLES * 3),
    type: z.enum(['SCALAR', 'VEC2', 'VEC3', 'VEC4']),
    min: list(z.number(), 4).optional(),
    max: list(z.number(), 4).optional(),
  })),
  bufferViews: list(z.strictObject({
    buffer: z.number().int().min(0).max(1),
    byteOffset: bytes.optional(),
    byteLength: bytes,
    byteStride: z.number().int().min(4).max(252).optional(),
    target: z.literal([34962, 34963]).optional(),
    extensions: z.strictObject({ EXT_meshopt_compression: packed }).optional(),
  })),
  buffers: list(z.strictObject({
    byteLength: bytes,
    extensions: z.strictObject({ EXT_meshopt_compression: z.strictObject({ fallback: z.literal(true) }) }).optional(),
  }), 2, 1),
});
type Model = z.output<typeof model>;

function readParts(file: Buffer) {
  if (file.length < 28 || file.toString('latin1', 0, 4) !== 'glTF' || file.readUInt32LE(4) !== 2) return refuse('This file is not a GLB');
  const length = file.readUInt32LE(12);
  if (file.readUInt32LE(8) !== file.length || length % 4 || length > file.length - 28) return refuse('This GLB is incomplete');
  if (length > MAX_JSON_BYTES || file.toString('latin1', 16, 20) !== 'JSON') return refuse('This GLB cannot be read');
  const start = 20 + length;
  if (file.readUInt32LE(start) !== file.length - start - 8 || file.toString('latin1', start + 4, start + 8) !== 'BIN\0') {
    return refuse('This GLB is incomplete');
  }
  return { json: file.toString('utf8', 20, start), binary: file.subarray(start + 8) };
}

function parse(json: string): Model {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return refuse('This GLB cannot be read');
  }
  const result = model.safeParse(value);
  if (result.success) return result.data;
  const { path, message } = result.error.issues[0]!;
  return refuse(`This GLB has something that a scan cannot have: ${path.join('.').slice(0, 100)}: ${message.slice(0, 100)}`);
}

const at = <T>(items: readonly T[] | undefined, position: number): T => items?.[position] ?? refuse('This GLB refers to something that is not in it');

const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const COMPONENTS = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
/** What the largest whole number stands for when it is normalized. */
const LARGEST: Partial<Record<number, number>> = { 5120: 127, 5121: 255, 5122: 32_767, 5123: 65_535 };

function checkStorage({ buffers, bufferViews, accessors }: Model, binary: Buffer) {
  const [own, unpacked] = buffers;
  if (own!.extensions || binary.length - own!.byteLength < 0 || binary.length - own!.byteLength > 3) return refuse('This GLB is incomplete');
  if (unpacked && !unpacked.extensions) return refuse('This GLB is incomplete');
  let unpackedBytes = 0;
  for (const { buffer, byteOffset = 0, byteLength, extensions } of bufferViews) {
    if (byteOffset + byteLength > at(buffers, buffer).byteLength) return refuse('This GLB is incomplete');
    const part = extensions?.EXT_meshopt_compression;
    if (Boolean(part) !== (buffer === 1)) return refuse('This GLB is incomplete');
    if (part && (unpackedBytes += byteLength) > MAX_UNPACKED_BYTES) return refuse('The unpacked scan is too large');
    if (part && ((part.byteOffset ?? 0) + part.byteLength > own!.byteLength || part.count * part.byteStride !== byteLength)) {
      return refuse('This GLB is incomplete');
    }
  }
  for (const { bufferView, byteOffset = 0, componentType, count, type } of accessors) {
    const view = at(bufferViews, bufferView);
    const size = WIDTHS[type] * COMPONENTS[componentType];
    if (byteOffset + (view.byteStride ?? size) * (count - 1) + size > view.byteLength) return refuse('This GLB is incomplete');
  }
}

function checkTextures({ images = [], textures = [], materials = [], samplers, bufferViews }: Model, binary: Buffer) {
  let pixels = 0;
  for (const { bufferView } of images) {
    const { buffer, byteOffset = 0, byteLength } = at(bufferViews, bufferView);
    if (buffer !== 0) return refuse('This GLB is incomplete');
    const { width, height } = readWebP(binary.subarray(byteOffset, byteOffset + byteLength));
    if (Math.max(width, height) > TEXTURE_SIDE) return refuse(`A texture is larger than ${TEXTURE_SIDE} pixels`);
    pixels += width * height;
  }
  if (pixels > TEXTURE_PIXELS) return refuse('The textures of this scan are too large');
  for (const { sampler, extensions } of textures) {
    at(images, extensions.EXT_texture_webp.source);
    if (sampler !== undefined) at(samplers, sampler);
  }
  for (const { pbrMetallicRoughness: surface, normalTexture, occlusionTexture, emissiveTexture } of materials) {
    for (const used of [surface?.baseColorTexture, surface?.metallicRoughnessTexture, normalTexture, occlusionTexture, emissiveTexture]) {
      if (used) at(textures, used.index);
    }
  }
}

/** Goes by the nodes, because each of them draws its mesh once more. */
function measure({ scenes: [{ nodes: shown }], nodes, meshes, accessors, materials }: Model): Size3d {
  const least = [Infinity, Infinity, Infinity];
  const most = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  if (new Set(shown).size !== shown.length) return refuse('This GLB is incomplete');
  for (const { mesh, translation, scale } of shown.map((node) => at(nodes, node))) {
    for (const { attributes, indices, material } of at(meshes, mesh).primitives) {
      if (material !== undefined) at(materials, material);
      const corners = at(accessors, indices);
      if (corners.type !== 'SCALAR' || ![5121, 5123, 5125].includes(corners.componentType) || corners.count % 3) return refuse('This GLB is incomplete');
      triangles += corners.count / 3;
      if (triangles > MAX_TRIANGLES) return refuse(`A scan can have at most ${MAX_TRIANGLES.toLocaleString('en')} triangles`);
      const position = at(accessors, attributes.POSITION);
      const { min, max, type, normalized, componentType, count } = position;
      if (type !== 'VEC3' || min?.length !== 3 || max?.length !== 3) return refuse('This GLB is incomplete');
      for (const other of Object.values(attributes)) if (at(accessors, other).count !== count) return refuse('This GLB is incomplete');
      const unit = normalized ? (LARGEST[componentType] ?? refuse('This GLB is incomplete')) : 1;
      for (const axis of [0, 1, 2]) {
        for (const value of [min[axis]!, max[axis]!]) {
          const placed = (value / unit) * (scale?.[axis] ?? 1) + (translation?.[axis] ?? 0);
          least[axis] = Math.min(least[axis]!, placed);
          most[axis] = Math.max(most[axis]!, placed);
        }
      }
    }
  }
  if (!triangles) return refuse('This file has no shape in it');
  const size = most.map((value, axis) => value - least[axis]!) as Size3d;
  if (!(size[1] >= LEAST_HEIGHT && size[1] <= MOST_HEIGHT * 1.001) || Math.max(...size) > MOST_HEIGHT * 10) return refuse('This height cannot be right');
  return size;
}

/** Checks all of a scan before it is kept, because phones open it later. What it says about its author goes along. */
export function readScan(file: Buffer): { size: Size3d; credit: Credit } {
  const { json, binary } = readParts(file);
  const found = parse(json);
  checkStorage(found, binary);
  checkTextures(found, binary);
  const { copyright, extras } = found.asset;
  const said: Credit = { ...extras, copyright };
  const credit = Object.fromEntries(CREDIT_FIELDS.flatMap((field) => (said[field] ? [[field, said[field]]] : [])));
  return { size: measure(found), credit };
}

/** A still WebP with nothing in it but the picture. */
export function readWebP(file: Buffer): { width: number; height: number } {
  const wrong = () => refuse('This picture is not a WebP that can be used');
  if (file.length < 30 || file.toString('latin1', 0, 4) !== 'RIFF' || file.toString('latin1', 8, 12) !== 'WEBP') return wrong();
  if (file.readUInt32LE(4) + 8 !== file.length) return wrong();
  let canvas: string | undefined;
  let drawn: { width: number; height: number } | undefined;
  let chunks = 0;
  for (let start = 12; start < file.length; ) {
    if (++chunks > 16 || start + 8 > file.length) return wrong();
    const kind = file.toString('latin1', start, start + 4);
    const length = file.readUInt32LE(start + 4);
    const part = file.subarray(start + 8, start + 8 + length);
    if (part.length !== length) return wrong();
    start += 8 + length + (length % 2);
    // Browsers write which colors they mean.
    if (!drawn && (kind === 'ALPH' || (kind === 'ICCP' && length <= MAX_PROFILE_BYTES))) continue;
    if (kind === 'VP8X' && !canvas && !drawn && length === 10 && !(part[0]! & 0x02)) {
      canvas = `${part.readUIntLE(4, 3) + 1} ${part.readUIntLE(7, 3) + 1}`;
    } else if (kind === 'VP8 ' && !drawn && length > 10 && part.readUIntBE(3, 3) === 0x9d012a) {
      drawn = { width: part.readUInt16LE(6) & 0x3fff, height: part.readUInt16LE(8) & 0x3fff };
    } else if (kind === 'VP8L' && !drawn && length > 5 && part[0] === 0x2f) {
      const bits = part.readUInt32LE(1);
      drawn = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    } else return wrong();
  }
  if (!drawn?.width || !drawn.height || (canvas && canvas !== `${drawn.width} ${drawn.height}`)) return wrong();
  return drawn;
}
