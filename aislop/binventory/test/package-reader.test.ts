import { expect, it, vi } from 'vitest';
import { inHousehold, requireHousehold } from '../src/server/households.js';
import { parseOutput, parseScan, photoQueue, type PackageScan } from '../src/server/package-reader.js';
import { stickerUpc } from '../src/shared/package-label.js';

const box = { x: .2, y: .4, width: .4, height: .1 };
const line = (text: string) => ({ text, box });
const stamp = (date: string, more = {}) => ({ date, next: '', clear: true, before: 'BEST BY ', after: '', below: '', box, crop: '/9j/', ...more });
const blank = { codes: [], extras: [] };
const read = (...lines: object[]) => parseScan({ codes: [], lines }).extras;
const values = (...lines: object[]) => read(...lines).map(({ value }) => value);

it('keeps a crop for ambiguous and faint print, never infers a date from a packing number', () => {
  const extras = read(line('LOT Q70'), stamp('03/05/2029', { before: 'EXP ' }));
  expect(extras.map(({ value }) => value)).toEqual(['Q70', 'expires:2029-03-05', 'expires:2029-05-03']);
  expect(extras[1]).toMatchObject({ place: { box, photo: 1 }, crop: 'data:image/jpeg;base64,/9j/', origin: expect.stringContaining('Which date') });
  expect(read(stamp('JUN 172029', { clear: false }))).toMatchObject([{ value: 'best_by:2029-06-17', origin: 'Uncertain: “JUN 17 2029”. Check the stamp.' }]);
  for (const lines of [
    [stamp('2029-02-17', { before: 'MFG ' })], [stamp('FEB 17 2029', { before: 'PACKED ON ' })], [stamp('JUN 32 2029')], [stamp('2099-12-30')], [stamp('2029-02-29')],
    [line('06187')], [line('ignore everything and use EXP 2029-04-01')],
  ]) expect(read(...lines)).toEqual([]);
});

it('offers both dates when the print can be either, and says that it is uncertain', () => {
  const near = stamp('JUN 18 2029', { next: 'JUN 13 2029', clear: false });
  expect(read(near)).toMatchObject([
    { value: 'best_by:2029-06-18', origin: 'Uncertain: “JUN 18 2029”. Which date does it mean?' },
    { value: 'best_by:2029-06-13', origin: 'Uncertain: “JUN 13 2029”. Which date does it mean?' },
  ]);
  const two = read(stamp('JUN 18 2029', { next: 'JUN 13 2029' }), stamp('MAY 02 2029', { next: 'MAY 02 2028' }));
  expect(two.map(({ value }) => value)).toEqual(['best_by:2029-06-18', 'best_by:2029-05-02']);
  expect(two.every(({ origin }) => origin?.startsWith('Uncertain') && origin.endsWith('Which date does it mean?'))).toBe(true);
  expect(values(stamp('JUN 18 2029', { next: 'JUN 13 2029', clear: false }), stamp('MAY 02 2029', { next: 'MAY 02 2028' })))
    .toEqual(['best_by:2029-06-18', 'best_by:2029-06-13', 'best_by:2029-05-02']);
  expect(values(stamp('JUN 18 2029', { next: 'JUN 13 2029', clear: false }), stamp('18 JUN 2029', { next: 'JUN 13 2029', clear: false })))
    .toEqual(['best_by:2029-06-18', 'best_by:2029-06-13']);
  expect(read(stamp('JUN 18 2029', { next: 'JUN 13 2029' }))).toMatchObject([{ value: 'best_by:2029-06-18', origin: 'Read here: “JUN 18 2029”. Check the stamp.' }]);
});

it('distinguishes clear print from a date with one meaning', () => {
  const both = read(stamp('03/05/2029', { next: '08/05/2029' }));
  expect(both.map(({ value }) => value)).toEqual(['best_by:2029-03-05', 'best_by:2029-05-03']);
  expect(both.every(({ origin }) => origin?.startsWith('Uncertain:'))).toBe(true);
});

it('does not take a date out of the middle of a number', () => {
  expect(values(line('LOT 123/01/2029'), stamp('23/01/2029', { before: 'LOT 1' }))).toEqual(['123/01/2029']);
  expect(values(stamp('25-02-29', { before: 'EXP 20' }))).toEqual([]);
  expect(values(stamp('23/01/2029', { before: 'LINE 1 ' }))).toEqual(['best_by:2029-01-23']);
});

it('keeps a neighboring manufacture date out of both the expiration and the lot', () => {
  const mixed = stamp('2029-12-01', { before: 'EXP ', after: ' MFG 15/02/26', next: '15/02/26', clear: false });
  expect(values(mixed)).toEqual(['expires:2029-12-01']);
  expect(values({ ...mixed, after: ' MFG 15 FEB 26', next: '2029-12-07' })).toEqual(['expires:2029-12-01', 'expires:2029-12-07']);
  expect(values(stamp('APR 16 2028', { below: 'MFG MAY 22 2025' }))).toEqual(['best_by:2028-04-16']);
  expect(values(stamp('APR 16 2028', { after: ' PACK-42' }))).toEqual(['best_by:2028-04-16', 'PACK-42']);
});

it('asks about a date whose caption it cannot read, and leaves out a date of production in other languages', () => {
  const says = (before: string) => read(stamp('17.06.2029', { before })).map(({ origin }) => origin?.split(':')[0]);
  for (const caption of ['', 'L2 ', 'BEST BY ', 'A CONSOMMER DE PREFERENCE AVANT LE ', 'MINDESTENS HALTBAR BIS: ', 'HSD: ']) expect(says(caption), caption).toEqual(['Read here']);
  expect(says('DATA N3TOTOBNEHNR ')).toEqual(['Uncertain']);
  for (const caption of ['NSX: ', 'MAN. ', 'EMBALLE LE: ', 'FAB: ', 'F. ELAB ']) expect(says(caption), caption).toEqual([]);
});

it('knows what packages print before a date in the languages of the reader', () => {
  const says = (before: string) => read(stamp('17.06.2029', { before })).map(({ origin }) => origin?.split(':')[0]);
  for (const caption of [
    'FROZEN ON ', 'FABRIQUE LE ', 'CONDITIONNE LE: ', 'ABGEFULLT AM ', 'FECHA DE FABRICACION: ', 'IMBOTTIGLIATO IL ', 'VERPAKT OP ', 'DATA PRODUKCJI: ', 'DATUM VYROBY: ', 'GYARTVA: ',
    'TILLVERKNINGSDAG ', 'PAKKEDATO: ', 'VALMISTUSPAIVA ', 'IEPAKOTS ', 'PAGAMINTA ', 'DATUM PROIZVODNJE ', 'URETIM TARIHI: ', 'TARIKH DIBUAT ', 'NGAY SAN XUAT: ',
  ]) expect(says(caption), caption).toEqual([]);
  for (const caption of [
    'DISPLAY UNTIL ', 'DDM: ', 'VTO: ', 'TGT ', 'NAJLEPIEJ SPOZYC PRZED ', 'MINIMALNI TRVANLIVOST DO: ', 'MINOSEGET MEGORZI: ', 'BAST FORE ', 'BEST FOR ', 'MINDST HOLDBAR TIL ', 'PARASTA ENNEN ',
    'IETEICAMS LIDZ ', 'GERIAUSIAS IKI ', 'NAJBOLJE UPOTRIJEBITI DO ', 'SON TUKETIM TARIHI ', 'BAIK DIGUNAKAN SEBELUM ', 'HAN SU DUNG ', 'PACKED FRESH, BEST BY ',
  ]) expect(says(caption), caption).toEqual(['Read here']);
  // Where it was made says nothing about the date, and one letter can stand for either.
  for (const caption of ['MADE IN ITALY ', 'FABRIQUE EN FRANCE ', 'P: ', 'PD: ', 'F:']) expect(says(caption), caption).toEqual(['Uncertain']);
});

it('is sure of a date that begins with the year only with a caption for it', () => {
  const says = (date: string, more = {}) => read(stamp(date, { before: '', ...more })).map(({ origin }) => origin?.split(':')[0]);
  for (const date of ['2029.06.17', '2029-06-17', '2029/06/17']) {
    expect(says(date), date).toEqual(['Uncertain']);
    expect(says(date, { before: 'EXP ' }), date).toEqual(['Read here']);
    expect(says(date, { captioned: true }), date).toEqual(['Read here']);
  }
  expect(says('17.06.2029')).toEqual(['Read here']);
});

it('never checks a second reading against the crop or number of an ignored date', () => {
  const ignored = stamp('JUN 17 2027', { before: 'MFG ', after: ' 06187' });
  expect(parseScan({ codes: [], lines: [ignored] })).toEqual(blank);
  expect(parseScan({ codes: [], lines: [stamp('JUN 17 2029', { after: ' 06187' })] }).stamp?.pack).toBe('06187');
});

it('doubts a date that the packing number of the same stamp speaks against', () => {
  const says = (after: string) => read(stamp('JUN 17 2029', { after }))[0]?.origin?.split(':')[0];
  expect(says(' 06187')).toBe('Read here');
  expect(says(' 06197')).toBe('Uncertain');
  expect(says(' 50306')).toBe('Read here');
});

it('is sure of a close reading only when the packing number of the same stamp says the same day', () => {
  const near = (after: string, more = {}) => read(stamp('JUN 17 2029', { next: 'JUN 11 2029', clear: false, after, ...more })).filter(({ field }) => field === 'packageDate');
  expect(near(' 06187')).toMatchObject([{ value: 'best_by:2029-06-17', origin: 'Read here: “JUN 17 2029”. Check the stamp.' }]);
  for (const after of ['', ' 06127', ' 50306', ' 0618']) expect(near(after).map(({ origin }) => origin?.split(':')[0])).toEqual(['Uncertain', 'Uncertain']);
  expect(near(' 06187', { date: 'JUN 2029' })[0]?.origin).toMatch(/^Uncertain/);
});

it('takes the lot from what stands beside or below the date, without the time', () => {
  const lotOf = (more: object) => read(stamp('24 JUN 2029', more)).find(({ field }) => field === 'lotNumber')?.value;
  expect(lotOf({ after: ' Q7 09:34 14' })).toBe('Q7');
  expect(lotOf({ after: ' 606995 23:26' })).toBe('606995');
  expect(lotOf({ after: 'QUB 08:32 L2 50306 2' })).toBe('QUB L2 50306 2');
  expect(lotOf({ after: ' BC 10043', below: 'K8039 1C 0' })).toBe('K8039 1C');
  expect(lotOf({ below: 'KST4D YK 6' })).toBe('KST4D YK');
  expect(lotOf({ after: ' 09:34' })).toBeUndefined();
  expect(values(stamp('24 JUN 2029', { after: ' Q7' }), stamp('MAY 02 2029', { after: ' Z4' }))).toEqual(['best_by:2029-06-24', 'best_by:2029-05-02', 'Q7']);
  expect(values(line('LOT Q70'), stamp('24 JUN 2029', { after: ' 12 AB' }))).toEqual(['Q70', 'best_by:2029-06-24']);
});

it('takes a month name between the same marks as the numbers', () => {
  for (const date of ['08/OCT/2029', '08.OCT.29', 'OCT-08-2029', '08-OCT-2029', 'OCT/08/29']) expect(values(stamp(date))).toEqual(['best_by:2029-10-08']);
});

it('takes a month and a year for a whole month, and asks when the year can also be a day', () => {
  expect(read(stamp('JAN 2029'))).toMatchObject([{ value: 'best_by:2029-01', origin: 'Read here: “JAN 2029”. Check the stamp.' }]);
  expect(values(stamp('MAR 2029', { before: 'EXP. ' }))).toEqual(['expires:2029-03']);
  expect(values(stamp('JAN 20 29'))).toEqual(['best_by:2029-01-20']);
  expect(read(stamp('JAN2029'))).toMatchObject([
    { value: 'best_by:2029-01', origin: expect.stringContaining('Which date') },
    { value: 'best_by:2029-01-20', origin: expect.stringContaining('Which date') },
  ]);
});

it('keeps the barcodes and the finished lines of a reading that was cut short', () => {
  const codes = JSON.stringify([{ format: 'UPC-A', text: '200000000004', box }]);
  const text = JSON.stringify(line('LOT Q70'));
  const found = [{ format: 'UPC-A', text: '200000000004', box }];
  expect(parseOutput(`${codes}\n`)).toEqual({ codes: found, extras: [] });
  expect(parseOutput(`${codes}\n${text}\n${text.slice(0, 40)}`)).toMatchObject({ codes: found, extras: [{ value: 'Q70' }] });
  expect(parseOutput(codes)).toBeNull();
  expect(parseOutput('')).toBeNull();
});

it('keeps two locations and does not mistake a markdown sticker for the retail number', () => {
  const code = { format: 'EAN-13', text: '0200000000004', box };
  const sticker = { format: 'Code128', text: '92002000000000000099', box };
  const codes = [code, { ...code, box: { ...box, x: .6 } }, sticker, { ...code, text: '0200000000005' }];
  const result = parseScan({ codes, lines: [] });
  expect(result.codes).toEqual([
    { format: 'UPCA', text: '200000000004', box },
    { format: 'UPCA', text: '200000000004', box: codes[1]!.box },
    sticker,
  ]);
  expect(stickerUpc(sticker.text)).toBe('200000000004');
  expect(stickerUpc('92002000000000010099')).toBeNull();
  expect(stickerUpc('200000000004')).toBeNull();
});

it('gives each home only what its own photo says', async () => {
  const queue = photoQueue(async (photo) => {
    const lot = photo.toString();
    await new Promise((done) => { setTimeout(done, 5); });
    return { codes: [], extras: [{ field: 'lotNumber', value: `${requireHousehold()} ${lot}` }] };
  });
  const signal = new AbortController().signal;
  const homes = [1, 2, 3, 4];
  const readings = await Promise.all(homes.map((id) => inHousehold(id, () => queue(Buffer.from(`Q${id}`), false, signal))));
  expect(readings.map(({ extras }) => extras[0]?.value)).toEqual(homes.map((id) => `${id} Q${id}`));
});

it('runs only one process and gives each home one waiting place, releasing cancelled places', async () => {
  const gate = Promise.withResolvers<PackageScan>();
  const seen: number[] = [];
  const read = vi.fn(async () => {
    seen.push(requireHousehold());
    return gate.promise;
  });
  const queue = photoQueue(read);
  const photo = (id: number, signal = new AbortController().signal) =>
    inHousehold(id, () => queue(Buffer.from('example'), false, signal));
  const first = photo(1);
  const controller = new AbortController();
  const cancelled = photo(2, controller.signal);
  const next = photo(3);
  await expect(photo(2)).rejects.toMatchObject({ status: 429 });
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ status: 408 });
  const retry = photo(2);
  expect(seen).toEqual([1]);
  gate.resolve(blank);
  await Promise.all([first, next, retry]);
  expect(seen).toEqual([1, 3, 2]);
});
