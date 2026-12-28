// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../src/client/api.js';
import { useLabelPhotos, type ConfirmField, type Proposal } from '../../src/client/label-photos.js';
import * as photos from '../../src/client/photos.js';
import * as pictures from '../../src/client/scanning/pictures.js';
import * as reader from '../../src/client/scanning/reader.js';
import { PACKAGE_FIELDS, type LabelReading } from '../../src/shared/label-values.js';
import { readGs1, readPrintedDate } from '../../src/shared/package-label.js';

const empty: LabelReading = {
  findings: [], extras: [], guesses: [], products: [], existing: [], receiptPhotos: [], problems: [], isIncomplete: true,
};
const label = { text: '172611081000-L', format: 'DataMatrix', gs1: true, box: { x: 0, y: 0, width: 1, height: 1 } };
const values = new Map<ConfirmField, string>();

function Form({ tracked }: { tracked: boolean }) {
  const fields: ConfirmField[] = ['name', 'description', 'quantity', 'barcode', ...(tracked ? PACKAGE_FIELDS : [])];
  const onDecide = ({ field, value, before }: Proposal, wanted: boolean) => values.set(field, wanted ? value : before ?? '');
  return useLabelPhotos({
    fields, needs: tracked ? PACKAGE_FIELDS : undefined, submit: 'Add', onDecide, contentOf: (field) => values.get(field) ?? '',
  }).panel;
}

beforeEach(() => {
  values.clear();
  vi.spyOn(api, 'photoService').mockResolvedValue({ host: 'example.test' });
  vi.spyOn(pictures, 'openPhoto').mockResolvedValue({ width: 640, height: 480, data: new Uint8ClampedArray() });
  vi.spyOn(reader, 'readPicture').mockResolvedValue([{
    code: label.text, raw: label.text, gs1: true, format: label.format, outline: [[0, 0], [640, 0], [640, 480], [0, 480]],
  }]);
  vi.spyOn(photos, 'redrawPhoto').mockResolvedValue({ photo: new Blob(), shrunk: false });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:package');
});
afterEach(() => {
  render(null, document.body);
  vi.restoreAllMocks();
});

async function photograph(tracked = true) {
  await act(() => render(<Form tracked={tracked} />, document.body));
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [new File([], 'jam.jpg')] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelector('ul.proposals')).not.toBeNull());
}
const yes = (about: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Yes, ${about}"]`)!;

it('keeps both GS1 fields out of Yes to all and never uploads the photo when the code has both', async () => {
  const extras: LabelReading['extras'] = [
    { field: 'description', value: 'Tart jam' }, { field: 'quantity', value: '3' }, ...readGs1(label),
  ];
  const read = vi.spyOn(api, 'readLabel').mockResolvedValue({ ...empty, extras, isIncomplete: false });
  await photograph();
  expect(read).toHaveBeenCalledExactlyOnceWith('package', [label]);
  expect(values.size).toBe(0);
  const bulk = document.querySelector<HTMLButtonElement>('.label-photos > button.wide')!;
  expect(bulk.textContent).toBe('Yes to the 2 that need no check');
  await act(() => bulk.click());
  expect(Object.fromEntries(values)).toEqual({ description: 'Tart jam', quantity: '3' });
  await act(() => yes('Lot number 00-L').click());
  expect(values.get('lotNumber')).toBe('00-L');
  expect(values.has('packageDate')).toBe(false);
  await act(() => yes('Package date Expires Nov 8, 2026').click());
  expect(values.get('packageDate')).toBe('expires:2026-11-08');
});

it('asks which date the print means, warns before replacing a value, and restores it on undo', async () => {
  values.set('packageDate', 'use_by:2027-01');
  const read = vi.spyOn(api, 'readLabel').mockResolvedValueOnce(empty).mockResolvedValue({
    ...empty, extras: readPrintedDate('11/08/26', 'best_by'),
  });
  await photograph();
  expect(read).toHaveBeenLastCalledWith('package', [label], [expect.any(Blob)], []);
  expect(document.body.textContent).toContain('Claude read “11/08/26”. Which date does it mean?');
  expect(document.body.textContent).toContain('The form has “Use by Jan 2027”. Yes replaces it.');
  expect(document.body.textContent).not.toContain('use_by');
  expect(values.get('packageDate')).toBe('use_by:2027-01');
  const first = yes('Package date Best by Nov 8, 2026');
  const second = yes('Package date Best by Aug 11, 2026');
  await act(() => first.click());
  expect(values.get('packageDate')).toBe('best_by:2026-11-08');
  await act(() => second.click());
  expect(values.get('packageDate')).toBe('best_by:2026-08-11');
  expect(first.getAttribute('aria-pressed')).toBe('false');
  await act(() => second.click());
  expect(values.get('packageDate')).toBe('use_by:2027-01');
});

it('leaves a date alone that was typed while the photo was being read', async () => {
  let answer!: (reading: LabelReading) => void;
  const late = new Promise<LabelReading>((resolve) => { answer = resolve; });
  vi.spyOn(api, 'readLabel').mockResolvedValueOnce(empty).mockReturnValueOnce(late);
  const done = photograph();
  await vi.waitFor(() => expect(api.readLabel).toHaveBeenCalledTimes(2));
  values.set('packageDate', 'use_by:2029-02-01');
  answer({ ...empty, extras: readPrintedDate('2029-03-04', 'best_by') });
  await done;
  expect(values.get('packageDate')).toBe('use_by:2029-02-01');
  expect(document.body.textContent).toContain('The form has “Use by Feb 1, 2029”. Yes replaces it.');
  const button = yes('Package date Best by Mar 4, 2029');
  await act(() => button.click());
  expect(values.get('packageDate')).toBe('best_by:2029-03-04');
  await act(() => button.click());
  expect(values.get('packageDate')).toBe('use_by:2029-02-01');
});

it('offers the year first when two digits in front can be one', () => {
  const read = (printed: string) => readPrintedDate(printed, 'best_by').map(({ value }) => value.slice('best_by:'.length));
  vi.useFakeTimers({ now: new Date('2026-12-27T12:00:00Z') });
  try {
    expect(read('26.11.08')).toEqual(['2008-11-26', '2026-11-08']);
    expect(read('28/02/29')).toEqual(['2029-02-28', '2028-02-29']);
    expect(read('27/08/26')).toEqual(['2026-08-27', '2027-08-26']);
    expect(read('11/08/26')).toEqual(['2026-11-08', '2026-08-11']);
    expect(read('08.11.2026')).toEqual(['2026-08-11', '2026-11-08']);
  } finally {
    vi.useRealTimers();
  }
});

it('does not suggest a GS1 date that happens to pass the EAN checksum as a product barcode', async () => {
  const code = { ...label, text: '17261104' };
  vi.mocked(reader.readPicture).mockResolvedValue([{
    code: code.text, raw: code.text, gs1: true, format: code.format, outline: [[0, 0], [640, 0], [640, 480], [0, 480]],
  }]);
  vi.spyOn(api, 'readLabel').mockResolvedValue({ ...empty, extras: readGs1(code) });
  await photograph();
  expect(yes('Package date Expires Nov 4, 2026')).not.toBeNull();
  expect(yes('Barcode 17261104')).toBeNull();
});

it('does not ask for package fields on plain consumables', async () => {
  const read = vi.spyOn(api, 'readLabel').mockResolvedValue({
    ...empty, extras: [{ field: 'description', value: 'Cable ties' }, ...readGs1(label)],
  });
  await photograph(false);
  expect(read.mock.calls.map(([mode]) => mode)).toEqual(['detect', 'ideas', 'ideas']);
  expect(document.body.textContent).toContain('Cable ties');
  expect(document.body.textContent).not.toMatch(/Lot number|Package date/);
});
