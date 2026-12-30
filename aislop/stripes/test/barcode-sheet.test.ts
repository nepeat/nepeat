import { describe, expect, it } from 'vitest';
import { emptySheet, fromValues, layout, pack, resolve, unpack, type Sheet } from '../src/client/pages/codes-model.js';
import { COMMANDS, SETTINGS } from '../src/data/catalogue.js';

const sheet = (part: Partial<Sheet>): Sheet => ({ ...emptySheet(), ...part });

describe('codes and sheets', () => {
  it('has a barcode for every listed value and command', () => {
    const missing = SETTINGS.flatMap(setting => (setting.options ?? []).filter(option => !resolve([setting.id, option.value])).map(option => `${setting.id}=${option.value}`));
    expect(missing).toEqual([]);
    expect(COMMANDS.filter(command => !resolve([command.key]))).toEqual([]);
  });

  it('follows a typed value with its digits', () => {
    expect(resolve([223, 12])?.codes).toEqual(['N10DF2', 'A1', 'A2']);
    expect(resolve([223, 99])).toBeUndefined();
    expect(resolve(['code128-length-range', '455'])?.codes).toEqual(['F3010405013700010', 'A0', 'A4', 'A5', 'A5']);
  });

  it('takes only what differs from the defaults, host changes last', () => {
    const { items, skipped } = fromValues([{ id: 383, value: 17 }, { id: 558, value: 6 }, { id: 140, value: 1 }, { id: 209, value: 4 }, { id: 210, value: 55 }, { id: 533, value: 'DS2278' }]);
    expect(items).toEqual([['code128-length-range', '0455'], [140, 1], [383, 17]]);
    expect(skipped).toEqual([533]);
  });

  it('combines only safe numbered codes', () => {
    const pages = layout(sheet({ combine: true, items: [[558, 360], [559, 1], [383, 17], null, [1, 0]] }));
    expect(pages.map(cells => cells.map(cell => cell.codes))).toEqual([[['N022E016822F1'], ['N017F11']], [['1000010']]]);
    expect(pages[0]![0]!.untested).toBe(true);
  });

  it('travels in an address', () => {
    const one = sheet({ title: 'Ünit 3', reset: true, items: [[140, 1], null, ['restore-defaults']] });
    expect(unpack(pack(one))).toEqual({ ...one, items: [['restore-defaults'], [140, 1], null] });
    expect(() => unpack('bm8')).toThrow();
  });
});
