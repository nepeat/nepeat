import type { Scanner } from '../protocol/types.js';

export async function simulatedScanner(): Promise<Scanner> {
  throw new Error('The simulated scanner is not built yet');
}
