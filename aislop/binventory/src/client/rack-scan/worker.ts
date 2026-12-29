import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { prepareZXingModule } from 'zxing-wasm/reader';
import { openRackImage } from '../photos.js';
import { readTiles } from './read.js';

prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

async function scan(file: Blob) {
  const image = await openRackImage(file);
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    return await readTiles(image.width, image.height, location.host, (x, y, w, h) => {
      canvas.width = w;
      canvas.height = h;
      context.fillStyle = 'white';
      context.fillRect(0, 0, w, h);
      context.drawImage(image, x, y, w, h, 0, 0, w, h);
      return context.getImageData(0, 0, w, h);
    }, (fraction, reading) => postMessage({ fraction, reading }));
  } finally {
    image.close();
  }
}

addEventListener('message', ({ data }: MessageEvent<Blob>) => {
  scan(data).then(result => postMessage(result), (error: unknown) => postMessage({ problem: String(error) }));
});
