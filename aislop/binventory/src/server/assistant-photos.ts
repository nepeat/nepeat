/// <reference types="vite/client" />
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { prepareZXingModule } from 'zxing-wasm/reader';
import { readCodes } from '../client/scanning/read.js';
import type { Picture, Sighting } from '../client/scanning/types.js';
import { clearAsin, isFnsku, isGtin, pieceLabel } from '../shared/amazon.js';
import { completeCode } from '../shared/codes.js';
import { readUbiquiti } from '../shared/units.js';
import { prepareAttachment } from './attachments.js';
import { fail } from './context.js';
import { MAX_FILE_BYTES } from './files.js';
import { requireHousehold } from './households.js';
import type { StoredFile } from './storage.js';
import { readPrint } from './unifi.js';

const SIDE = 2000;
const MAX_PIXELS = 25_000_000;
const MAX_CODES = 16;
const source = import.meta.url.endsWith('.ts');
const unreadable = () => fail(415, 'Choose a readable JPEG or PNG photo.');

export const barcodeArgs = z.strictObject({
  upload: z.string().min(1).max(256),
  crop: z.strictObject({
    x: z.int().min(0).lt(SIDE),
    y: z.int().min(0).lt(SIDE),
    width: z.int().positive().max(SIDE),
    height: z.int().positive().max(SIDE),
  }).optional().describe('Rectangle in pixels from the top left of the prepared photo, before rotating.'),
  angles: z.array(z.number().min(-360).max(360)).min(1).max(4).optional().describe('Clockwise degrees to try, e.g. [0, -12, 12].'),
});

type Upload = StoredFile & { contentType: string };
type Options = z.output<typeof barcodeArgs>;
type Code = Omit<Sighting, 'outline'> & { identifiers?: string[]; partNumbers?: string[]; fnsku?: boolean; vendor?: string; serialNumber?: string; model?: string };
type Job = { photo: Upload; scan?: Omit<Options, 'upload'> & { deadline?: number } };
type Result = Uint8Array<ArrayBuffer> | Code[] | { status: HTTPException['status']; message: string };

function dimensions(bytes: Buffer, png: boolean) {
  if (png) {
    if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') throw unreadable();
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] as const;
  }
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    while (bytes[at + 1] === 0xff) at++;
    const marker = bytes[at + 1]!;
    if (at + 4 > bytes.length || marker === 0xda || marker === 0xd9) break;
    const size = bytes.readUInt16BE(at + 2);
    if (size < 2 || at + 2 + size > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)] as const;
    }
    at += 2 + size;
  }
  throw unreadable();
}

function white(width: number, height: number) {
  const canvas = createCanvas(width, height);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, width, height);
  return pen;
}

async function resize(image: Image, orientation: number) {
  const scale = Math.min(1, SIDE / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const pen = orientation >= 5 ? white(h, w) : white(w, h);
  if (orientation >= 5) pen.transform(0, 1, 1, 0, 0, 0);
  if ([2, 3, 7, 8].includes(orientation)) pen.transform(-1, 0, 0, 1, w, 0);
  if ([3, 4, 6, 7].includes(orientation)) pen.transform(1, 0, 0, -1, 0, h);
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(image, 0, 0, w, h);
  return new Uint8Array(await pen.canvas.encode('jpeg', 85));
}

async function scanPhoto(image: Image, { crop, angles = [0], deadline = Date.now() + 4000 }: NonNullable<Job['scan']>) {
  const { x, y, width, height } = crop ?? { x: 0, y: 0, width: image.width, height: image.height };
  if (x + width > image.width || y + height > image.height) throw fail(400, 'The crop extends outside the photo.');
  const wasm = source
    ? await readFile(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm'))
    : Buffer.from((await import('zxing-wasm/reader/zxing_reader.wasm?url&inline')).default.split(',')[1]!, 'base64');
  await prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer }, fireImmediately: true });
  const found = new Map<string, Code>();
  let first: Picture | undefined;
  for (const angle of new Set(angles)) {
    const radians = angle * Math.PI / 180;
    const cos = Math.abs(Math.cos(radians));
    const sin = Math.abs(Math.sin(radians));
    const w = width * cos + height * sin;
    const h = width * sin + height * cos;
    const scale = Math.min(1, SIDE / Math.max(w, h));
    const pen = white(Math.round(w * scale), Math.round(h * scale));
    pen.translate(pen.canvas.width / 2, pen.canvas.height / 2);
    pen.rotate(radians);
    pen.scale(scale, scale);
    pen.drawImage(image, x, y, width, height, -width / 2, -height / 2, width, height);
    const pixels = pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height) as Picture;
    first ??= pixels;
    for (const { outline, ...result } of await readCodes(pixels, true)) {
      if (!result.code || result.raw.length > 512) continue;
      if (/^WIFI:|password|factory defaults|(?:^|[?;&])(?:pass|pwd)=/i.test(result.raw)) continue;
      const tag = readUbiquiti(result.raw);
      if (tag?.setupCode) result.code = result.raw = tag.serialNumber;
      const label = completeCode(result.raw);
      if (label && found.has(label) && !result.raw.includes('://')) continue;
      const piece = pieceLabel(result.raw);
      const product = tag ? null : piece?.gtin ?? clearAsin(result.raw) ?? (isGtin(result.code) ? result.code : null);
      found.set(label ?? `${result.format}:${result.raw}`, {
        ...result,
        ...(tag && { vendor: 'Ubiquiti', serialNumber: tag.serialNumber }),
        code: piece?.identifier ?? product ?? result.code,
        ...(piece && { identifiers: [piece.identifier] }),
        ...(product && { partNumbers: [product] }),
        ...(isFnsku(result.code) && { fnsku: true }),
      });
      if (found.size === MAX_CODES) return [...found.values()];
    }
  }
  const codes = [...found.values()];
  const devices = codes.filter((code) => code.serialNumber);
  const remaining = deadline - Date.now();
  if (first && remaining > 150 && (devices.length === 1 || !codes.length || codes.every((code) => code.partNumbers))) {
    const device = devices[0];
    const print = await readPrint(first, AbortSignal.timeout(remaining), device?.serialNumber);
    if (device && print?.model) device.model = print.model;
    if (!device && print?.serialNumber) codes.push({ ...print, format: 'Text', raw: print.serialNumber, code: print.serialNumber });
  }
  return codes;
}

async function processPhoto({ photo, scan }: Job) {
  const cleaned = await prepareAttachment(photo);
  const bytes = Buffer.from(await new Response(cleaned.body).arrayBuffer());
  const png = photo.contentType === 'image/png';
  const [width, height] = dimensions(bytes, png);
  if (!width || !height) throw unreadable();
  if (width * height > MAX_PIXELS || Math.max(width, height) > (scan ? SIDE : 10_000)) throw fail(413, 'That photo is too large.');
  const image = await loadImage(bytes).catch(() => { throw unreadable(); });
  if (scan) return scanPhoto(image, scan);
  const afterPngHeader = 33;
  const pngExif = png && bytes.toString('latin1', afterPngHeader + 4, afterPngHeader + 8) === 'eXIf';
  const minimalTiffValue = afterPngHeader + 8 + 18;
  return resize(image, pngExif ? bytes.readUInt16BE(minimalTiffValue) : 1);
}

if (parentPort && workerData?.photo) {
  const port = parentPort;
  void processPhoto(workerData as Job).then(
    (result) => port.postMessage(result),
    (error) => {
      const problem = error instanceof HTTPException ? error : fail(500, 'Could not process the photo.');
      port.postMessage({ status: problem.status, message: problem.message });
    },
  );
}

function requirePhoto({ size, contentType }: Upload) {
  if (!['image/jpeg', 'image/png'].includes(contentType)) throw unreadable();
  if (!Number.isSafeInteger(size) || size <= 0) throw fail(400, 'The photo size is missing or invalid.');
  if (size > MAX_FILE_BYTES) throw fail(413, 'Files can be at most 15 MB.');
}

const busy = new Set<number>();
async function run(job: Job) {
  const { body, size, contentType } = job.photo;
  requirePhoto(job.photo);
  const household = requireHousehold();
  if (busy.has(household)) throw fail(503, 'Another photo is being processed. Try again in a moment.');
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { photo: { body, size, contentType }, scan: job.scan },
    transferList: [body],
    execArgv: source ? ['--import', 'tsx'] : [],
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  busy.add(household);
  const answer = Promise.withResolvers<Result>();
  const timer = setTimeout(() => answer.reject(fail(503, 'Reading the photo took too long. Try a smaller photo or crop.')), 15_000);
  try {
    worker.once('message', answer.resolve);
    worker.once('error', answer.reject);
    worker.once('exit', () => answer.reject(fail(503, 'The photo worker stopped. Try a smaller photo.')));
    const result = await answer.promise;
    if ('status' in result) throw fail(result.status, result.message);
    return result;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
    busy.delete(household);
  }
}

export async function preparePhoto(upload: Upload): Promise<StoredFile> {
  requirePhoto(upload);
  // The worker and its time are for a photo that is all here. A slow line can take minutes.
  const body = new Blob([await new Response(upload.body).arrayBuffer()]).stream();
  const bytes = await run({ photo: { ...upload, body } });
  if (Array.isArray(bytes)) throw new Error('Expected a photo.');
  return { body: new Blob([bytes]).stream(), size: bytes.length };
}

export async function barcodes(file: StoredFile, { crop, angles }: Options): Promise<Code[]> {
  const scan = { crop, angles, ...(!source && { deadline: Date.now() + 4500 }) };
  const codes = await run({ photo: { ...file, contentType: 'image/jpeg' }, scan });
  if (!Array.isArray(codes)) throw new Error('Expected barcode results.');
  return codes;
}
