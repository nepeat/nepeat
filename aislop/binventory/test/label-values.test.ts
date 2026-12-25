import { expect, it } from 'vitest';
import { matchToCodes } from '../src/shared/label-values.js';

const match = (read: string, ...texts: string[]) =>
  matchToCodes(read, texts.map((text) => ({ text, format: 'Code128', box: { x: 0, y: 0, width: 1, height: 1 } })));

it('finds a number that is in a barcode, whatever separates its characters', () => {
  expect(match('dr 5550192', '012345678905', 'DR-5550192')).toEqual({ value: 'dr 5550192', codes: [1] });
  expect(match('5CG1234XYZ', 'S5CG1234XYZ')).toEqual({ value: '5CG1234XYZ', codes: [0] });
});

it('finds a part number inside a longer number, but not a few characters', () => {
  expect(match('0ABCDE', 'XX0ABCDE1234541P0A1BA04').codes).toEqual([0]);
  expect(match('A04', 'XX0ABCDE1234541P0A1BA04').codes).toEqual([]);
});

it('gives a Dell PPID its one form', () => {
  expect(match('XX-0ABCDE-12345-41P-0A1B-A04', 'XX0ABCDE1234541P0A1B')).toEqual({ value: 'XX0ABCDE1234541P0A1B', codes: [0] });
});

it('takes the barcode when only lookalikes differ', () => {
  expect(match('DR-555O19Z', 'DR-5550192')).toEqual({ value: 'DR-5550192', codes: [0], misread: 'DR-555O19Z' });
});

it('finds nothing for a number that no barcode has', () => {
  expect(match('DR-1', 'DR-2')).toEqual({ value: 'DR-1', codes: [] });
});
