import { WebIO, type Document, type mat4, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import {
  clearNodeTransform, cloneDocument, convertPrimitiveToTriangles, dedup, dequantize, flatten, meshopt, prune, simplify, unpartition, weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import {
  CREDIT_FIELDS, CREDIT_LENGTH, MAX_TEXTURES, MAX_TRIANGLES, SCAN_TYPE, TEXTURE_PIXELS, TEXTURE_SIDE, WANTED_TRIANGLES, type Credit, type Size3d,
} from '../../shared/scan3d.js';
import { toWebP } from './webp.js';

export type Tip = 'forward' | 'sideways';
export type Request = { file: Blob } | { height: number; tip?: Tip };
export interface Opened {
  size: Size3d;
}
export interface Posed {
  glb: Blob;
  size: Size3d;
  credit: Credit;
}
export type Answer = { step: string } | { opened: Opened } | { posed: Posed } | { error: string };

const answer = (message: Answer) => postMessage(message);
const step = (text: string) => answer({ step: text });

/** Turns by a quarter, column by column. */
const TIPS: Record<Tip, mat4> = {
  forward: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1],
  sideways: [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
};
const KEPT_EXTENSIONS = ['KHR_materials_unlit', 'KHR_texture_transform'];
const KEPT_ATTRIBUTES = ['POSITION', 'NORMAL', 'TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0'];
/** How far a surface may move, as a part of the whole size. The second only where the first leaves too much. */
const ERRORS = [0.01, 0.1];

const io = new WebIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

let scan: Document | undefined;
let credit: Credit = {};
let isShrunk = false;

const drawn = (doc: Document): Node[] => doc.getRoot().listNodes().filter((node) => node.getMesh());

function countTriangles(doc: Document): number {
  return drawn(doc).flatMap((node) => node.getMesh()!.listPrimitives())
    .reduce((sum, primitive) => sum + (primitive.getIndices() ?? primitive.getAttribute('POSITION')!).getCount() / 3, 0);
}

/** Everything is in one place by now, so the points say where it is. */
function boundsOf(doc: Document) {
  const least = [Infinity, Infinity, Infinity];
  const most = [-Infinity, -Infinity, -Infinity];
  for (const node of drawn(doc)) {
    for (const primitive of node.getMesh()!.listPrimitives()) {
      const points = primitive.getAttribute('POSITION')!.getArray()!;
      for (let at = 0; at < points.length; at++) {
        const value = points[at]!;
        const axis = at % 3;
        if (value < least[axis]!) least[axis] = value;
        if (value > most[axis]!) most[axis] = value;
      }
    }
  }
  const size = most.map((value, axis) => value - least[axis]!) as Size3d;
  if (!size.every(Number.isFinite)) throw new Error('This file has no shape in it');
  return { least, most, size };
}

/** Moves the points themselves, so that nothing is left to add up. */
function place(doc: Document, matrix?: mat4) {
  for (const node of drawn(doc)) {
    if (matrix) node.setMatrix(matrix);
    clearNodeTransform(node);
  }
}

function readCredit(doc: Document): Credit {
  const { extras, copyright } = doc.getRoot().getAsset();
  const said: Record<string, unknown> = { ...(extras as object | undefined), copyright };
  return Object.fromEntries(CREDIT_FIELDS.flatMap((field) => {
    const text = said[field];
    return typeof text === 'string' && text.trim() ? [[field, text.trim().slice(0, CREDIT_LENGTH)]] : [];
  }));
}

/** Leaves only what is drawn: no names, notes or places, no movement, and nothing that a viewer could not know. */
async function clean(doc: Document) {
  const root = doc.getRoot();
  if (root.listExtensionsUsed().some(({ extensionName }) => extensionName === 'KHR_materials_pbrSpecularGlossiness')) {
    throw new Error('The colors of this file are in an old form. Export it again as a GLB.');
  }
  const { copyright, ...said } = credit;
  const asset = root.getAsset();
  delete asset.copyright;
  delete asset.extras;
  if (copyright) asset.copyright = copyright;
  if (Object.keys(credit).length) asset.extras = { ...said, changes: 'Scaled, with fewer triangles and smaller textures' };
  const shown = root.getDefaultScene() ?? root.listScenes()[0];
  if (!shown) throw new Error('This file has no shape in it');
  for (const other of root.listScenes()) if (other !== shown) other.dispose();
  root.setDefaultScene(shown);
  for (const gone of [...root.listAnimations(), ...root.listSkins(), ...root.listCameras()]) gone.dispose();
  await doc.transform(dequantize());
  for (const extension of root.listExtensionsUsed()) if (!KEPT_EXTENSIONS.includes(extension.extensionName)) extension.dispose();
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      if (primitive.getMode() < 4 || !primitive.getAttribute('POSITION')) {
        mesh.removePrimitive(primitive);
        continue;
      }
      if (primitive.getMode() > 4) convertPrimitiveToTriangles(primitive);
      for (const target of primitive.listTargets()) primitive.removeTarget(target);
      for (const name of primitive.listSemantics()) if (!KEPT_ATTRIBUTES.includes(name)) primitive.setAttribute(name, null);
    }
  }
  await doc.transform(flatten(), prune(), unpartition());
  const used = new Set<unknown>();
  for (const node of drawn(doc)) {
    const mesh = node.getMesh()!;
    if (used.has(mesh)) node.setMesh(mesh.clone());
    used.add(node.getMesh());
  }
  place(doc);
  root.setExtras({});
  const primitives = root.listMeshes().flatMap((mesh) => mesh.listPrimitives());
  for (const property of [root.listScenes(), root.listNodes(), root.listMeshes(), primitives, root.listMaterials(), root.listTextures(), root.listAccessors(), root.listBuffers()].flat()) {
    property.setName('').setExtras({});
  }
}

async function open(file: Blob): Promise<Opened> {
  step('Reading');
  const head = new DataView(await file.slice(0, 4).arrayBuffer());
  if (head.byteLength < 4 || head.getUint32(0, true) !== 0x46546c67) throw new Error('This file is not a GLB');
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
  const doc = await io.readBinary(new Uint8Array(await file.arrayBuffer())).catch((error: unknown) => {
    throw new Error(/draco/i.test(String(error)) ? 'This file is packed with Draco. Export it without compression.' : 'This GLB cannot be read');
  });
  credit = readCredit(doc);
  await clean(doc);
  scan = doc;
  return { size: boundsOf(doc).size };
}

async function shrinkTextures(doc: Document) {
  const textures = doc.getRoot().listTextures();
  if (!textures.length) return;
  if (textures.length > MAX_TEXTURES) throw new Error(`This scan has more than ${MAX_TEXTURES} textures`);
  const sizes = textures.map((texture) => texture.getSize() ?? [0, 0]);
  if (sizes.some(([width, height]) => !width || !height)) throw new Error('A texture of this scan cannot be read');
  let side = TEXTURE_SIDE;
  const fit = ([width, height]: number[]) => {
    const scale = Math.min(1, side / Math.max(width!, height!));
    return [Math.max(1, Math.round(width! * scale)), Math.max(1, Math.round(height! * scale))] as const;
  };
  while (sizes.map(fit).reduce((sum, [width, height]) => sum + width * height, 0) > TEXTURE_PIXELS) side /= 2;
  // One after the other, because each is unpacked in full.
  for (const [at, texture] of textures.entries()) {
    step(`Textures ${at + 1} of ${textures.length}`);
    const [width, height] = fit(sizes[at]!);
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(texture.getImage()!)], { type: texture.getMimeType() }), {
      resizeWidth: width, resizeHeight: height, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
    }).catch(() => { throw new Error('A texture of this scan cannot be read'); });
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const picture = await toWebP(canvas, 82);
    canvas.width = canvas.height = 1;
    texture.setImage(new Uint8Array(await picture.arrayBuffer())).setMimeType(picture.type).setURI('');
  }
  doc.createExtension(EXTTextureWebP).setRequired(true);
}

async function shrink(doc: Document) {
  await shrinkTextures(doc);
  step('Triangles');
  await doc.transform(dedup({ propertyTypes: ['Material', 'Texture'] }), weld());
  for (const error of ERRORS) {
    const triangles = countTriangles(doc);
    if (triangles <= (error === ERRORS[0] ? WANTED_TRIANGLES : MAX_TRIANGLES)) break;
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: WANTED_TRIANGLES / triangles, error }));
  }
  if (countTriangles(doc) > MAX_TRIANGLES) throw new Error(`This scan cannot be reduced to ${MAX_TRIANGLES.toLocaleString('en')} triangles`);
}

async function pose({ height, tip }: { height: number; tip?: Tip }): Promise<Posed> {
  if (!scan) throw new Error('Choose the file again');
  if (!isShrunk) await shrink(scan);
  isShrunk = true;
  if (tip) place(scan, TIPS[tip]);
  step('Packing');
  const doc = cloneDocument(scan);
  const { least, most, size } = boundsOf(doc);
  if (!(size[1] > 0)) throw new Error('This shape is flat, so it has no height');
  const scale = height / size[1];
  const [x, y, z] = [-(least[0]! + most[0]!) / 2, -least[1]!, -(least[2]! + most[2]!) / 2].map((value) => value * scale) as Size3d;
  place(doc, [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, x, y, z, 1]);
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const glb = new Blob([new Uint8Array(await io.writeBinary(doc))], { type: SCAN_TYPE });
  return { glb, size: size.map((value) => value * scale) as Size3d, credit };
}

onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    answer('file' in data ? { opened: await open(data.file) } : { posed: await pose(data) });
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : String(error) });
  }
};
