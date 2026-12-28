import wasmUrl from 'zxing-wasm/writer/zxing_writer.wasm?url';
import { prepareZXingModule } from 'zxing-wasm/writer';

prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });

export { barsOf } from '../../shared/bars.js';
