import wasmUrl from 'zxing-wasm/writer/zxing_writer.wasm?url';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';

prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

export async function barsOf(code: string) {
  const { symbol, error } = await writeBarcode(code.toUpperCase(), {
    format: 'Code128', scale: 1, addQuietZones: false, addHRT: false,
  });
  if (error) throw new Error(error);
  const start = Math.floor(symbol.height / 2) * symbol.width;
  return symbol.data.slice(start, start + symbol.width);
}
