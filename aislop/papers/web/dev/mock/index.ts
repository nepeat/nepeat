import type { Catalog, Change, Changed, Failure, Paper, Seen, Upload } from '../../src/shared/types.js';
import { samples, today } from './fixtures.js';
import { draw } from './pages.js';
import { card, correct, samplePaper, type Entry } from './papers.js';
import { search } from './search.js';
import { attachment, pdfPage, prepare } from './uploads.js';

const headers = { 'Cache-Control': 'private, no-store' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const empty = () => new Response(null, { status: 204, headers });
const error = (status: number, message: string) => json({ error: message } satisfies Failure, status);
const invalid = () => error(400, 'Invalid request');
const missing = () => error(404, 'Not found');
const stale = () => error(409, 'This paper has changed');
const svgType = 'image/svg+xml';

function read<T>(body: RequestInit['body']): T | undefined {
  if (typeof body !== 'string') return;
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    return;
  }
}

export function createMock() {
  const entries = new Map<string, Entry>();
  const jobs = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  const undos = new Map<string, { entry: Entry; revision: string; before: Paper; skipped: boolean }>();
  let seen = 0, arrivals = 1, serial = 0;
  for (const doc of samples) {
    entries.set(doc.id, { paper: samplePaper(doc), sample: doc, arrived: arrivals, skipped: false });
  }

  function catalog(): Catalog {
    const list = [...entries.values()];
    const review = list.filter(e => !e.skipped && e.paper.unsure.length);
    return {
      today, papers: list.map(e => card(e.paper)),
      queue: review.flatMap(({ paper }) => paper.unsure.map(key => ({ id: paper.id, key }))),
      unseen: review.some(e => e.arrived > seen), through: `seen-${arrivals}`,
    };
  }

  function page(id: string, n: number) {
    const entry = entries.get(id) ?? [...entries.values()].find(e => e.paper.editions?.some(v => v.id === id));
    if (!entry || !Number.isInteger(n) || n < 1) return;
    const edition = entry.paper.editions?.findIndex(v => v.id === id) ?? 0;
    const count = entry.paper.editions?.[edition]?.pages ?? entry.paper.pages;
    if (n > count) return;
    return entry.photos?.[n - 1] ?? (entry.sample ? draw(entry.sample, n, edition).svg : pdfPage);
  }

  function image(id: string, n: number, _size: 'thumb' | 'full'): string {
    const source = page(id, n);
    return typeof source === 'string' ? `data:${svgType},${encodeURIComponent(source)}` : source?.uri ?? '';
  }

  function change(entry: Entry, edit: Change) {
    if (typeof edit.revision !== 'string') return invalid();
    if (edit.revision !== entry.paper.revision) return stale();
    const before = entry.paper;
    const skipped = entry.skipped;
    const paper = structuredClone(before);
    if (edit.action === 'skip') entry.skipped = true;
    else if (edit.action !== 'correct' || !correct(paper, edit)) return invalid();
    const revision = `r${++serial}`;
    const undo = `u${serial}`;
    entry.paper = { ...paper, revision };
    undos.set(undo, { entry, revision, before, skipped });
    return json({ undo } satisfies Changed);
  }

  async function upload(body: RequestInit['body']) {
    if (!(body instanceof FormData)) return invalid();
    const files = body.getAll('file');
    if (!files.length || !files.every((file): file is File => typeof file !== 'string' && file.size > 0)) return invalid();
    if (files.some(file => !['image/jpeg', 'image/png', 'application/pdf'].includes(file.type))) {
      return error(415, 'Choose JPEG, PNG or PDF files');
    }
    if (files.reduce((size, file) => size + file.size, 0) > 128 * 1024 * 1024) return error(413, 'Upload too large');
    const job = `job-${++serial}`;
    const advance = await prepare(job, files, entry => {
      entry.arrived = ++arrivals;
      entries.set(entry.paper.id, entry);
    });
    jobs.set(job, advance);
    return json({ job, state: 'waiting', papers: [] } satisfies Upload, 202);
  }

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const { pathname, searchParams } = new URL(path, 'https://papers.invalid');
    if (!pathname.startsWith('/api/v1/')) return missing();
    const [route, id, operation, number, extra] = pathname.slice('/api/v1/'.length).split('/');
    const method = (init.method ?? 'GET').toUpperCase();
    if (extra !== undefined) return missing();
    if (method === 'GET' && route === 'uploads' && id && !operation) {
      const advance = jobs.get(id);
      return advance ? json(advance(true)) : missing();
    }
    for (const advance of jobs.values()) advance();
    if (method === 'GET') {
      if (route === 'catalog' && !id) return json(catalog());
      if (route === 'search' && !id) return json(search(searchParams.get('q') ?? '', [...entries.values()]));
      if (route !== 'papers' || !id) return missing();
      if (operation === 'pages' && number) {
        const size = searchParams.get('size');
        if (!/^\d+$/.test(number) || (size !== 'thumb' && size !== 'full')) return invalid();
        const source = page(id, Number(number));
        if (!source) return missing();
        return typeof source === 'string'
          ? new Response(source, { headers: { ...headers, 'Content-Type': svgType } })
          : new Response(source.file, { headers });
      }
      const entry = entries.get(id);
      if (number) return missing();
      if (!operation && entry) return json(entry.paper);
      if (operation === 'original') {
        const source = page(id, 1);
        if (!source) return missing();
        const file = entry?.original ?? new File([typeof source === 'string' ? source : source.file], `${id}.svg`, { type: svgType });
        return new Response(file, { headers: { ...headers, 'Content-Disposition': attachment(file) } });
      }
    }
    if (method === 'POST') {
      if (route === 'uploads' && !id) return upload(init.body);
      if (route === 'seen' && !id) {
        const through = read<Seen>(init.body)?.through;
        if (typeof through !== 'string' || !/^seen-\d+$/.test(through)) return invalid();
        const watermark = Number(through.slice(5));
        if (watermark > arrivals) return invalid();
        seen = Math.max(seen, watermark);
        return empty();
      }
      if (route === 'papers' && id && operation === 'changes' && !number) {
        const entry = entries.get(id);
        if (!entry) return missing();
        const edit = read<Change>(init.body);
        return edit ? change(entry, edit) : invalid();
      }
      if (route === 'undo' && id && !operation) {
        const prior = undos.get(id);
        if (!prior || prior.entry.paper.revision !== prior.revision) return stale();
        const { entry, before, skipped } = prior;
        entry.paper = { ...before, ready: entry.paper.ready, revision: `r${++serial}` };
        entry.skipped = skipped;
        undos.delete(id);
        return empty();
      }
    }
    return missing();
  }

  return { request, image };
}
