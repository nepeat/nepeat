import { randomUUID } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import type { Payload } from './crossing-data.js';

export const webp = (width = 8, height = 8) => {
  const canvas = createCanvas(width, height);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'teal';
  pen.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/webp');
};

export interface Changes {
  asset?: object;
  /** Changes the contents before they are written. */
  edit?: (json: any) => void;
  texture?: Buffer;
}

/** A flat piece, 6 cm wide and 10 cm high, in the form that the app writes. */
export function glb({ asset = {}, edit, texture = webp() }: Changes = {}): Buffer {
  const points = Buffer.from(new Float32Array([-0.03, 0, 0, 0.03, 0, 0, 0, 0.1, 0.02]).buffer);
  const corners = Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer);
  const padded = Buffer.concat([texture, Buffer.alloc((4 - (texture.length % 4)) % 4)]);
  const binary = Buffer.concat([points, corners, padded]);
  const json = {
    asset: { version: '2.0', generator: 'test', ...asset },
    extensionsUsed: ['EXT_texture_webp'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ extensions: { EXT_texture_webp: { source: 0 } } }],
    images: [{ bufferView: 2, mimeType: 'image/webp' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.03, 0, 0], max: [0.03, 0.1, 0.02] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 8 },
      { buffer: 0, byteOffset: 44, byteLength: texture.length },
    ],
    buffers: [{ byteLength: binary.length }],
  };
  edit?.(json);
  let text = JSON.stringify(json);
  while (Buffer.byteLength(text) % 4) text += ' ';
  const head = Buffer.alloc(20);
  head.write('glTF');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + Buffer.byteLength(text) + binary.length, 8);
  head.writeUInt32LE(Buffer.byteLength(text), 12);
  head.write('JSON', 16);
  const part = Buffer.alloc(8);
  part.writeUInt32LE(binary.length);
  part.write('BIN\0', 4);
  return Buffer.concat([head, Buffer.from(text), part, binary]);
}

export function scanForm(scan: Uint8Array = glb(), still: Uint8Array = webp(), replaces = ''): Payload & { raw: FormData; headers: Record<string, string> } {
  const form = new FormData();
  form.append('scan', new File([new Uint8Array(scan)], 'scan.glb'));
  form.append('still', new File([new Uint8Array(still)], 'scan.webp'));
  form.append('replaces', replaces);
  return { raw: form, headers: { 'idempotency-key': randomUUID() } };
}
