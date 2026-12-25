import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

const OPTIONS: ReaderOptions = { tryHarder: true, maxNumberOfSymbols: 1 };

export async function decode(image: ImageData | Blob): Promise<string | null> {
  const [result] = await readBarcodes(image, OPTIONS);
  return result?.isValid ? result.text.trim() : null;
}
