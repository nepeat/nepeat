import { aroundAll, expect } from 'vitest';
import { FIRST, inHousehold } from '../src/server/households.js';

if (!/\/crossing[^/]*\.test\.ts$/.test(expect.getState().testPath ?? '')) {
  aroundAll((runSuite) => inHousehold(FIRST, runSuite));
}
