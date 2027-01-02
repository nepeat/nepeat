import { describe, expect, test } from 'vitest';
import { arrange, layout, emptySheet, readSheet, resolve, type Entry } from '../src/client/pages/codes-model.js';
import { allowed, command, COMMANDS, riskOf, settingById, SETTINGS, type Back } from '../src/data/catalogue.js';
import { SnapiScanner } from '../src/protocol/snapi.js';
import { Device } from '../src/sim/device.js';
import { exportProfile, importProfile, type Profile } from '../src/settings/profiles.js';
import { applyProfile, remaining } from '../src/settings/settings.js';
import { writable, type Value } from '../src/settings/values.js';

const profile = (values: Record<number, number>, model = ''): Profile => ({
  key: 'k', name: 'n', date: '2026-01-02T03:04:05.000Z', model, firmware: '', note: '',
  values: Object.fromEntries(Object.entries(values).map(([id, value]): [string, Value] => [id, { type: value > 0xff ? 'W' : 'B', value }])),
});

/** A scanner of its own, so that no test sees what another wrote. */
async function fresh(device = new Device()) {
  device.personality = 'documents';
  const scanner = new SnapiScanner(device.hid());
  await scanner.begin();
  return scanner;
}

const entries = [...SETTINGS, ...COMMANDS];
const steps = (back: Back | undefined) => Array.isArray(back) ? back : [];
const name = (one: typeof entries[number]) => 'key' in one ? one.key : one.id;

describe('the catalogue', () => {
  test('gives every risk a reason and a way back, and nothing else', () => {
    expect(entries.filter(one => one.risk !== 'none' && (!one.why || !one.back?.length)).map(name)).toEqual([]);
    expect(entries.filter(one => one.risk === 'none' && (one.why || one.back)).map(name)).toEqual([]);
  });

  test('has a barcode for every step back, and none of them stops setting barcodes', () => {
    for (const one of entries) {
      for (const step of steps(one.back)) {
        const code = resolve(step);
        expect(code, `${name(one)}: ${step}`).toBeDefined();
        expect(code!.mutes, `${name(one)}: ${step}`).toBeFalsy();
      }
    }
  });

  test('turns setting barcodes on first where they are off', () => {
    const mute = entries.filter(one => one.mutes);
    expect(mute.map(name)).toEqual([236, 1713, 'rs-232-rs-232-host-types-cute']);
    for (const one of mute) expect(steps(one.back)[0]).toEqual([236, 1]);
  });

  test.each([8, 14, 16, 136, 236, 400, 586, 588, 1713])('rates %i as a lockout', id => expect(settingById(id)!.risk).toBe('lockout'));
  test.each([1, 586])('has no risk in the usual value of %i', id => expect(riskOf(settingById(id)!, settingById(id)!.default)).toBe('none'));

  test('rates radio off, the CUTE host and the USB serial hosts', () => {
    expect(settingById(1354)!.risk).toBe('link');
    for (const key of ['host-usb-serial', 'host-ssi-serial', 'rs-232-rs-232-host-types-cute']) expect(command(key)!.risk).toBe('lockout');
  });

  test('takes its own defaults', () => {
    const bad = SETTINGS.flatMap(one => [one.default, ...Object.values(one.defaults ?? {})]
      .filter(value => typeof value === 'number' && !allowed(value, one)).map(value => `${one.id}=${value}`));
    expect(bad).toEqual([]);
  });

  test('holds only attributes that may be written', () => expect(SETTINGS.filter(one => !writable(one.id))).toEqual([]));
});

const NOT_SETTINGS = [533, 534, 535, 541, 614, 616, 6000, 6004, 10000, 12345, 20004, 25000, 30012, 65000];

describe('a file', () => {
  test('cannot bring what is not a setting', () => {
    const file = exportProfile(profile(Object.fromEntries([...NOT_SETTINGS, 140].map(id => [id, 1]))));
    expect(Object.keys(importProfile(file).values)).toEqual(['140']);
  });
});

describe('applying to the simulated scanner', () => {
  const run = async (values: Record<number, number>, model?: string) => {
    const scanner = await fresh();
    return { scanner, results: await applyProfile(scanner, profile(values, model), { unknown: true }) };
  };

  test('never writes identity, actions, statistics or firmware', async () => {
    const { results } = await run(Object.fromEntries(NOT_SETTINGS.map(id => [id, 1])));
    expect(results).toEqual([]);
  });

  test('skips a value outside the range or the options', async () => {
    const { results } = await run({ 136: 200, 140: 9, 8: 2 });
    expect(results.map(one => [one.id, one.status, one.message])).toEqual([140, 8, 136].map(id => [id, 'skipped', 'Not a listed value']));
  });

  test('writes the values that can cut the link last, the radio at the end', async () => {
    const { results } = await run({ 1354: 0, 383: 17, 960: 1, 8: 0, 140: 2 });
    expect(results.map(one => one.id)).toEqual([140, 8, 960, 383, 1354]);
  });

  test('keeps the defaults of the other model out', async () => {
    const { results } = await run({ 138: 9, 140: 2 }, 'DS2208-TEST');
    expect(results.map(one => [one.id, one.status])).toEqual([[138, 'skipped'], [140, 'written']]);
  });

  test('does not switch on two settings that exclude each other', async () => {
    const { results } = await run({ 13: 1, 17: 1 });
    expect(results.map(one => one.status)).toEqual(['written', 'failed']);
  });

  test('switches one off before the other on', async () => {
    const { scanner } = await run({ 604: 1 });
    const results = await applyProfile(scanner, profile({ 544: 1, 604: 2 }));
    expect(results.map(one => one.status)).toEqual(['written', 'written']);
  });

  test('says what is left after a lost link, and goes on with it', async () => {
    const device = new Device();
    const scanner = await fresh(device);
    const wanted = profile({ 140: 2, 145: 0, 8: 0 });
    const write = scanner.setAttribute.bind(scanner);
    scanner.setAttribute = async (...args) => {
      await write(...args);
      if (args[0].id === 140) await scanner.close();
    };
    const first = await applyProfile(scanner, wanted);
    expect(first.map(one => one.status)).toContain('not run');
    const left = remaining(wanted, first);
    expect(Object.keys(left)).toContain('8');
    const again = await applyProfile(await fresh(device), { values: left });
    expect(again.map(one => [one.id, one.status])).toEqual([[140, 'same'], [8, 'written']]);
  });
});

describe('sheets', () => {
  const sheet = (items: Entry[]) => ({ ...emptySheet(), items });

  test('put what turns setting barcodes off at the very end', () => {
    expect(arrange([[236, 0], ['host-usb-keyboard'], [383, 17], [8, 0], [140, 1], ['set-factory-defaults']]))
      .toEqual([['set-factory-defaults'], [140, 1], [8, 0], ['host-usb-keyboard'], [383, 17], [236, 0]]);
    expect(arrange([['rs-232-rs-232-host-types-cute'], [8, 1]])).toEqual([[8, 1], ['rs-232-rs-232-host-types-cute']]);
  });

  test('carry the way back and mark no risk on a safe value', () => {
    const [off, on] = layout(sheet([[8, 0], [8, 1]]))[0]!;
    expect(off).toMatchObject({ risk: 'lockout', back: [[8, 1]] });
    expect(on!.risk).toBe('none');
    expect(on!.why).toBeUndefined();
  });

  test('drop a command that lacks its digits', () => {
    expect(readSheet({ items: [['code128-length-one'], ['code128-length-one', '05']] }).items).toEqual([['code128-length-one', '05']]);
  });
});
