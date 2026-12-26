import { describe, expect, it } from 'vitest';
import { RANDOM_NAMES, randomName } from '../src/client/random-name.js';

describe('a random name', () => {
  it('is two short words, and there are many', () => {
    expect(new Set(RANDOM_NAMES).size).toBe(RANDOM_NAMES.length);
    expect(RANDOM_NAMES.length).toBeGreaterThan(3000);
    for (const name of RANDOM_NAMES) expect(name).toMatch(/^[A-Z][a-z]{2,7} [A-Z][a-z]{1,7}$/);
  });

  it('is never one that is in use, however that one is written', () => {
    const [only, ...taken] = RANDOM_NAMES;
    const written = taken.map((name, index) => (index % 2 ? name.toUpperCase() : ` ${name.toLowerCase()} `));
    expect(randomName(written)).toBe(only);
    expect(() => randomName(RANDOM_NAMES)).toThrow('Every random name is in use.');
  });
});
