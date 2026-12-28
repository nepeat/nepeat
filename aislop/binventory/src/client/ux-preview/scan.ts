import type { Scan3d } from '../../shared/scan3d.js';
import can from './can.glb?url';
import still from './can.webp';

export const readCan = async () => (await fetch(can)).blob();
export const SCAN: Scan3d = {
  id: `..${can}`, still: `..${still}`, size: [0.0758, 0.11, 0.0758],
  credit: { title: 'Pumpkin & Thunder', author: 'Robin (https://example.com/robin)', license: 'CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)', source: 'https://example.com/cans/1' },
};
