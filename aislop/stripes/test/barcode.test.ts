import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encode128, shortest128 } from '../src/barcode/code128.js';
import { qr } from '../src/barcode/qr.js';
import { group, settingCode } from '../src/barcode/setting-code.js';
import type { Setting } from '../src/data/catalogue.js';
import vectors from './vectors.json';

const name = (one: { param: number; value: number; pdf: string }) => `${one.pdf} ${one.param}=${one.value}`;

describe('setting barcodes against the guides', () => {
  it('has the symbol characters of every printed barcode, in one of the two printed styles', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(400);
    const other = vectors.filter(one => {
      const printed = JSON.stringify(one.codewords);
      return JSON.stringify(encode128(one.text, true)) !== printed && JSON.stringify(encode128(one.text, true, 'C')) !== printed;
    });
    expect(other.map(name)).toEqual([]);
  });

  it('gives the printed text for parameter and value, except where a guide prints a second form', () => {
    const differ = vectors.filter(one => settingCode(one.param, one.value, one.type as Setting['type']) !== one.text);
    expect(differ.map(name)).toEqual(['ds2208.pdf 146=26']);
  });

  it('computes only proven forms', () => {
    expect(settingCode(558, 361, 'word')).toBe('N022E0169');
    expect(settingCode(146, 40, 'byte')).toBe('2051028');
    expect(settingCode(2000, 1, 'flag')).toBe('N07D01');
    expect(settingCode(200, 1, 'byte')).toBeUndefined();
    expect(settingCode(558, 70000, 'word')).toBeUndefined();
    expect(settingCode(4096, 1, 'byte')).toBeUndefined();
  });

  it('groups only numbered codes', () => {
    expect(group(960, 'N03C0FF')).toBe('3C0FF');
    expect(group(1, '1000011')).toBeUndefined();
  });

  it('takes set C only where it saves', () => {
    expect(shortest128('N022E0168', true)).toEqual(encode128('N022E0168', true));
    expect(shortest128('F1010405013700010', true)).toEqual(encode128('F1010405013700010', true, 'C'));
  });
});

/* The matrices behind these hashes were read back with zxing-cpp. */
describe('QR', () => {
  const hash = (text: string, level: 'L' | 'M') => createHash('sha256').update(qr(text, level).map(row => row.map(Number).join('')).join('')).digest('hex').slice(0, 16);

  it('grows with the text', () => {
    expect(qr('stripes').length).toBe(21);
    expect(qr('x'.repeat(412), 'M').length).toBe(77);
    expect(() => qr('x'.repeat(413), 'M')).toThrow();
  });

  it('keeps the matrices that a reader decodes', () => {
    expect([hash('stripes', 'M'), hash('https://example.org/#'.repeat(6), 'L'), hash('ü'.repeat(150), 'M')]).toEqual(HASHES);
  });
});

const HASHES = ['80fd1f4d1f854780', 'de2bf92dd8a2dfa8', '99d1a0b5def1e9fd'];
