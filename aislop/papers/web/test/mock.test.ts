import { expect, test, vi } from 'vitest';
import { createMock } from '../dev/mock/index.js';
import type { Catalog, Changed, Paper, Results, Upload } from '../src/shared/types.js';

function home() {
  const { request, image } = createMock();
  const get = (path: string) => request(`/api/v1${path}`);
  const post = (path: string, body?: unknown) => request(`/api/v1${path}`, {
    method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body),
  });
  async function read<T>(path: string): Promise<T> {
    const response = await get(path);
    expect(response.status).toBe(200);
    return response.json();
  }
  const catalog = () => read<Catalog>('/catalog');
  const detail = (id: string) => read<Paper>(`/papers/${id}`);
  const search = (q: string) => read<Results>(`/search?q=${encodeURIComponent(q)}`);
  const change = async ({ id, revision }: Paper, edit: object): Promise<Changed> => {
    const response = await post(`/papers/${id}/changes`, { revision, ...edit });
    expect(response.status).toBe(200);
    return response.json();
  };
  const start = async (...files: File[]): Promise<Upload> => {
    const body = new FormData();
    for (const file of files) body.append('file', file);
    const response = await post('/uploads', body);
    expect(response.status).toBe(202);
    return response.json();
  };
  const poll = (job: string) => read<Upload>(`/uploads/${job}`);
  return { catalog, detail, change, search, start, poll, image, post, get };
}

test('the demo rejects a receipt number on a letter and a four-digit fraction on a dinar bill', async () => {
  const { detail, post, change } = home();
  const edit = { action: 'correct', key: 'kind', value: 'Letter', place: null };
  await change(await detail('vet'), edit);
  const { revision } = await detail('vet');
  expect((await post('/papers/vet/changes', { ...edit, revision, key: 'number', value: 'AB25' })).status).toBe(400);
  expect((await post('/papers/vet/changes', { ...edit, revision, key: 'amount', value: 'KWD12.3456' })).status).toBe(400);
});

test('payment searches separate card payments from purchases, paid bills and statements', async () => {
  const { detail, search, change, post } = home();
  for (const query of ['payment', 'payments', 'card payments']) {
    expect((await search(query)).found.map(hit => hit.id)).toEqual(['payment']);
  }
  const payment = await detail('payment');
  for (const field of ['amount', 'date', 'sender'] as const) expect(payment.fields[field]?.place?.page).toBe(1);
  expect((await post('/papers/payment/changes', { revision: payment.revision, action: 'correct', key: 'number', value: 'AB25', place: null })).status).toBe(400);
  await change(await detail('note'), { action: 'correct', key: 'kind', value: 'payment', place: null });
  expect((await detail('note')).kind).toBe('Payment');
});

test('Invoice is saved as Bill, including receipt-number support', async () => {
  const { detail, change } = home();
  await change(await detail('vet'), { action: 'correct', key: 'kind', value: 'Invoice', place: null });
  const invoice = await detail('vet');
  expect(invoice.kind).toBe('Bill');
  await change(invoice, { action: 'correct', key: 'number', value: 'AB25', place: null });
  expect((await detail('vet')).number).toBe('AB25');
});

test('only the last word is a prefix, and an unambiguous typo still finds the marked page', async () => {
  const { search } = home();
  const partial = await search('washing machine fil');
  expect(partial.words).toContain('filter');
  expect(partial.found.find(h => h.id === 'w-manual')?.passages[0]?.page).toBe(43);
  expect((await search('washin machine')).found).toEqual([]);
  expect((await search('filtar')).found.find(h => h.id === 'w-manual')?.passages[0]?.page).toBe(43);
  expect((await search('lemon market')).found.some(h => h.id === 'groceries')).toBe(true);
  expect((await search('term account')).found.some(h => h.id === 'terms')).toBe(true);
});

test('a renamed file opens the same paper without replacing a correction', async () => {
  const { start, poll, change, detail } = home();
  const first = (await poll((await start(pdf('new.pdf'))).job)).papers[0]!;
  await change(await detail(first.id), { action: 'correct', key: 'title', value: 'Custom', place: null });
  const second = await poll((await start(pdf('old.pdf'))).job);
  expect(second.papers).toMatchObject([{ id: first.id, title: 'Custom', alreadyHere: true }]);
});

test('catalog has shelves, dated companions, editions and no page text', async () => {
  const { catalog, detail, get, image } = home();
  const { today, papers, queue } = await catalog();
  expect(today).toBe('2026-12-28');
  expect(queue[0]).toEqual({ id: 'vet', key: 'sender' });
  expect(papers.every(p => !('fields' in p || 'lines' in p || 'chapters' in p))).toBe(true);
  expect(papers.filter(p => p.thing?.tag === '#h4wz7p').map(p => p.id).sort())
    .toEqual(['w-manual', 'w-quick', 'warranty', 'washer']);
  expect(papers.filter(p => p.maker === 'Tindle Components').map(p => p.plain)).toEqual([true, false]);
  expect(await detail('note')).toMatchObject({ date: null, unsure: [], thing: { name: 'Boiler' } });
  const manual = await detail('w-manual');
  expect(manual.editions?.map(e => e.pages)).toEqual([212, 212, 208]);
  const spanish = manual.editions![2]!.id;
  expect(decodeURIComponent(image(spanish, 1, 'thumb'))).toContain('Manual de usuario');
  expect((await get(`/papers/${spanish}/pages/209?size=full`)).status).toBe(404);
  const page = await get('/papers/w-manual/pages/43?size=full');
  expect(page.headers.get('Cache-Control')).toContain('no-store');
  expect(await page.text()).toContain('Cleaning the filter');
  const file = await get('/papers/vet/original');
  expect(file.headers.get('content-type')).toBe('image/svg+xml');
  expect(await file.text()).toContain('Mossfoot Veterinary');
});

test('a repeated Sonnet request returns the same run, even after it finishes', async () => {
  const { catalog, detail, post } = home();
  const ask = async () => {
    const response = await post('/papers/vet/reread');
    expect(response.status).toBe(202);
    return response.json();
  };
  vi.useFakeTimers();
  try {
    const running = await ask();
    expect(running.state).toBe('running');
    expect(await ask()).toEqual(running);
    await vi.runAllTimersAsync();
    const done = (await detail('vet')).reread;
    expect(done).toMatchObject({ state: 'done', used: true });
    expect(await ask()).toEqual(done);
    expect((await catalog()).papers.some(p => 'reread' in p)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test('search interprets dates, explains near misses, and only marks interior matches', async () => {
  const { search } = home();
  const car = await search('the letter about the car from spring');
  expect(car.understood).toBe('Letter, car, Spring 2026');
  expect(car.words).toContain('car');
  expect(car.found.map(h => h.id)).toEqual(['premium']);
  expect(car.almost.map(h => [h.id, h.off])).toEqual([['registration', 'kind'], ['recall', 'date']]);
  const washer = await search('washing machine');
  expect(washer.found.map(h => h.id)).toEqual(['w-manual', 'w-quick', 'warranty', 'washer']);
  expect(washer.found.every(h => !h.passages.length)).toBe(true);
  const filter = await search('washing machine filter');
  expect(filter.found.map(h => h.id)).toEqual(['w-manual']);
  const passages = filter.found[0]!.passages;
  expect(passages.map(p => p.page)).toEqual([43, 118]);
  for (const { page, text, places } of passages) {
    expect(text).toContain('filter');
    expect(places[0]?.page).toBe(page);
    for (const { box: [x, y, w, h] } of places) {
      expect(x + w).toBeLessThanOrEqual(1);
      expect(y + h).toBeLessThanOrEqual(1);
    }
  }
});

test('accept a printed alternative, reject stale writes, undo exactly once', async () => {
  const { catalog, detail, change, post } = home();
  const vet = await detail('vet');
  const sender = vet.fields.sender!;
  const alternative = sender.choices[0]!;
  expect(alternative.value).toBe('Mossfoot Veterinary');
  expect(alternative.place).not.toEqual(sender.place);
  const edit = { action: 'correct', key: 'sender', ...alternative };
  const { undo } = await change(vet, edit);
  const updated = await detail('vet');
  expect(updated.fields.sender).toMatchObject({ ...alternative, corrected: true, unsure: false });
  expect(updated.sender).toBe(alternative.value);
  expect((await catalog()).queue.some(q => q.id === 'vet')).toBe(false);
  expect((await post('/papers/vet/changes', { revision: vet.revision, ...edit })).status).toBe(409);
  expect((await post(`/undo/${undo}`)).status).toBe(204);
  const restored = await detail('vet');
  expect(restored.fields.sender).toEqual(sender);
  expect(restored.revision).not.toBe(vet.revision);
  expect((await catalog()).queue[0]?.id).toBe('vet');
  expect((await post(`/undo/${undo}`)).status).toBe(409);
});

test('skip preserves the question; a later decision invalidates old undo', async () => {
  const { catalog, detail, change, post } = home();
  const vet = await detail('vet');
  const skip = await change(vet, { action: 'skip' });
  expect((await catalog()).queue.some(q => q.id === 'vet')).toBe(false);
  expect((await detail('vet')).unsure).toEqual(['sender']);
  expect((await post(`/undo/${skip.undo}`)).status).toBe(204);
  expect((await catalog()).queue[0]?.id).toBe('vet');
  const newer = await change(await detail('vet'), { action: 'skip' });
  const correction = await change(await detail('vet'), { action: 'correct', key: 'title', value: 'Updated', place: null });
  expect((await post(`/undo/${newer.undo}`)).status).toBe(409);
  expect((await detail('vet')).title).toBe('Updated');
  expect((await post(`/undo/${correction.undo}`)).status).toBe(204);
  expect((await catalog()).queue.some(q => q.id === 'vet')).toBe(false);
  expect((await home().catalog()).queue[0]?.id).toBe('vet');
});

test('correcting a date to none and back moves a paper between views', async () => {
  const { change, detail } = home();
  const stained = await detail('glass');
  expect(stained.unsure).toContain('date');
  await change(stained, { action: 'correct', key: 'date', value: null, place: null });
  const undated = await detail('glass');
  expect(undated).toMatchObject({ date: null, unsure: [], fields: { date: { state: 'none', corrected: true } } });
  await change(undated, { action: 'correct', key: 'date', value: '2026-07-01', place: null });
  expect((await detail('glass')).date).toBe('2026-07-01');
});

test('40 items plus adjustments, inferred amount, searchable corrections and undo', async () => {
  const { detail, change, search, post, image } = home();
  const receipt = await detail('groceries');
  expect(receipt.amount).toBe('USD219.99');
  expect(receipt.lines!.filter(l => l.kind === 'item')).toHaveLength(40);
  expect(receipt.lines!.slice(-2).map(l => l.kind)).toEqual(['discount', 'tax']);
  const lemons = receipt.lines![26]!;
  expect(lemons).toMatchObject({ name: 'Lemons', amount: { value: 'USD2.97', unsure: true, place: { page: 2 } } });
  const original = image('groceries', 2, 'full');
  const { undo } = await change(receipt, { action: 'correct', key: lemons.key, value: 'USD3.97', place: null });
  expect((await search('lemons')).found[0]?.lines).toEqual([{ name: 'Lemons', amount: 'USD3.97' }]);
  expect((await detail('groceries')).unsure).toEqual([]);
  expect(image('groceries', 2, 'full')).toBe(original);
  await post(`/undo/${undo}`);
  expect((await detail('groceries')).lines![26]).toEqual(lemons);
});

test('mismatch, total-only bill and dated foreign estimates', async () => {
  const { detail, change } = home();
  const hotel = await detail('hotel');
  expect(hotel).toMatchObject({ amount: 'EUR312.00', estimate: { rate: 1.084, day: '2026-10-17' }, unsure: ['amount'] });
  expect(hotel.lines!.reduce((sum, l) => sum + Number(l.amount.value!.slice(3)), 0)).toBe(304);
  expect((await detail('power24')).lines).toEqual([]);
  expect(await detail('knife')).toMatchObject({ amount: 'JPY26800', estimate: { rate: .00641, day: '2026-12-28' } });
  await change(hotel, { action: 'correct', key: 'date', value: '2024-02-29', place: null });
  expect((await detail('hotel')).estimate).toBeUndefined();
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOoBwAAgQCAfhwpxwAAAABJRU5ErkJggg==';
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBANDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AH//Z';
const photo = (data: string, name: string, type: string) => new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, { type });
const pdf = (name: string) => new File(['%PDF-1.7\n%%EOF'], name, { type: 'application/pdf' });

test('ordered photo groups, PDF and single-photo originals, edits during reading, seen watermark', async () => {
  const { start, poll, get, image, catalog, detail, change, search, post } = home();
  const a = photo(jpeg, 'one.jpg', 'image/jpeg');
  const b = photo(png, 'two.png', 'image/png');
  const file = pdf('Fête.pdf');
  const waiting = await start(a, b, file, a);
  expect(waiting).toMatchObject({ state: 'waiting', papers: [] });
  const { through } = await catalog();
  expect((await post('/seen', { through })).status).toBe(204);
  expect((await catalog()).unseen).toBe(false);
  const reading = await poll(waiting.job);
  expect(reading.state).toBe('reading');
  expect(reading.papers.map(p => [p.pages, p.ready])).toEqual([[2, 1], [1, 1], [1, 1]]);
  await post('/seen', { through });
  expect((await catalog()).unseen).toBe(true);
  const group = reading.papers[0]!.id, document = reading.papers[1]!.id, single = reading.papers[2]!.id;
  await change(await detail(group), { action: 'correct', key: 'title', value: 'Handbook', place: null });
  await poll(waiting.job);
  const done = await poll(waiting.job);
  expect(done.state).toBe('done');
  expect(done.papers[0]).toMatchObject({ id: group, title: 'Handbook', ready: 2 });
  expect((await search('handbook')).found[0]?.id).toBe(group);
  expect(image(group, 1, 'full')).toBe(`data:image/jpeg;base64,${jpeg}`);
  expect(image(group, 2, 'thumb')).toBe(`data:image/png;base64,${png}`);
  const assembled = await (await get(`/papers/${group}/original`)).text();
  expect(assembled).toContain(jpeg);
  expect(assembled.indexOf(png)).toBeGreaterThan(assembled.indexOf(jpeg));
  const original = await get(`/papers/${document}/original`);
  expect(original.headers.get('content-disposition')).toContain("filename*=UTF-8''F%C3%AAte.pdf");
  expect(original.headers.get('content-type')).toBe('application/pdf');
  expect(await original.arrayBuffer()).toEqual(await file.arrayBuffer());
  expect(await (await get(`/papers/${single}/original`)).arrayBuffer()).toEqual(await a.arrayBuffer());
});

test('demo PDF exposes a cover before all 204 pages are ready', async () => {
  const { start, poll, image } = home();
  const { job } = await start(pdf('brio-2-manual.pdf'));
  const reading = await poll(job);
  expect(reading.papers[0]).toMatchObject({ kind: 'Manual', ready: 1, pages: 204 });
  expect(image(reading.papers[0]!.id, 1, 'thumb')).toContain('Brio');
  expect((await poll(job)).papers[0]?.ready).toBe(125);
  expect((await poll(job)).papers[0]?.ready).toBe(204);
});

test('invalid uploads, bad changes and unknown ids fail without mutating the library', async () => {
  const { get, catalog, detail, post } = home();
  const before = await catalog();
  const body = new FormData();
  expect((await post('/uploads', body)).status).toBe(400);
  body.append('file', new File(['no'], 'file.txt', { type: 'text/plain' }));
  expect((await post('/uploads', body)).status).toBe(415);
  expect((await get('/papers/unknown')).status).toBe(404);
  const { revision } = await detail('vet');
  const edit = { revision, action: 'correct', key: 'date', value: '2026-02-31', place: null };
  expect((await post('/papers/vet/changes', edit)).status).toBe(400);
  expect((await post('/papers/vet/changes', { ...edit, key: 'unknown' })).status).toBe(400);
  expect(await catalog()).toEqual(before);
});
