import { parentPort, workerData } from 'node:worker_threads';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Picture } from '../client/scanning/types.js';
import { contrast } from './unifi.js';

const image = await loadImage(Buffer.from(workerData as Uint8Array));
const { width, height } = image;
if (Math.min(width, height) >= 64) {
  const pen = createCanvas(width, height).getContext('2d');
  pen.drawImage(image, 0, 0);
  const pixels = contrast(pen.getImageData(0, 0, width, height) as Picture);
  parentPort!.postMessage({ width, height, pixels }, [pixels.buffer]);
}
