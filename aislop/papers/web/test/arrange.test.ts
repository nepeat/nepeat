import { afterEach, expect, test, vi } from 'vitest';
import { createMock } from '../dev/mock/index.js';
import type { Arrange, Arranged, Catalog, Changed, Deleted, Key, Paper, Place, Results, Revision, Upload } from '../src/shared/types.js';

const revision = ({ id, revision }: Revision) => ({ id, revision });
const place = (page: number): Place => ({ page, box: [.1, .3, .2, .04] });
const photo = (name: string) => new File([name], `${name}.jpg`, { type: 'image/jpeg' });
const pdf = (name: string) => new File([`%PDF-1.7\n${name}\n%%EOF`], `${name}.pdf`, { type: 'application/pdf' });
const page = (id: string, page: number) => ({ id, page });

function home() {
  const { request, image } = createMock();
  const get = (path: string) => request(`/api/v1${path}`);
  const post = (path: string, body?: unknown) => request(`/api/v1${path}`, {
    method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body),
  });
  async function json<T>(pending: Promise<Response>, status = 200): Promise<T> {
    const response = await pending;
    expect(response.status).toBe(status);
    return response.json();
  }
  const catalog = () => json<Catalog>(get('/catalog'));
  const deleted = () => json<Deleted[]>(get('/deleted'));
  const detail = (id: string) => json<Paper>(get(`/papers/${id}`));
  const search = (q: string) => json<Results>(get(`/search?q=${encodeURIComponent(q)}`));
  const arrange = (edit: Arrange) => json<Arranged>(post('/arrange', edit));
  const undo = (token: string) => post(`/undo/${token}`);
  const original = async (id: string) => {
    const file = await get(`/papers/${id}/original`);
    expect(file.status).toBe(200);
    return file.arrayBuffer();
  };
  const correct = async (id: string, key: Key, value: string | null, place: Place | null = null) => {
    const { revision } = await detail(id);
    return json<Changed>(post(`/papers/${id}/changes`, { action: 'correct', revision, key, value, place }));
  };
  const capture = (files: File[], starts: string) => {
    const body = new FormData();
    for (const file of files) body.append('file', file);
    body.append('starts', starts);
    return post('/uploads', body);
  };
  const upload = async (files: File[], starts: number[]) => {
    const { job } = await json<Upload>(capture(files, JSON.stringify(starts)), 202);
    const poll = () => json<Upload>(get(`/uploads/${job}`));
    await poll();
    await poll();
    return poll();
  };
  return { catalog, deleted, detail, search, arrange, undo, original, correct, capture, upload, get, post, image };
}

afterEach(() => { vi.useRealTimers(); });

test('split assigns corrections by place or keep, not by the page containing the old guess', async () => {
  const { catalog, correct, detail, arrange, get, undo, image, deleted } = home();
  const pages = [image('vet', 1, 'full'), image('vet', 2, 'full')];
  await correct('vet', 'title', 'Biscuit checkup');
  await correct('vet', 'model', 'Located on page two', place(2));
  await correct('vet', 'summary', 'Located on page one', place(1));
  const before = await detail('vet');
  const queue = (await catalog()).queue;
  const result = await arrange({ action: 'split', paper: revision(before), starts: [2], keep: 1 });
  expect(result.papers.map(p => p.pages)).toEqual([1, 1]);
  const one = await detail(result.papers[0]!.id), two = await detail(result.papers[1]!.id);
  expect(one.title).toBe('Biscuit checkup');
  expect(one.fields.summary).toMatchObject({ corrected: true, value: 'Located on page one', place: place(1) });
  expect(one.model).toBeUndefined();
  expect(two.title).not.toBe(one.title);
  expect(two.fields.model).toMatchObject({ corrected: true, value: 'Located on page two', place: place(1) });
  expect(two.summary).toBeUndefined();
  expect(two.sources).toEqual([{ id: 'vet', name: 'vet.svg' }]);
  expect((await catalog()).queue.filter(q => [one.id, two.id, 'vet'].includes(q.id))).toEqual([{ id: one.id, key: 'sender' }]);
  expect([image(one.id, 1, 'full'), image(two.id, 1, 'full')]).toEqual(pages);
  expect((await get('/papers/vet')).status).toBe(404);
  expect(image('vet', 1, 'thumb')).toBe('');
  expect(await deleted()).toEqual([]);
  expect((await undo(result.undo)).status).toBe(204);
  expect((await detail('vet')).fields).toEqual(before.fields);
  expect((await catalog()).queue).toEqual(queue);
  expect((await get(`/papers/${one.id}`)).status).toBe(404);
  expect((await undo(result.undo)).status).toBe(409);
});

test('join prioritizes corrected fields by input, not output order; splitting again recovers both readings', async () => {
  const { detail, arrange, correct, image, undo } = home();
  await correct('vet', 'title', 'First reading', place(1));
  await correct('rent', 'title', 'Second reading', place(1));
  await correct('rent', 'sender', 'Corrected sender', place(1));
  await correct('rent', 'date', null);
  const a = await detail('vet'), b = await detail('rent');
  const originals = [image('rent', 1, 'full'), image('vet', 2, 'full'), image('vet', 1, 'full')];
  const joined = await arrange({
    action: 'join', papers: [revision(a), revision(b)],
    order: [page(b.id, 1), page(a.id, 2), page(a.id, 1)],
  });
  const paper = await detail(joined.papers[0]!.id);
  expect(paper.title).toBe('First reading');
  expect(paper.fields.title?.place).toEqual(place(3));
  expect(paper.fields.title?.choices).toContainEqual({ value: 'Second reading', place: place(1) });
  expect(paper.fields.sender).toMatchObject({ value: 'Corrected sender', corrected: true, place: place(1) });
  expect(paper.fields.date).toMatchObject({ state: 'none', corrected: true });
  expect(paper.date).toBeNull();
  expect(paper.sources?.map(s => s.id)).toEqual(['rent', 'vet']);
  expect(originals.map((_, i) => image(paper.id, i + 1, 'full'))).toEqual(originals);
  const split = await arrange({ action: 'split', paper: revision(paper), starts: [2], keep: 2 });
  const first = await detail(split.papers[0]!.id), second = await detail(split.papers[1]!.id);
  expect(first.title).toBe('Second reading');
  expect(first.date).toBe('2026-12-14');
  expect(second.title).toBe('First reading');
  expect(second.fields.title?.place).toEqual(place(2));
  expect(second.fields.date).toMatchObject({ state: 'none', corrected: true });
  expect((await undo(joined.undo)).status).toBe(409);
  expect((await undo(split.undo)).status).toBe(204);
  expect((await detail(paper.id)).fields).toEqual(paper.fields);
});

test('search hits, chapter positions, editions and page highlights follow arbitrary source permutations', async () => {
  const { detail, arrange, image, search } = home();
  const manual = await detail('w-manual');
  const german = image(manual.editions![1]!.id, 43, 'full');
  const parts = await arrange({ action: 'split', paper: revision(manual), starts: [43, 44, 118, 119], keep: 1 });
  const x = await detail(parts.papers[1]!.id), y = await detail(parts.papers[3]!.id);
  const hits = (await search('washing machine filter')).found;
  expect(hits.map(h => h.id)).toEqual([x.id, y.id]);
  expect(hits.map(h => h.passages.map(p => p.page))).toEqual([[1], [1]]);
  const join = await arrange({ action: 'join', papers: [revision(x), revision(y)], order: [page(y.id, 1), page(x.id, 1)] });
  const result = await detail(join.papers[0]!.id);
  expect(result.sources).toEqual([{ id: manual.id, name: 'w-manual.svg' }]);
  expect(image(result.editions![1]!.id, 2, 'full')).toBe(german);
  expect(result.chapters).toEqual([{ name: 'Error codes', page: 1 }, { name: 'Cleaning the filter', page: 2 }]);
  const found = (await search('washing machine filter')).found;
  expect(found.map(h => h.id)).toEqual([result.id]);
  expect(found[0]!.passages.map(p => p.page)).toEqual([2, 1]);
  for (const p of found[0]!.passages) {
    expect(p.places.length).toBeGreaterThan(0);
    expect(p.places.every(place => place.page === p.page)).toBe(true);
  }
});

test('bill lines stay unique and unsure, and a corrected amount remains searchable after a split', async () => {
  const { catalog, detail, arrange, correct, search } = home();
  const a = await detail('groceries'), b = await detail('vet');
  const { papers } = await arrange({
    action: 'join', papers: [revision(a), revision(b)],
    order: [page(b.id, 2), page(a.id, 1), page(b.id, 1), page(a.id, 2)],
  });
  const combined = await detail(papers[0]!.id);
  expect(new Set(combined.lines!.map(l => l.key)).size).toBe(45);
  const lemons = combined.lines!.find(l => l.name === 'Lemons')!;
  expect(lemons.amount.place?.page).toBe(4);
  expect((await catalog()).queue).toContainEqual({ id: combined.id, key: lemons.key });
  await correct(combined.id, lemons.key, 'USD3.97', lemons.amount.place);
  const split = await arrange({ action: 'split', paper: revision(await detail(combined.id)), starts: [4], keep: 1 });
  const owner = await detail(split.papers[1]!.id);
  expect(owner.lines!.find(l => l.name === 'Lemons')!.amount).toMatchObject({ corrected: true, place: { page: 1 } });
  expect((await search('lemons')).found).toMatchObject([{ id: owner.id, lines: [{ name: 'Lemons', amount: 'USD3.97' }] }]);
});

test('failed splits, joins and stale revisions do not remove or change either input', async () => {
  const { catalog, deleted, post, detail } = home();
  const paper = revision(await detail('vet')), other = revision(await detail('rent'));
  const before = await catalog();
  for (const starts of [[], [1], [0], [3], [2, 2], [1.5], ['2'], null, {}]) {
    expect((await post('/arrange', { action: 'split', paper, starts, keep: 1 })).status).toBe(400);
  }
  for (const keep of [0, 3, 1.5, null]) {
    expect((await post('/arrange', { action: 'split', paper, starts: [2], keep })).status).toBe(400);
  }
  const [a, b, c] = [page('vet', 1), page('vet', 2), page('rent', 1)];
  const join = { action: 'join', papers: [paper, other], order: [a, b, c] };
  for (const order of [[], [a, c], [a, a, c], [a, b, c, c], [a, b, null], [a, b, page('rent', 2)], [a, b, page('note', 1)]]) {
    expect((await post('/arrange', { ...join, order })).status).toBe(400);
  }
  expect((await post('/arrange', { ...join, papers: [paper, paper] })).status).toBe(400);
  expect((await post('/arrange', { ...join, papers: [paper, { ...other, revision: 'stale' }] })).status).toBe(409);
  expect(await catalog()).toEqual(before);
  expect(await deleted()).toEqual([]);
});

test('a later correction on either output blocks stale undo; unrelated decisions do not', async () => {
  const { correct, detail, arrange, undo, get } = home();
  const vet = await detail('vet');
  const split = await arrange({ action: 'split', paper: revision(vet), starts: [2], keep: 1 });
  const part = split.papers[1]!;
  await correct(part.id, 'title', 'Newer');
  expect((await undo(split.undo)).status).toBe(409);
  expect((await detail(part.id)).title).toBe('Newer');
  expect((await get('/papers/vet')).status).toBe(404);
  const one = await detail(split.papers[0]!.id), two = await detail(part.id);
  const join = await arrange({ action: 'join', papers: [revision(one), revision(two)], order: [page(one.id, 1), page(two.id, 1)] });
  await correct('rent', 'title', 'Unrelated');
  expect((await undo(join.undo)).status).toBe(204);
  expect((await detail(part.id)).title).toBe('Newer');
  expect((await detail('rent')).title).toBe('Unrelated');
});

test('delete, restore and undo preserve identity, corrections, skip and deletion order', async () => {
  const { correct, catalog, detail, arrange, deleted, undo, post, get, image, search } = home();
  await correct('vet', 'title', 'Rutabaga');
  const prior = await detail('vet');
  await post('/papers/vet/changes', { action: 'skip', revision: prior.revision });
  const vet = await detail('vet');
  const removal = await arrange({ action: 'delete', paper: revision(vet) });
  expect(removal.papers).toEqual([]);
  expect((await get('/papers/vet')).status).toBe(404);
  expect(image('vet', 1, 'thumb')).toBe('');
  expect((await search('rutabaga')).found).toEqual([]);
  expect((await catalog()).papers.some(p => p.id === vet.id)).toBe(false);
  const second = await arrange({ action: 'delete', paper: revision(await detail('rent')) });
  expect((await deleted()).map(d => d.id)).toEqual(['rent', 'vet']);
  expect((await undo(second.undo)).status).toBe(204);
  expect((await post('/arrange', { action: 'restore', paper: revision(vet) })).status).toBe(409);
  const item = (await deleted())[0]!;
  const restored = await arrange({ action: 'restore', paper: revision(item) });
  expect(restored.papers.map(p => p.id)).toEqual(['vet']);
  expect((await detail('vet')).fields).toEqual(vet.fields);
  expect((await catalog()).queue.some(q => q.id === vet.id)).toBe(false);
  expect((await undo(removal.undo)).status).toBe(409);
  expect((await undo(restored.undo)).status).toBe(204);
  expect((await deleted())[0]).toMatchObject({ id: vet.id, title: 'Rutabaga', expires: item.expires });
});

test('permanent removal skips stale revisions and papers restored before it runs', async () => {
  vi.useFakeTimers();
  const { detail, arrange, deleted, post, get } = home();
  for (const id of ['rent', 'vet']) await arrange({ action: 'delete', paper: revision(await detail(id)) });
  const papers = (await deleted()).map(revision);
  const first = papers[0]!;
  expect((await post('/removals', { papers: [first, first] })).status).toBe(400);
  expect(await (await get('/removals')).json()).toMatchObject({ pending: 0 });
  expect(await (await post('/removals', { papers: [first, { id: 'rent', revision: 'old' }] })).json()).toMatchObject({ pending: 1 });
  expect(await (await post('/removals', { papers })).json()).toMatchObject({ pending: 2 });
  await arrange({ action: 'restore', paper: first });
  await arrange({ action: 'delete', paper: revision(await detail(first.id)) });
  vi.advanceTimersByTime(2000);
  expect((await deleted()).map(row => row.id)).toEqual([first.id]);
  expect(await (await get('/removals')).json()).toEqual({ pending: 0, failed: [], files: 0, fileError: false });
});

test('removing a paired receipt does not put the digital version back in the library', async () => {
  vi.useFakeTimers();
  const { detail, arrange, deleted, post, catalog } = home();
  const path = '/papers/vet/versions';
  const { token } = await (await post(path, { action: 'compare', digital: 'crown' })).json();
  expect((await post(path, { action: 'join', digital: 'crown', token, anyway: true })).ok).toBe(true);
  await arrange({ action: 'delete', paper: revision(await detail('vet')) });
  expect(await deleted()).toHaveLength(1);
  await post('/removals', { papers: (await deleted()).map(revision) });
  vi.advanceTimersByTime(2000);
  expect(await deleted()).toEqual([]);
  expect((await catalog()).papers.some(p => p.id === 'vet' || p.id === 'crown')).toBe(false);
});

test('the first expired local day closes both restore and undo, retaining only shared source bytes', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 28, 23, 55));
  const { detail, arrange, deleted, undo, post, original, get } = home();
  const originalVet = await original('vet');
  const halves = await arrange({ action: 'split', paper: revision(await detail('vet')), starts: [2], keep: 2 });
  const first = halves.papers[0]!.id;
  const removed = await arrange({ action: 'delete', paper: revision(await detail(first)) });
  const single = await arrange({ action: 'delete', paper: revision(await detail('rent')) });
  const expired = (await deleted())[0]!;
  expect(expired).toMatchObject({ id: 'rent', deleted: '2026-12-28', expires: '2027-01-27' });
  vi.setSystemTime(new Date(2027, 0, 26, 23, 59));
  expect(await deleted()).toHaveLength(2);
  vi.setSystemTime(new Date(2027, 0, 27, 0, 0));
  expect(await deleted()).toEqual([]);
  expect((await post('/arrange', { action: 'restore', paper: revision(expired) })).status).toBe(404);
  expect((await undo(single.undo)).status).toBe(409);
  expect((await undo(removed.undo)).status).toBe(409);
  expect((await undo(halves.undo)).status).toBe(409);
  expect((await get('/papers/rent/original')).status).toBe(404);
  expect(await original('vet')).toEqual(originalVet);
});

test('Next letter separates photos, PDFs stand alone and originals outlive arbitrary recombination', async () => {
  const { upload, original, arrange, detail, image, get } = home();
  const document = pdf('folder');
  const files = [photo('one'), photo('two'), photo('three'), photo('four'), photo('five'), document, photo('six')];
  const result = await upload(files, [3, 5]);
  expect(result.papers.map(p => p.pages)).toEqual([2, 2, 1, 1, 1]);
  const a = await detail(result.papers[0]!.id), b = await detail(result.papers[3]!.id);
  expect(a.photos).toEqual([1, 2]);
  expect(b.photos).toBeUndefined();
  expect(result.papers[0]).not.toHaveProperty('photos');
  const bytes = await original(a.id);
  const photos = [image(a.id, 1, 'full'), image(a.id, 2, 'full')];
  expect(photos[0]).toContain(btoa('one'));
  expect(photos[1]).toContain(btoa('two'));
  const joined = await arrange({
    action: 'join', papers: [revision(a), revision(b)], order: [page(a.id, 2), page(b.id, 1), page(a.id, 1)],
  });
  const paper = await detail(joined.papers[0]!.id);
  expect(paper.sources).toEqual([{ id: a.id, name: 'one.svg' }, { id: b.id, name: 'folder.pdf' }]);
  expect(paper.photos).toEqual([1, 3]);
  const path = `/papers/${paper.id}/pages`;
  expect(await (await get(`${path}/1?size=full&original=true`)).text()).toBe('two');
  expect((await get(`${path}/2/original`)).status).toBe(404);
  const first = await get(`${path}/1/original`);
  expect(first.headers.get('Content-Disposition')).toContain('two.jpg');
  expect(await first.text()).toBe('two');
  expect(image(paper.id, 1, 'full')).toEqual(photos[1]);
  expect(image(paper.id, 3, 'full')).toEqual(photos[0]);
  expect((await get(`/papers/${a.id}`)).status).toBe(404);
  expect(await original(a.id)).toEqual(bytes);
  expect(await original(b.id)).toEqual(await document.arrayBuffer());
  const split = await arrange({ action: 'split', paper: revision(paper), starts: [2, 3], keep: 2 });
  expect((await detail(split.papers[1]!.id)).photos).toBeUndefined();
  expect((await detail(split.papers[2]!.id)).photos).toEqual([1]);
  expect(await (await get(`/papers/${split.papers[2]!.id}/pages/1/original`)).text()).toBe('one');
  expect((await detail(split.papers[1]!.id)).sources).toEqual([{ id: b.id, name: 'folder.pdf' }]);
  expect(await original(b.id)).toEqual(await document.arrayBuffer());
});

test('invalid capture starts fail before any upload is published', async () => {
  const { capture, catalog } = home();
  const before = await catalog();
  for (const starts of ['[1]', '[2,2]', '[3,2]', '[4]', '["2"]', '[2.5]', 'false', '{}', 'oops']) {
    expect((await capture([photo('one'), photo('two'), photo('three')], starts)).status).toBe(400);
  }
  expect(await catalog()).toEqual(before);
});

test('a skipped question stays off the queue when joined with an unreviewed receipt', async () => {
  const { post, detail, arrange, catalog, undo } = home();
  const initial = await detail('vet');
  await post('/papers/vet/changes', { action: 'skip', revision: initial.revision });
  const vet = await detail('vet'), receipt = await detail('groceries');
  const before = await catalog();
  const result = await arrange({
    action: 'join', papers: [revision(vet), revision(receipt)],
    order: [page(vet.id, 1), page(vet.id, 2), page(receipt.id, 1), page(receipt.id, 2)],
  });
  const combined = result.papers[0]!;
  expect(combined.unsure).toContain('sender');
  expect((await catalog()).queue.filter(q => q.id === combined.id)).toEqual([{ id: combined.id, key: 'line:26' }]);
  expect((await undo(result.undo)).status).toBe(204);
  expect((await catalog()).queue).toEqual(before.queue);
});

test('finishing a superseded upload does not re-publish it, and undo sees completed progress', async () => {
  vi.useFakeTimers();
  const { capture, detail, arrange, catalog, get, undo } = home();
  const { job }: Upload = await (await capture([pdf('brio-2-manual')], '[]')).json();
  const reading: Upload = await (await get(`/uploads/${job}`)).json();
  const manual = await detail(reading.papers[0]!.id);
  expect(manual.ready).toBe(1);
  const split = await arrange({ action: 'split', paper: revision(manual), starts: [3], keep: 2 });
  vi.advanceTimersByTime(4000);
  expect((await catalog()).papers.some(p => p.id === manual.id)).toBe(false);
  expect((await undo(split.undo)).status).toBe(204);
  expect((await detail(manual.id)).ready).toBe(manual.pages);
});
