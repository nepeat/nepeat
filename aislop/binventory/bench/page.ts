import readerWasm from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { prepareZXingModule as prepareReader } from 'zxing-wasm/reader';
import writerWasm from 'zxing-wasm/writer/zxing_writer.wasm?url';
import { prepareZXingModule as prepareWriter } from 'zxing-wasm/writer';
import { buildCases, pictureOf, visiblePart } from './cases.js';
import { THIS_MODULE, ZXING, type Decoder } from './decoders.js';
import { createScorer, describeResults } from './suite.js';

interface NativeDetector {
  detect: (image: ImageData) => Promise<{ rawValue: string }[]>;
}
declare const BarcodeDetector:
  { new (options: { formats: string[] }): NativeDetector; getSupportedFormats: () => Promise<string[]> } | undefined;

async function openNative(): Promise<Decoder[]> {
  if (typeof BarcodeDetector === 'undefined') return [];
  const wanted = ['qr_code', 'data_matrix', 'aztec', 'code_128', 'code_39', 'upc_a', 'upc_e', 'ean_13', 'ean_8'];
  const supported = await BarcodeDetector.getSupportedFormats();
  const formats = wanted.filter((format) => supported.includes(format));
  if (formats.length === 0) return [];
  const detector = new BarcodeDetector({ formats });
  const read: Decoder['read'] = async ({ data, width, height }) =>
    (await detector.detect(new ImageData(data, width, height))).map(({ rawValue }) => rawValue);
  return [{ name: 'BarcodeDetector', prepare: visiblePart, read }];
}

prepareReader({ overrides: { locateFile: () => readerWasm } });
prepareWriter({ overrides: { locateFile: () => writerWasm } });

const progress = document.querySelector('#progress')!;
const results = document.querySelector('#results')!;
const canvas = document.querySelector('canvas')!;

const repeats = Number(new URLSearchParams(location.search).get('repeats') ?? 1);
const cases = buildCases(repeats, 100);
const scorer = createScorer([ZXING, ...(await openNative()), THIS_MODULE]);
for (const [at, test] of cases.entries()) {
  const picture = await pictureOf(test);
  const { data, width, height } = visiblePart(picture);
  Object.assign(canvas, { width, height });
  canvas.getContext('2d')!.putImageData(new ImageData(data, width, height), 0, 0);
  await scorer.add(test, picture);
  progress.textContent = `${at + 1} of ${cases.length} pictures`;
  await new Promise((resolve) => setTimeout(resolve));
}
progress.textContent = `Finished. ${navigator.userAgent}`;
results.textContent = describeResults(scorer.results, cases);
