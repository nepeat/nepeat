import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { completeCode, readAddressed } from '../src/shared/codes.js';
import { SEARCH_LIMIT, settle } from '../src/shared/match.js';
import type { Thing } from '../src/shared/types.js';
import { names, startApp, type TestApp } from './helpers.js';

let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const put = (code: string, name: string, { serial = '', tag = '', barcode = '', state = 'stored' } = {}) =>
  app.addOld(code, name, { serial_number: serial, asset_tag: tag, barcode, state });
const codes = async (query: string) => (await app.search(query)).map((thing) => thing.oldCode);

describe('close words in a typed search', () => {
  it('allows a single missing, extra, changed or swapped letter, and keeps ordinary matches first', async () => {
    const book = await app.add({ name: 'The Hobbit' });
    for (const query of ['hobit', 'HOBBBIT', 'hobbix', 'hobibt', 'the hobit']) {
      expect(await app.search(query)).toMatchObject([{ id: book.id, closeMatch: query.includes(' ') ? 'the hobbit' : 'hobbit' }]);
    }
    expect(await app.search('hobet')).toEqual([]);
    const other = await app.add({ name: 'Hobitron' });
    expect(await app.search('hobit')).toEqual([other, { ...book, closeMatch: 'hobbit' }]);
    const same = await app.add({ name: 'Hobit' });
    expect(await app.search('hobit')).toEqual([same, other]);
  });

  it('uses type, vendor and place names, not numbers, notes or scans', async () => {
    const book = await app.add({
      name: 'Small book', description: 'Triangle', serialNumber: 'Midnight', assetTag: 'Sunshine', barcode: 'Aquarium',
      identifiers: ['Woodland'], product: { vendor: 'Example', name: 'Hobbit', partNumbers: ['Marigold'] },
    });
    const room = await app.add({ type: 'location', name: 'Library' });
    for (const query of ['examplr', 'hobit', 'small hobit']) expect((await app.search(query))[0]?.id).toBe(book.id);
    expect(await app.search('libray')).toMatchObject([{ id: room.id, closeMatch: 'library' }]);
    for (const query of ['boq', 'hobit1', '#hobit', 'midnigt', 'sunshne', 'aquarum', 'woodlnd', 'marigld', 'triagle']) {
      expect(await app.search(query), query).toEqual([]);
    }
    expect(await app.scan('hobit')).toEqual([]);
    expect(await app.get('/api/search?q=hobit&scanned')).toEqual([]);
    expect(await (await app.send('POST', '/api/search', { query: 'hobit', scanned: true })).json()).toEqual([]);
    const tagged = await app.add({ name: 'Reader', assetTag: 'HOBIT' });
    expect(await app.search('hobit')).toEqual([tagged]);
  });
});

describe('part of an old code', () => {
  it.each(['14', '014', '0014', 'bin14', 'BIN14', 'bin 14', 'bin-14', 'bin-01', 'BIN-0', '1', 'BIN-014'])(
    'finds BIN-014 from %s',
    async (typed) => {
      await put('BIN-014', 'Winter gear');
      await put('BIN-020', 'Camping');
      expect((await codes(typed))[0]).toBe('BIN-014');
    },
  );

  it('keeps to the kind of code when the prefix is typed', async () => {
    await put('BIN-014', 'Winter gear');
    await put('ITM-0014', 'Tent');
    expect(await codes('14')).toEqual(['BIN-014', 'ITM-0014']);
    expect(await codes('itm14')).toEqual(['ITM-0014']);
    expect(await codes('bin14')).toEqual(['BIN-014']);
  });

  it('puts the same number first, then codes that start with it, then names, then the rest', async () => {
    await put('ITM-0001', 'Charger', { serial: 'X-9914' });
    await put('ITM-0002', '14 mm socket');
    await put('BIN-114', 'Paint');
    await put('BIN-141', 'Rope');
    await put('BIN-140', 'Tarps');
    await put('ITM-0014', 'Tent');
    await put('BIN-014', 'Winter gear');
    expect(await codes('14')).toEqual([
      'BIN-014',
      'ITM-0014',
      'BIN-140',
      'BIN-141',
      'ITM-0002',
      'BIN-114',
      'ITM-0001',
    ]);
  });

  it('still finds names, serial numbers, asset tags and barcodes', async () => {
    await put('ITM-0001', 'Drill', { serial: 'DR-550', tag: 'HOME-7', barcode: '012345678905' });
    await put('ITM-0002', 'Saw');
    for (const typed of ['dril', 'dr-55', 'DR550', 'home-7', '0123456']) expect(await codes(typed)).toEqual(['ITM-0001']);
  });

  it('finds serial numbers pasted with spaces from a document in searches and scans', async () => {
    const serial = 'NBP\u00a02000\u202f00\u20033\u30003\tA';
    await put('ITM-0001', 'Lantern', { serial });
    expect(await codes('Lantern NBP2000')).toEqual(['ITM-0001']);
    for (const number of ['NBP20000033A', 'nbp 2000-0033:a', serial]) {
      expect(await codes(number)).toEqual(['ITM-0001']);
      expect(await app.scan(number)).toMatchObject([{ serialNumber: serial }]);
    }
  });

  it('ignores upper and lower case in accented letters too, and sorts without it', async () => {
    await put('ITM-0001', 'zinc screws', { tag: 'Größe-1' });
    await put('ITM-0002', 'Crème brûlée torch');
    await put('ITM-0003', 'Éclair tray');
    await put('ITM-0004', 'Anchor screws');
    expect(await codes('CRÈME BRÛLÉE')).toEqual(['ITM-0002']);
    expect(await codes('éclair')).toEqual(['ITM-0003']);
    expect(await codes('screws')).toEqual(['ITM-0004', 'ITM-0001']);
    expect((await app.scan('GRÖßE-1')).map((thing) => thing.oldCode)).toEqual(['ITM-0001']);
    expect((await app.send('POST', '/api/things', { name: 'Copy', assetTag: 'größe-1' })).status).toBe(409);
  });

  it('finds a thing by its vendor, type, parts, numbers, attributes and shelf, right after one of them was changed', async () => {
    const shelf = await app.add({ type: 'bin', name: 'Pantry' });
    const lamp = await app.add({ name: 'Lamp', parent: shelf.id, serialNumber: 'SN-1' });
    const other = await app.add({ name: 'Kettle', parent: shelf.id });
    const vendor = (await app.db.first<{ id: number }>("INSERT INTO vendors (name, created_at) VALUES ('Globex', 0) RETURNING id"))!.id;
    const product = (await app.db.first<{ id: number }>("INSERT INTO products (vendor, name, model, created_at) VALUES (?, 'Floor light', 'GL7', 0) RETURNING id", vendor))!.id;
    await app.db.run('UPDATE things SET product = ? WHERE id = ?', product, lamp.id);
    const note = (await app.db.first<{ id: number }>("INSERT INTO attributes (name, name_key, type) VALUES ('Note', 'note', 'text') RETURNING id"))!.id;
    const found = async (query: string) => (await app.search(query)).map(({ name }) => name);
    const changes: [found: string, gone: string, sql: string, ...values: (string | number)[]][] = [
      ['initech', 'globex', "UPDATE vendors SET name = 'Initech' WHERE id = ?", vendor],
      ['ceiling', 'floor', "UPDATE products SET name = 'Ceiling light' WHERE id = ?", product],
      ['gl8', 'gl7', "UPDATE products SET model = 'GL8' WHERE id = ?", product],
      ['q-77', 'q-78', "INSERT INTO part_numbers (product, value, plain) VALUES (?, 'Q-77', 'q77')", product],
      ['z10', 'z11', "INSERT INTO identifiers (thing_id, value, plain) VALUES (?, 'Z-10', 'z10')", lamp.id],
      ['window', 'door', "INSERT INTO thing_attributes (thing_id, attribute_id, value) VALUES (?, ?, 'By the window')", lamp.id, note],
      ['host-3', 'host-4', "INSERT INTO factory_logins (thing_id, hostname, revision) VALUES (?, 'HOST-3', 'a')", lamp.id],
      ['sn20', 'sn1', "UPDATE things SET serial_number = 'SN-20' WHERE id = ?", lamp.id],
    ];
    for (const [now, before, sql, ...values] of changes) {
      await app.search(now);
      await app.db.run(sql, ...values);
      expect([now, await found(now), await found(before)]).toEqual([now, ['Lamp'], []]);
    }
    expect(await found('initech window q77 sn20 lamp')).toEqual(['Lamp']);

    await app.db.run("UPDATE things SET tier = 0 WHERE id = ?", shelf.id);
    const level = await app.add({ type: 'bin', name: 'Upper' });
    await app.db.run('UPDATE things SET tier = 2, portable = 0, parent_id = ? WHERE id = ?', shelf.id, level.id);
    expect(await found('pantry, upper')).toEqual(['Upper']);
    await app.db.run("UPDATE things SET name = 'Larder' WHERE id = ?", shelf.id);
    expect([await found('larder upper'), await found('pantry upper'), await found('larder kettle'), other.name]).toEqual([['Upper'], [], [], 'Kettle']);
  });

  it('finds nothing for a character that cannot be stored', async () => {
    await put('ITM-0001', 'Drill');
    expect(await app.search('\0')).toEqual([]);
    expect(await app.scan('\0')).toEqual([]);
  });

  it('lists what is sold last, unless its number was typed', async () => {
    await put('ITM-0007', 'Lamp', { state: 'sold' });
    await put('ITM-0070', 'Lamp shade');
    expect(await codes('lamp s')).toEqual(['ITM-0070']);
    expect(await codes('lam')).toEqual(['ITM-0070', 'ITM-0007']);
    expect(await codes('7')).toEqual(['ITM-0007', 'ITM-0070']);
  });

  it('stops at the limit', async () => {
    for (let number = 1; number <= SEARCH_LIMIT + 5; number++) {
      await put(`BIN-${String(number).padStart(3, '0')}`, `Tote ${number}`);
    }
    expect(await codes('tote')).toHaveLength(SEARCH_LIMIT);
  });
});

describe('a complete old code', () => {
  it.each([
    ['BIN-014', 'BIN-014'],
    [' bin014 ', 'BIN-014'],
    ['https://old-host.example.com/BIN-014', 'BIN-014'],
    ['itm-0007', 'ITM-0007'],
    ['BIN-1234', 'BIN-1234'],
    ['14', null],
    ['bin14', null],
    ['bin-01', null],
    ['ITM-014', null],
    ['BIN-0014', null],
  ])('%s is %s', (typed, code) => expect(completeCode(typed)).toBe(code));
});

describe('an old short code', () => {
  const host = 'binventory.example.com';
  const APP = `HTTPS://${host.toUpperCase()}`;

  it.each([
    ['ITM-0001', 'i1'],
    ['BIN-001', 'b1'],
    ['BIN-1234', 'b1234'],
    ['ITM-123456789', 'i123456789'],
  ])('is read as %s from %s in an address', (code, short) => {
    expect([readAddressed(short), readAddressed(short.toUpperCase())]).toEqual([code, code]);
  });

  it.each([
    [`${APP}/I1`, 'ITM-0001'],
    [`${APP}/B1234`, 'BIN-1234'],
    ['https://binventory.example.com/b12/', 'BIN-012'],
    ['https://other.example.com/B1234', null],
    ['https://binventory.example.com/files/B1234', null],
    ['B1234', null],
    ['I12345', null],
  ])('in %s is complete as %s', (scanned, code) => expect(completeCode(scanned, host)).toBe(code));

  it('is found when it is scanned as an address of the app, and not when it is a bare barcode', async () => {
    await put('BIN-1234', 'Winter gear');
    await put('ITM-0001', 'Drill');
    const scanned = async (text: string) => (await app.scan(text)).map((thing) => thing.oldCode);
    expect(await scanned(`${APP}/B1234`)).toEqual(['BIN-1234']);
    expect(await scanned(`${APP}/I1`)).toEqual(['ITM-0001']);
    expect(await scanned('https://other.example.com/B1234')).toEqual([]);
    expect(await scanned('B1234')).toEqual([]);

    const search = async (text: string) =>
      (await app.get<Thing[]>(`/api/search?q=${encodeURIComponent(text)}&scanned`)).map(({ oldCode }) => oldCode);
    expect(await search('B1234')).toEqual([]);
    expect(await search('I1')).toEqual([]);
    expect(await search(`${APP}/B1234`)).toEqual(['BIN-1234']);
  });

  it('lets a serial number win over it when scanned', async () => {
    await put('BIN-1234', 'Winter gear');
    await put('ITM-0009', 'Drill', { serial: 'B1234' });
    const things = await app.search('B1234');
    expect(settle('B1234', things, { scanned: true, host })?.oldCode).toBe('ITM-0009');
    expect(settle('B1234', things, { host })).toBeNull();
  });

  it('lists the same number first when it is typed, and never chooses it', async () => {
    await put('ITM-0010', 'Saw');
    await put('ITM-0021', 'Vitamin i1');
    await put('ITM-0001', 'Drill');
    await put('BIN-112', 'Rope');
    await put('BIN-012', 'Tarps');
    await put('ITM-0012', 'Tent');
    expect((await codes('i1'))[0]).toBe('ITM-0001');
    expect(await codes('b12')).toEqual(['BIN-012', 'BIN-112']);
    for (const typed of ['i1', 'I1', 'b12', 'B12']) expect(settle(typed, await app.search(typed), { host })).toBeNull();
  });
});

describe('what goes straight through', () => {
  it('asks when a scanned pole barcode is also a maker number, but a full QR address still opens the place', async () => {
    const place = await app.add({ name: 'Studio', type: 'location' });
    const code = place.code.toUpperCase();
    const drill = await app.add({ name: 'Drill', serialNumber: code });
    const matches = await app.scan(code);
    expect(matches.map(({ id }) => id).sort()).toEqual([place.id, drill.id].sort());
    expect(settle(code, matches, { scanned: true, prefer: (thing) => thing.id === place.id })).toBeNull();
    const url = `https://gear.example.org/${code}`;
    expect(settle(url, await app.search(url), { scanned: true })?.id).toBe(place.id);
    expect((await app.scan(url)).map(({ id }) => id)).toEqual([place.id]);
  });

  const decide = async (text: string, options = {}) => settle(text, await app.search(text), options)?.oldCode ?? null;

  it('takes a complete code, serial number, asset tag or barcode', async () => {
    await put('BIN-014', 'Winter gear');
    await put('ITM-0001', 'Drill', { serial: 'DR-555', tag: 'HOME-7', barcode: '012345678905' });
    for (const text of ['BIN-014', 'bin014', 'https://old-host.example.com/BIN-014']) expect(await decide(text)).toBe('BIN-014');
    for (const text of ['dr-555', 'HOME-7', '012345678905']) expect(await decide(text)).toBe('ITM-0001');
  });

  it('never takes part of a code or a name, even with one match', async () => {
    await put('BIN-014', 'Winter gear');
    for (const text of ['14', '014', 'bin14', 'bin-01', 'BIN-14', 'winter', 'Winter gear']) {
      expect(names(await app.search(text))).toEqual(['Winter gear']);
      expect(await decide(text)).toBeNull();
    }
  });

  it('asks when a typed asset tag is also part of a code, and trusts a scan', async () => {
    await put('BIN-014', 'Winter gear');
    await put('ITM-0003', 'Drill', { tag: '14' });
    expect(await decide('14')).toBeNull();
    expect(await decide('14', { scanned: true })).toBe('ITM-0003');
  });

  it('asks when several things share a barcode, unless one is preferred', async () => {
    await put('ITM-0001', 'Cat food, pantry', { barcode: '012345678905' });
    await put('ITM-0002', 'Cat food, basement', { barcode: '012345678905' });
    expect(await decide('012345678905', { scanned: true })).toBeNull();
    const prefer = (thing: Thing) => thing.oldCode === 'ITM-0002';
    expect(await decide('012345678905', { scanned: true, prefer })).toBe('ITM-0002');
  });

  it('asks when two things in the same count are both preferred for one barcode', async () => {
    await put('ITM-0001', 'Blue spool', { barcode: 'SPOOL' });
    await put('ITM-0002', 'Red spool', { barcode: 'SPOOL' });
    expect(await decide('SPOOL', { scanned: true, prefer: () => true })).toBeNull();
  });

  it('takes nothing for a code that does not exist', async () => {
    await put('BIN-014', 'Winter gear');
    expect(await decide('BIN-999')).toBeNull();
  });
});
