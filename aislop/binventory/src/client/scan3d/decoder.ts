import { MeshoptDecoder } from 'meshoptimizer/decoder';

/** The viewer loads this as a script of its own and takes the decoder from the page. */
Object.assign(globalThis, { MeshoptDecoder });
