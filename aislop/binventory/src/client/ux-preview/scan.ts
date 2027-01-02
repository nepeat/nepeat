import type { Scan3d } from '../../shared/scan3d.js';
import can from './can.glb?url';
import still from './can.webp';

export const readCan = async () => (await fetch(can)).blob();
export const SCAN: Scan3d = {
  id: `..${can}`, still: `..${still}`, size: [0.0758, 0.11, 0.0758],
  credit: {
    title: 'Example title', author: 'Example author (https://example.com/author)', license: 'Example license (https://example.com/license)',
    source: 'https://example.com/scan', copyright: 'Example owner',
  },
};
