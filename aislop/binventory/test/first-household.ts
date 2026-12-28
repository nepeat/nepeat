import { aroundAll, expect } from 'vitest';
import { FIRST, inHousehold } from '../src/server/households.js';

if (!expect.getState().testPath?.endsWith('/crossing.test.ts')) {
  aroundAll((runSuite) => inHousehold(FIRST, runSuite));
}
