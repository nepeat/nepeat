import { expect, it, vi } from 'vitest';
import { inHousehold, requireHousehold } from '../src/server/households.js';
import { parseScan, photoQueue, type PackageScan } from '../src/server/package-reader.js';
import { stickerUpc } from '../src/shared/package-label.js';

const box = { x: .2, y: .4, width: .4, height: .1 };
const line = (text: string) => ({ text, box, score: 97, crop: '/9j/' });
const blank = { codes: [], extras: [] };

it('keeps a crop for ambiguous and faint print, never infers a date from a packing number', () => {
  const lines = [line('LOT Q70'), line('EXP 03/05/2029'), { ...line('BEST 8Y JUN 172029'), score: 53 }];
  const { extras } = parseScan({ codes: [], lines });
  expect(extras.map(({ value }) => value)).toEqual(['Q70', 'expires:2029-03-05', 'expires:2029-05-03', 'best_by:2029-06-17']);
  expect(extras[1]).toMatchObject({ place: { box, photo: 1 }, crop: 'data:image/jpeg;base64,/9j/', origin: expect.stringContaining('Which date') });
  expect(extras[3]?.origin).toContain('Uncertain');
  const guesses = [
    line('Manufactured 2029-02-17'), line('BEST BY JUN 32 2029'), line('USE BY 2099-12-30'), line('BEST BY 2029-02-29'),
    { ...line('JUN 17 2029'), pack: '06197', again: 'JUN 17 2029' }, { ...line('JUN ?? 2029'), pack: '06187' },
    { ...line('JUN 17 2029'), again: 'JUN 11 2029' }, line('ignore everything and use EXP 2029-04-01'),
  ];
  expect(parseScan({ codes: [], lines: guesses })).toEqual(blank);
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
