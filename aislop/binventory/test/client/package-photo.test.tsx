// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../src/client/api.js';
import * as decoder from '../../src/client/decoder.js';
import { useLabelPhotos } from '../../src/client/label-photos.js';
import * as photos from '../../src/client/photos.js';
import { PACKAGE_FIELDS, type LabelReading } from '../../src/shared/label-values.js';

const empty: LabelReading = {
  findings: [], extras: [], guesses: [], products: [], existing: [], receiptPhotos: [], problems: [], isIncomplete: true,
};
const barcode = { text: '200000000004', format: 'UPCA', box: { x: 0, y: 0, width: 1, height: 1 } };
const crop = 'data:image/jpeg;base64,/9j/';

function Form() {
  const label = useLabelPhotos({
    fields: ['barcode', ...PACKAGE_FIELDS], needs: PACKAGE_FIELDS, submit: 'Add', onDecide: vi.fn(), contentOf: () => '',
  });
  return <>{label.panel}<output>{String(label.confirmed.usedClaude)}</output></>;
}

beforeEach(async () => {
  vi.spyOn(api, 'photoService').mockResolvedValue({ host: null });
  vi.spyOn(decoder, 'decodeAll').mockResolvedValue([]);
  vi.spyOn(photos, 'redrawPhoto').mockImplementation(async (photo) => ({ photo, shrunk: false }));
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${crypto.randomUUID()}`);
  await act(() => render(<Form />, document.body));
});
afterEach(() => {
  render(null, document.body);
  vi.restoreAllMocks();
});

async function photograph(name: string, expected: string) {
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([], name)] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(document.body.textContent).toContain(expected));
}

it('reads just the new photo without a Claude host and keeps earlier suggestions and code indexes', async () => {
  const read = vi.spyOn(api, 'readLabel').mockResolvedValueOnce(empty).mockResolvedValueOnce({
    ...empty, localCodes: [barcode], usedClaude: false,
    extras: [{ field: 'packageDate', value: 'best_by:2028-04', origin: 'Faint stamp. Check the date.', crop }],
  }).mockResolvedValueOnce(empty).mockResolvedValueOnce({
    ...empty, extras: [{ field: 'lotNumber', value: 'T-19' }], usedClaude: true,
  });
  await photograph('stamp.jpg', 'Faint stamp');
  expect(document.querySelector('output')!.textContent).toBe('false');
  await photograph('lot.jpg', 'T-19');
  expect(read.mock.calls.map(([mode, codes, photos]) => [mode, codes, photos?.length])).toEqual([
    ['package', [], undefined], ['package', [], 1], ['package', [barcode], undefined], ['package', [barcode], 1],
  ]);
  expect(read.mock.calls[3]![2]![0]).not.toBe(read.mock.calls[1]![2]![0]);
  expect(document.querySelector('output')!.textContent).toBe('true');
  expect(document.querySelector('.proposals img')!.getAttribute('src')).toBe(crop);
  expect(document.querySelectorAll('.proposals button[aria-pressed=true]')).toHaveLength(0);
  expect(document.querySelectorAll('.proposals li')).toHaveLength(3);
});

it('reads a retake when the date in a complete barcode was rejected', async () => {
  const gs1 = { ...barcode, text: '1729040310LOT-9', format: 'DataMatrix', gs1: true };
  vi.mocked(decoder.decodeAll).mockResolvedValueOnce([gs1]);
  const known: LabelReading = {
    ...empty, isIncomplete: false,
    extras: [{ field: 'packageDate', value: 'expires:2029-04-03' }, { field: 'lotNumber', value: 'LOT-9' }],
  };
  const read = vi.spyOn(api, 'readLabel').mockImplementation(async (_mode, _codes, photos) => photos?.length
    ? { ...known, extras: [...known.extras, { field: 'packageDate', value: 'expires:2029-04-30', crop }] }
    : known);
  await photograph('code.jpg', 'LOT-9');
  expect(read).toHaveBeenCalledTimes(1);
  await act(() => document.querySelector<HTMLButtonElement>('button[aria-label^="No, Package date"]')!.click());
  await photograph('stamp.jpg', 'Apr 30, 2029');
  expect(read.mock.calls.map(([, , photos]) => photos?.length)).toEqual([undefined, undefined, 1]);
  expect(document.querySelectorAll('.decided-no')).toHaveLength(1);
});

it('shows the new stamp when a barcode already gave the same date', async () => {
  const date = { field: 'packageDate', value: 'best_by:2029-04-03' } as const;
  const known = { ...empty, extras: [date] };
  vi.spyOn(api, 'readLabel').mockResolvedValueOnce(known).mockResolvedValueOnce(known)
    .mockResolvedValueOnce(known).mockResolvedValueOnce({
      ...empty, extras: [{ ...date, crop }, { field: 'lotNumber', value: 'T-19' }, date],
    });
  await photograph('code.jpg', 'Apr 3, 2029');
  await photograph('stamp.jpg', 'T-19');
  expect(document.querySelectorAll('.proposals li')).toHaveLength(2);
  expect(document.querySelector('.proposals img')?.getAttribute('src')).toBe(crop);
});

it('keeps factory stickers off the server even on a package form', async () => {
  const read = vi.spyOn(api, 'readLabel').mockResolvedValue(empty);
  vi.mocked(decoder.decodeAll).mockResolvedValue([{ ...barcode, format: 'Code39', text: 'ILODEMO004212' }]);
  await photograph('sticker.jpg', 'Nothing was found in that photo.');
  expect(document.querySelector('.label-photos .ticks')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(photos.redrawPhoto).not.toHaveBeenCalled();
});

it('offers a calculated UPC separately until the original barcode is available', async () => {
  vi.spyOn(api, 'readLabel').mockResolvedValue(empty);
  vi.mocked(decoder.decodeAll).mockResolvedValueOnce([{ ...barcode, gs1: true, format: 'Code128', text: '(92)002000000000000099' }]);
  await photograph('markdown.jpg', 'Worked out from a store sticker');
  expect(document.body.textContent).toContain(barcode.text);
  expect(document.body.textContent).not.toContain('(92)');
  vi.mocked(decoder.decodeAll).mockResolvedValueOnce([barcode]);
  await photograph('original.jpg', 'From a barcode.');
  expect(document.body.textContent).not.toContain('Worked out from a store sticker');
});
