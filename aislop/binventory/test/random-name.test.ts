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

  it('is not one that several shelves have with a number after it', () => {
    const [only, ...taken] = RANDOM_NAMES;
    expect(randomName(taken.map((name, index) => `${name} ${index + 1}`))).toBe(only);
  });

  it('comes from two lists without a word in common, and has a swear word about once in ten', () => {
    const [first, second] = [0, 1].map((at) => new Set(RANDOM_NAMES.map((name) => name.split(' ')[at]!))) as [Set<string>, Set<string>];
    expect([...first].filter((word) => second.has(word))).toEqual([]);
    expect([first.size >= 200, second.size >= 250]).toEqual([true, true]);
    expect(RANDOM_NAMES).toEqual(expect.arrayContaining(['Fucking Catboy', 'Fucking Catgirl', 'Sleepy Walrus']));
    const swearing = RANDOM_NAMES.filter((name) => /fuck|shit|damn|dammit|crap|ass\b|pissed|effing|sweary|bastard|hell\b|turd/i.test(name));
    expect(swearing.length / RANDOM_NAMES.length).toBeCloseTo(0.1, 1);
  });
});
