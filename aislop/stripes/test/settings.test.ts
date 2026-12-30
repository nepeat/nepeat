import { describe, expect, test } from 'vitest';
import { Silent, type Attribute, type Scanner, type ScannerEvents } from '../src/protocol/types.js';
import { compare, defaults, exportProfile, importProfile, loadProfiles, profileFrom, saveProfiles, STORE, valuesOf, type Profile } from '../src/settings/profiles.js';
import { applyProfile, changeSetting, Gone, readAll } from '../src/settings/settings.js';
import { matches, settingFor, ssiNumber } from '../src/settings/values.js';

const CODE_39 = 0;
const CODE_128 = 8;
const VOLUME = 140;
const HOST_TYPE = 383;
const WORD = 366;
const UNKNOWN = 9000;

interface Options {
  /** Attributes whose writes are accepted and not kept. */
  deaf?: number[];
  /** The layout of W and D that this scanner reads right; the other stores something else. */
  plain?: boolean;
  /** The scanner goes away when this attribute is written. */
  leaves?: number;
}

function fakeScanner(attributes: Attribute[], { deaf = [], plain = true, leaves }: Options = {}) {
  const held = new Map(attributes.map(one => [one.id, one]));
  const writes: [number, unknown, boolean][] = [];
  const closers = new Set<() => void>();
  let gone = false;
  const reach = () => { if (gone) throw new Silent('management'); };
  const scanner = {
    on(event: keyof ScannerEvents, listener: () => void) {
      if (event === 'close') closers.add(listener);
      return () => void closers.delete(listener);
    },
    async listAttributes() { reach(); return [...held.keys()]; },
    async getAttributes(ids: number[]) {
      reach();
      return new Map(ids.flatMap(id => held.has(id) ? [[id, { ...held.get(id)! }]] : []));
    },
    async setAttribute(attribute: Attribute, store: boolean, layout = true) {
      reach();
      expect(store).toBe(true);
      writes.push([attribute.id, attribute.value, layout]);
      if (attribute.id === leaves) {
        gone = true;
        for (const close of closers) close();
        throw new Error('The connection is closed');
      }
      if (deaf.includes(attribute.id)) return;
      const wrong = (attribute.type === 'W' || attribute.type === 'D') && layout !== plain;
      held.set(attribute.id, { ...attribute, value: wrong ? (attribute.value as number) >> 8 : attribute.value });
    },
  } as unknown as Scanner;
  return { scanner, held, writes };
}

const byte = (id: number, value: number): Attribute => ({ id, type: 'B', value });
const word = (value: number): Attribute => ({ id: WORD, type: 'W', value });
const profile = (values: Attribute[]): Profile => ({
  key: 'k', name: 'n', date: '2026-01-02T03:04:05.000Z', model: '', firmware: '', note: '',
  values: Object.fromEntries(values.map(({ id, type, value }) => [id, { type, value }])),
});

describe('readAll', () => {
  test('reads the catalogue and unknown attributes below 10000', async () => {
    const { scanner } = fakeScanner([byte(VOLUME, 1), byte(UNKNOWN, 2), byte(30012, 90)]);
    const steps: number[] = [];
    expect([...(await readAll(scanner, done => steps.push(done))).keys()]).toEqual([VOLUME, UNKNOWN]);
    expect(steps).toEqual([1, 2]);
  });

  test('stops when aborted', async () => {
    const { scanner } = fakeScanner([byte(VOLUME, 1), byte(UNKNOWN, 2)]);
    const abort = new AbortController();
    await expect(readAll(scanner, () => abort.abort(), abort.signal)).rejects.toThrow('abort');
  });
});

describe('changeSetting', () => {
  test('keeps the type of the scanner and returns the old value', async () => {
    const { scanner, held } = fakeScanner([byte(VOLUME, 1)]);
    expect(await changeSetting(scanner, settingFor(VOLUME), 2)).toMatchObject({ before: { value: 1 }, after: { type: 'B', value: 2 } });
    expect(held.get(VOLUME)!.value).toBe(2);
  });

  test('throws when the value is not taken', async () => {
    const { scanner, held } = fakeScanner([byte(VOLUME, 1)], { deaf: [VOLUME] });
    await expect(changeSetting(scanner, settingFor(VOLUME), 2)).rejects.toThrow('did not arrive');
    expect(held.get(VOLUME)!.value).toBe(1);
  });

  test('refuses a value that the type would cut, without writing', async () => {
    const { scanner, writes } = fakeScanner([byte(VOLUME, 1)]);
    await expect(changeSetting(scanner, settingFor(VOLUME), 256)).rejects.toThrow('does not fit');
    expect(writes).toEqual([]);
  });

  test('tries the other layout of a word and remembers it', async () => {
    const { scanner, held, writes } = fakeScanner([word(500)], { plain: false });
    await changeSetting(scanner, settingFor(WORD), 700);
    await changeSetting(scanner, settingFor(WORD), 900);
    expect(held.get(WORD)!.value).toBe(900);
    expect(writes).toEqual([[WORD, 700, true], [WORD, 700, false], [WORD, 900, false]]);
  });

  test('restores a word when neither layout arrives', async () => {
    const { scanner, held } = fakeScanner([word(500)]);
    const write = scanner.setAttribute.bind(scanner);
    scanner.setAttribute = (attribute, store) => write(attribute.value === 700 ? { ...attribute, value: 7 } : attribute, store, true);
    await expect(changeSetting(scanner, settingFor(WORD), 700)).rejects.toThrow(/did not arrive$/);
    expect(held.get(WORD)!.value).toBe(500);
  });

  test('a lost scanner is Gone', async () => {
    const { scanner } = fakeScanner([byte(VOLUME, 1)], { leaves: VOLUME });
    await expect(changeSetting(scanner, settingFor(VOLUME), 2)).rejects.toThrow(Gone);
  });

  test('losing the connection is expected after a change of the host type', async () => {
    const { scanner } = fakeScanner([byte(HOST_TYPE, 12)], { leaves: HOST_TYPE });
    expect(await changeSetting(scanner, settingFor(HOST_TYPE), 21)).toMatchObject({ disconnected: true, before: { value: 12 } });
  });
});

describe('applyProfile', () => {
  test('writes only differences, risks last, and goes on after a failure', async () => {
    const { scanner, writes } = fakeScanner([byte(HOST_TYPE, 12), byte(CODE_128, 1), byte(CODE_39, 1), byte(VOLUME, 1), byte(145, 1), byte(UNKNOWN, 1)], { deaf: [CODE_39] });
    const results = await applyProfile(scanner, profile([byte(HOST_TYPE, 21), byte(CODE_128, 0), byte(CODE_39, 0), byte(VOLUME, 2), byte(145, 1), byte(UNKNOWN, 2), byte(533, 1)]));
    expect(results.map(one => [one.id, one.status])).toEqual([
      [CODE_39, 'failed'], [VOLUME, 'written'], [145, 'same'], [UNKNOWN, 'skipped'], [CODE_128, 'written'], [HOST_TYPE, 'written'],
    ]);
    expect(writes.map(([id]) => id)).toEqual([CODE_39, VOLUME, CODE_128, HOST_TYPE]);
  });

  test('writes unknown attributes when asked and only the chosen ones', async () => {
    const { scanner, writes } = fakeScanner([byte(VOLUME, 1), byte(UNKNOWN, 1)]);
    await applyProfile(scanner, profile([byte(VOLUME, 2), byte(UNKNOWN, 2)]), { unknown: true, ids: new Set([UNKNOWN]) });
    expect(writes.map(([id]) => id)).toEqual([UNKNOWN]);
  });

  test('stops when the scanner is gone', async () => {
    const { scanner } = fakeScanner([byte(CODE_39, 1), byte(VOLUME, 1), byte(145, 1)], { leaves: VOLUME });
    const results = await applyProfile(scanner, profile([byte(CODE_39, 0), byte(VOLUME, 2), byte(145, 0)]));
    expect(results.map(one => one.status)).toEqual(['written', 'failed', 'not run']);
  });
});

function storage(): Storage {
  const kept = new Map<string, string>();
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } as Storage;
}

describe('profiles', () => {
  const values = new Map<number, Attribute>([
    [VOLUME, byte(VOLUME, 1)],
    [534, { id: 534, type: 'S', value: 'TEST0001' }],
    [607, { id: 607, type: 'S', value: 'Reader TEST0001' }],
    [UNKNOWN, { id: UNKNOWN, type: 'S', value: 'text' }],
    [6000, { id: 6000, type: 'X', value: 0 }],
  ]);
  const about = new Map<number, Attribute>([[533, { id: 533, type: 'S', value: 'DS2278-TEST ' }]]);

  test('holds the serial number only on request', () => {
    const plain = profileFrom(values, about, { name: 'a' });
    expect(plain).toMatchObject({ model: 'DS2278-TEST', values: { [VOLUME]: { type: 'B', value: 1 } } });
    expect(Object.keys(plain.values)).toEqual([String(VOLUME)]);
    expect(JSON.stringify(plain)).not.toContain('TEST0001');
    expect(profileFrom(values, about, { name: 'a', serial: true }).serial).toBe('TEST0001');
  });

  test('goes through a file and storage', () => {
    const made = profileFrom(values, about, { name: 'a', serial: true });
    const back = importProfile(exportProfile(made));
    expect(back.values).toEqual(made.values);
    expect(back.serial).toBeUndefined();
    const store = storage();
    saveProfiles(store, [made]);
    expect(loadProfiles(store)).toEqual([made]);
  });

  test.each([
    ['not JSON', '{', 'Not a JSON'],
    ['another file', '{"a":1}', 'Not a stripes'],
    ['a later version', '{"format":"stripes-profile","version":2}', 'another version'],
    ['too large', ' '.repeat(1_000_001), 'too large'],
    ['no values', JSON.stringify({ format: 'stripes-profile', version: 1, profile: { name: 'a' } }), 'Not a profile'],
    ['a value out of range', exportProfile(profile([byte(VOLUME, 300)])), 'Bad value'],
    ['an action', exportProfile(profile([{ id: 6000, type: 'X', value: 1 }])), 'Bad type'],
    ['a bad number', exportProfile({ ...profile([]), values: { [-1]: { type: 'B', value: 1 } } }), 'Bad attribute number'],
    ['a long name', exportProfile({ ...profile([]), name: 'x'.repeat(101) }), 'Bad name'],
  ])('import refuses %s', (_, text, message) => {
    expect(() => importProfile(text)).toThrow(message);
  });

  test('broken storage is set aside and the rest is read', () => {
    const store = storage();
    store.setItem(STORE, 'nonsense');
    expect(loadProfiles(store)).toEqual([]);
    expect(store.getItem(`${STORE}.broken`)).toBe('nonsense');
    store.setItem(STORE, JSON.stringify({ version: 1, profiles: [profile([]), { name: 5 }] }));
    expect(loadProfiles(store)).toHaveLength(1);
  });

  test('compare lists what differs and what one side lacks', () => {
    const rows = compare(valuesOf(profile([byte(VOLUME, 1), byte(CODE_39, 1)])), valuesOf(profile([byte(VOLUME, 2), byte(CODE_39, 1), byte(145, 1)])));
    expect(rows.map(row => [row.id, row.a?.value, row.b?.value])).toEqual([[VOLUME, 1, 2], [145, undefined, 1]]);
  });

  test('defaults follow the model', () => {
    expect(defaults('DS2278-TEST').get(128)!.value).toBe(1);
    expect(defaults('DS2208-TEST').get(128)!.value).toBe(0);
  });
});

test('search takes names, both spellings of the number, and values', () => {
  const setting = settingFor(558);
  expect(ssiNumber(558)).toBe('F1h 2Eh');
  for (const query of ['558', 'F1h 2Eh', 'f1h2eh', setting.name.slice(0, 5)]) expect(matches(query, setting)).toBe(true);
  expect(matches('F1h 2Fh', setting)).toBe(false);
  expect(matches('1234', settingFor(UNKNOWN), { type: 'W', value: 1234 })).toBe(true);
});
