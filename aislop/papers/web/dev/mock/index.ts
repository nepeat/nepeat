import type { AdminEnd, AdminJob, Arrange, Arranged, Catalog, Change, Changed, Connection, Deleted, Failure, Inventory, Query, Removals, Reread, Revision, Seen, Upload, Version } from '../../src/shared/types.js';
import { isReceipt } from '../../src/client/rules.js';
import { createAdmin } from './admin.js';
import { arrange, validRevision, validStarts, type Plan } from './arrange.js';
import { samples, today } from './fixtures.js';
import { draw, svg } from './pages.js';
import { added, card, correct, filed, samplePaper, type Entry } from './papers.js';
import { search } from './search.js';
import { attachment, pdfPage, prepare } from './uploads.js';
import { comparison, suggestions } from './versions.js';

const headers = { 'Cache-Control': 'private, no-store' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const empty = () => new Response(null, { status: 204, headers });
const error = (status: number, message: string) => json({ error: message } satisfies Failure, status);
const invalid = () => error(400, 'Invalid request');
const missing = () => error(404, 'Not found');
const stale = () => error(409, 'This paper has changed');
const svgType = 'image/svg+xml';

function receiptPhotos(doc: typeof samples[number]) {
  return Array.from({ length: doc.pages }, (_, i) => {
    const picture = svg(`<rect width="100%" height="100%" fill="#b9ad9c"/>
      <g transform="rotate(5 425 550) translate(51 66) scale(.88)">${draw(doc, i + 1).svg}</g>
      <linearGradient id="shade" x2="1" y2="1"><stop stop-opacity="0"/><stop offset="1" stop-opacity=".38"/></linearGradient>
      <rect width="100%" height="100%" fill="url(#shade)"/>`);
    const file = new File([picture], `${doc.id}-${i + 1}.svg`, { type: svgType });
    return { uri: `data:${svgType},${encodeURIComponent(picture)}`, file };
  });
}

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
  let settings: { revision: number; rules: unknown } = { revision: 0, rules: null };
  const entries = new Map<string, Entry>();
  const originalsByHash = new Map<string, string>();
  const jobs = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  const parts = new Map<string, File[]>();
  const rereads = new Map<string, Reread>();
  const inventory = new Map<string, Inventory>();
  const undos = new Map<string, Plan>();
  const removals = new Map<string, string>();
  const progress = () => json({ pending: removals.size, failed: [], files: 0, fileError: false } satisfies Removals);
  const connections: Connection[] = [
    { id: '2', name: 'catbot', made: `${today}T09:00:00Z`, used: `${today}T18:00:00Z` },
    { id: '1', name: 'Assistant on the laptop', made: '2026-11-03T09:00:00Z', used: '2026-11-20T18:00:00Z' },
  ];
  const admin = createAdmin(connections);
  let seen = 0, arrivals = 1, serial = 0;
  for (const doc of samples) {
    const photos = doc.paper.tpl === 'receipt' ? receiptPhotos(doc) : undefined;
    entries.set(doc.id, { ...filed(samplePaper(doc), doc, undefined, photos), arrived: arrivals, rank: ++serial });
  }
  function localDate() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }
  const epoch = localDate();
  const day = (offset = 0) => new Date(Date.parse(today) + localDate() - epoch + offset * 86400000).toISOString().slice(0, 10);
  const active = () => {
    const digital = new Set([...entries.values()].map(e => e.paper.digital));
    return [...entries.values()].filter(e => !e.deleted && !digital.has(e.paper.id)).sort((a, b) => a.rank - b.rank);
  };

  function versions(id: string, action?: Version) {
    if (!action) return invalid();
    const entry = entries.get(id), other = entries.get(action.digital);
    if (!entry || !other || entry.deleted || other.deleted) return missing();
    const { paper } = entry, digital = other.paper;
    if (action.action === 'remove') {
      if (paper.digital !== digital.id || paper.revision !== action.revision) return stale();
      entry.paper = { ...paper, revision: `r${++serial}`, digital: undefined, digitalPages: undefined };
      return empty();
    }
    if (paper.digital !== action.replace || digital.digital || !active().includes(other)) return stale();
    if (id === digital.id || !isReceipt(paper) || (!isReceipt(digital) && !['Document', 'Paper'].includes(digital.kind))) return invalid();
    const result = comparison(paper, digital);
    if (action.action === 'compare') return json(result);
    if (action.action !== 'join' || result.token !== action.token || result.differences.length && !action.anyway) return stale();
    entry.paper = { ...paper, revision: `r${++serial}`, digital: digital.id, digitalPages: digital.pages };
    return empty();
  }

  function discard({ paper }: Entry) {
    if (paper.digital) entries.delete(paper.digital);
    entries.delete(paper.id);
  }

  function expire() {
    const date = day();
    for (const entry of entries.values()) if (entry.deleted && entry.deleted.expires <= date) discard(entry);
    for (const [token, plan] of undos) {
      if (plan.before.some(e => e.deleted && e.deleted.expires <= date) ||
          plan.after.some(e => entries.get(e.paper.id)?.paper.revision !== e.paper.revision)) undos.delete(token);
    }
  }

  function deleted(): Deleted[] {
    return [...entries.values()].filter(e => e.deleted).sort((a, b) => b.deleted!.order - a.deleted!.order)
      .map(({ deleted, paper: { id, revision, title, pages } }) =>
        ({ id, revision, title, pages, deleted: deleted!.day, expires: deleted!.expires }));
  }

  function remove(papers?: Revision[]) {
    if (!Array.isArray(papers) || !papers.length || !papers.every(validRevision) ||
        new Set(papers.map(p => p.id)).size !== papers.length) return invalid();
    for (const { id, revision } of papers) {
      const entry = entries.get(id);
      if (entry?.deleted && entry.paper.revision === revision) removals.set(id, revision);
    }
    setTimeout(() => {
      for (const { id, revision } of papers) {
        if (removals.get(id) !== revision) continue;
        const entry = entries.get(id);
        if (entry?.deleted && entry.paper.revision === revision) discard(entry);
        removals.delete(id);
      }
    }, 1000);
    return progress();
  }

  function commit(plan: Plan) {
    const undo = `u${++serial}`;
    for (const entry of plan.before) entries.delete(entry.paper.id);
    for (const entry of plan.after) entries.set(entry.paper.id, entry);
    undos.set(undo, plan);
    return undo;
  }

  function undo(token: string) {
    const plan = undos.get(token);
    if (!plan) return stale();
    for (const entry of plan.after) entries.delete(entry.paper.id);
    for (const before of plan.before) {
      const current = plan.after.find(e => e.paper.id === before.paper.id);
      const paper = { ...before.paper, ready: current?.paper.ready ?? before.paper.ready, revision: `r${++serial}` };
      entries.set(paper.id, { ...before, paper });
    }
    undos.delete(token);
    return empty();
  }

  function catalog(): Catalog {
    const list = active();
    const queue = list.flatMap(({ paper, skipped }) => paper.unsure.filter(key => !skipped.has(key)).map(key => ({ id: paper.id, key })));
    return {
      admin: true, inventory: true, purgeEnabled: true, today: day(), papers: list.map(e => card(e)), queue,
      unseen: queue.some(({ id }) => entries.get(id)!.arrived > seen), through: `seen-${arrivals}`,
    };
  }

  function originals(entry: Entry) {
    let extra = entry.pages.length;
    return entry.pages.flatMap(({ source, n }, i) => {
      const files = source.joined ? source.photos : source.photos?.slice(n - 1, n);
      return files?.map((photo, j) => ({ index: j ? ++extra : i + 1, page: i + 1, photo })) ?? [];
    });
  }

  function leaves(id: string) {
    const entry = entries.get(id) ?? active().find(e => e.paper.editions?.some(v => v.id === id));
    if (!entry || entry.deleted) return { pages: [], edition: 0 };
    const edition = Math.max(0, entry.paper.editions?.findIndex(v => v.id === id) ?? 0);
    return { entry, edition, pages: edition ? entry.pages.filter(p => p.n <= p.source.sample!.editions![edition]!.pages) : entry.pages };
  }

  function page(id: string, n: number, original = false) {
    const { entry, pages, edition } = leaves(id);
    if (!entry || !Number.isInteger(n) || n < 1) return;
    if (original) return originals(entry).find(photo => photo.index === n)?.photo;
    const ref = pages[n - 1];
    if (!ref) return;
    const { source } = ref;
    if (source.joined) return source.joined;
    return source.sample ? draw(source.sample, ref.n, edition).svg : source.photos?.[ref.n - 1] ?? pdfPage;
  }

  function original(id: string) {
    for (const entry of entries.values()) {
      if (entry.deleted) continue;
      const source = entry.pages.find(p => p.source.id === id)?.source;
      if (!source) continue;
      return source.original ?? new File([draw(source.sample!, 1).svg], source.name, { type: svgType });
    }
    const svg = page(id, 1);
    if (typeof svg === 'string' && !entries.has(id)) return new File([svg], `${id}.svg`, { type: svgType });
  }

  /** Only what the reader got wrong, as from the server. */
  function sonnet(id: string, lines: { text: string }[]) {
    return rereads.get(id)?.state === 'done' ? lines.slice(0, 5).map(line => line.text).join('\n') : undefined;
  }

  function image(id: string, n: number, _size: 'thumb' | 'full', original = false): string {
    const source = page(id, n, original);
    return typeof source === 'string' ? `data:${svgType},${encodeURIComponent(source)}` : source?.uri ?? '';
  }

  function reread(id: string) {
    const entry = entries.get(id);
    if (!entry || entry.deleted) return missing();
    if (!entry.paper.pages || entry.paper.ready !== entry.paper.pages) return invalid();
    const previous = rereads.get(id);
    if (previous && (previous.state === 'running' || previous.used)) return json(previous, 202);
    const result: Reread = { state: 'running', used: false, day: day() };
    rereads.set(id, result);
    setTimeout(() => {
      const paper = entries.get(id)?.paper;
      const sender = paper?.fields.sender;
      const alternative = sender?.choices[0];
      const changes: string[] = [];
      if (paper && sender?.unsure && !sender.corrected && alternative) {
        sender.choices = [];
        Object.assign(sender, alternative, { sure: .99, unsure: false });
        paper.sender = alternative.value;
        paper.unsure = paper.unsure.filter(key => key !== 'sender');
        paper.revision = `r${++serial}`;
        changes.push(`Sender: ${paper.sender}`);
      }
      rereads.set(id, { state: 'done', day: day(), used: true, changes });
    }, 1250);
    return json(result, 202);
  }

  function change(entry: Entry, edit: Change) {
    if (typeof edit.revision !== 'string') return invalid();
    if (edit.revision !== entry.paper.revision) return stale();
    const next = { ...entry, paper: structuredClone(entry.paper) };
    if (edit.action === 'skip') {
      next.skipped = new Set(entry.paper.unsure);
      next.readings = entry.readings.map(r => ({ ...r, skipped: r.value.unsure }));
    } else if (edit.action === 'describe') {
      const { description } = edit;
      const limit = Math.max(entry.paper.description?.length ?? 0, 20_000);
      if (typeof description !== 'string' || description.includes('\0') || description.length > limit) return invalid();
      if (description.trim()) next.paper.description = description;
      else delete next.paper.description;
    } else if (edit.action !== 'correct' || !correct(next, edit)) return invalid();
    next.paper.revision = `r${serial + 1}`;
    const undo = commit({ before: [entry], after: [next] });
    return json({ undo } satisfies Changed);
  }

  async function upload(body: RequestInit['body']) {
    if (!(body instanceof FormData)) return invalid();
    const files = body.getAll('file');
    if (!files.length || !files.every((file): file is File => typeof file !== 'string' && file.size > 0)) return invalid();
    const boundaries = body.getAll('starts');
    if (boundaries.length > 1 || boundaries.some(s => typeof s !== 'string')) return invalid();
    let starts: unknown;
    try {
      starts = JSON.parse(String(boundaries[0] ?? '[]'));
    } catch {
      return invalid();
    }
    if (!validStarts(starts, files.length)) return invalid();
    const long = body.get('long_page') === 'true';
    if (long && (starts.length || files.some(file => file.type === 'application/pdf'))) return invalid();
    let index = -1;
    for (const [key, value] of body) {
      if (key === 'file') index++;
      if (key === 'original' && index >= 0 && typeof value !== 'string') files[index] = value;
    }
    if (files.some(file => !['image/jpeg', 'image/png', 'application/pdf'].includes(file.type))) {
      return error(415, 'Choose JPEG, PNG or PDF files');
    }
    if (files.reduce((size, file) => size + file.size, 0) > 128 * 1024 * 1024) return error(413, 'Upload too large');
    const job = String(body.get('job') ?? `job-${++serial}`);
    if (long || body.has('more')) {
      const more = body.get('more') === 'true';
      if (jobs.has(job)) return json({ job, state: 'waiting', papers: [] } satisfies Upload, 202);
      if (body.has('job') && !parts.has(job)) return missing();
      files.unshift(...(parts.get(job) ?? []).slice(0, Number(body.get('first') ?? 1) - 1));
      if (long && files.length > 10 || files.length < 2 && !more) return invalid();
      parts.delete(job);
      if (more) {
        parts.set(job, files);
        return json({ job, state: 'waiting', papers: [] } satisfies Upload, 202);
      }
    }
    const advance = await prepare(job, files, starts, (entry, hash) => {
      const id = originalsByHash.get(hash);
      const previous = id && entries.get(id);
      if (previous) {
        delete previous.deleted;
        return active().find(e => e.paper.digital === id)?.paper.id ?? id;
      }
      entry.arrived = ++arrivals;
      entry.rank = ++serial;
      entries.set(entry.paper.id, entry);
      originalsByHash.set(hash, entry.paper.id);
      return entry.paper.id;
    }, id => entries.get(id), long);
    jobs.set(job, advance);
    return json({ job, state: 'waiting', papers: [] } satisfies Upload, 202);
  }

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const { pathname, searchParams } = new URL(path, 'https://papers.invalid');
    if (pathname === '/auth/sign-out') return empty();
    if (pathname === '/auth/connections') return json(connections);
    const ended = /^\/auth\/connections\/(\d+)\/end$/.exec(pathname)?.[1];
    if (ended) {
      const at = connections.findIndex(one => one.id === ended);
      if (at < 0) return error(404, 'This connection has ended');
      connections.splice(at, 1);
      return empty();
    }
    if (!pathname.startsWith('/api/v1/')) return missing();
    const [route, id, operation, number, extra, tail] = pathname.slice('/api/v1/'.length).split('/');
    const method = (init.method ?? 'GET').toUpperCase();
    if (route === 'redaction' && !id) {
      if (method === 'PUT') {
        const edit = read<typeof settings>(init.body);
        if (!edit || edit.revision !== settings.revision) return stale();
        settings = { ...edit, revision: settings.revision + 1 };
      }
      return json({ profile: 'local', ...settings });
    }
    if (route === 'papers' && id && operation === 'pages' && !number) {
      const found = leaves(id);
      return found.pages.length ? json(found.pages.map(({ source, n }) => {
        if (!source.sample) return;
        if (searchParams.get('text') !== 'true') return { ratio: 850 / 1100 };
        const { lines } = draw(source.sample, n, found.edition);
        return { ratio: 850 / 1100, lines: lines.map(line => line.text), sonnet: sonnet(id, lines) };
      }).map(page => page ?? null)) : missing();
    }
    if (route === 'papers' && id && operation === 'pages' && number && extra === 'layout') {
      const { entry, pages, edition } = leaves(id);
      const ref = pages[Number(number) - 1];
      if (!ref) return missing();
      if (!ref.source.sample) {
        const picture = page(id, Number(number), searchParams.get('original') === 'true');
        if (!picture) return missing();
        const file = typeof picture === 'string' ? new Blob([picture], { type: svgType }) : picture.file;
        const bytes = new Uint8Array(await file.arrayBuffer());
        return json({ image: btoa(Array.from(bytes, n => String.fromCharCode(n)).join('')), mime: file.type,
          lines: Number(number) > entry!.paper.ready ? undefined : [] });
      }
      const { svg, lines } = draw(ref.source.sample, ref.n, edition);
      if (searchParams.get('image') === 'false') return json({ lines, sonnet: sonnet(id, lines) });
      const original = searchParams.get('original') === 'true';
      const photo = original && ref.source.photos?.[ref.n - 1];
      if (original && !photo) return missing();
      if (photo) {
        const angle = 5 * Math.PI / 180;
        for (const line of lines) for (const point of line.quad) {
          const x = (point[0]! - .5) * .88 * 850, y = (point[1]! - .5) * .88 * 1100;
          point[0] = .5 + (x * Math.cos(angle) - y * Math.sin(angle)) / 850;
          point[1] = .5 + (x * Math.sin(angle) + y * Math.cos(angle)) / 1100;
        }
      }
      const image = new TextEncoder().encode(photo ? await photo.file.text() : svg);
      return json({ image: btoa(Array.from(image, n => String.fromCharCode(n)).join('')), lines, sonnet: photo ? undefined : sonnet(id, lines), mime: svgType });
    }
    const download = method === 'GET' && route === 'papers' && operation === 'pages' && extra === 'original';
    if (extra !== undefined && (!download || tail !== undefined)) return missing();
    expire();
    if (method === 'GET' && route === 'uploads' && id && !operation) {
      const result = jobs.get(id)?.(true);
      if (result?.state === 'done') {
        const earlier = active().filter(e => !result.papers.some(p => p.id === e.paper.id));
        for (const paper of result.papers) paper.matches = suggestions(paper, earlier);
      }
      return result?.papers.length ? json(result) : missing();
    }
    for (const advance of jobs.values()) advance();
    if (method === 'GET') {
      if (route === 'admin' && !id) return json(admin.data);
      if (route === 'catalog' && !id) return json(catalog());
      if (route === 'deleted' && !id) return json(deleted());
      if (route === 'removals' && !id) return progress();
      if (route === 'search' && !id) return json(search(searchParams.get('q') ?? '', active()));
      if (route !== 'papers' || !id) return missing();
      if (operation === 'pages' && number) {
        const size = searchParams.get('size');
        if (!/^\d+$/.test(number) || (!download && size !== 'thumb' && size !== 'full')) return invalid();
        const source = page(id, Number(number), download || searchParams.get('original') === 'true');
        if (!source) return missing();
        if (download && typeof source !== 'string') {
          return new Response(source.file, { headers: { ...headers, 'Content-Disposition': attachment(source.file) } });
        }
        return typeof source === 'string'
          ? new Response(source, { headers: { ...headers, 'Content-Type': svgType } })
          : new Response(source.file, { headers });
      }
      const entry = entries.get(id);
      if (number) return missing();
      if (operation === 'inventory') return json(inventory.get(id) ?? { state: 'none' } satisfies Inventory);
      if (!operation && entry && !entry.deleted) {
        const photos = originals(entry);
        const joined = entry.pages.some(({ source }) => source.joined);
        return json({ ...entry.paper, added: added(entry), reread: rereads.get(id), photos: photos.length ? photos.map(p => p.index) : undefined,
          joined: joined || undefined, photoPages: joined ? photos.map(p => p.page) : undefined });
      }
      if (operation === 'original') {
        const file = original(id);
        if (!file) return missing();
        return new Response(file, { headers: { ...headers, 'Content-Disposition': attachment(file) } });
      }
    }
    if (method === 'POST') {
      if (route === 'admin' && id === 'action' && !operation) {
        const body = read<AdminJob | AdminEnd>(init.body);
        if (!body) return invalid();
        const result = admin.act(body, key => entries.has(key) && !entries.get(key)!.deleted);
        if (result === 400) return invalid();
        if (result === 404) return missing();
        return result === 409 ? error(409, 'Paper count changed') : json(result);
      }
      if (route === 'uploads' && !id) return upload(init.body);
      if (route === 'removals' && !id) return remove(read<{ papers: Revision[] }>(init.body)?.papers);
      if (route === 'arrange' && !id) {
        const edit = read<Arrange>(init.body);
        if (!edit) return invalid();
        const plan = arrange(edit, entries, serial + 1, day);
        if (plan === 400) return invalid();
        if (plan === 404) return missing();
        if (plan === 409) return stale();
        const undo = commit(plan);
        return json({ undo, papers: plan.after.filter(e => !e.deleted).map(e => card(e)) } satisfies Arranged);
      }
      if (route === 'search' && !id) {
        const q = read<Query>(init.body)?.q;
        return typeof q === 'string' ? json(search(q, active())) : invalid();
      }
      if (route === 'seen' && !id) {
        const through = read<Seen>(init.body)?.through;
        if (typeof through !== 'string' || !/^seen-\d+$/.test(through)) return invalid();
        const watermark = Number(through.slice(5));
        if (watermark > arrivals) return invalid();
        seen = Math.max(seen, watermark);
        return empty();
      }
      if (route === 'papers' && id && operation === 'versions' && !number) return versions(id, read<Version>(init.body));
      if (route === 'papers' && id && operation === 'inventory' && !number) {
        const doc = entries.get(id)?.paper;
        if (!read<{ household?: number }>(init.body) || !doc || !isReceipt(doc)) return invalid();
        const url = `https://inventory.example.com/orders/invoices/${id}?household=1`;
        if (inventory.get(id)?.state !== 'paired') inventory.set(id, { state: 'waiting', url });
        return json(inventory.get(id));
      }
      if (route === 'papers' && id && operation === 'reread' && !number) return init.body ? invalid() : reread(id);
      if (route === 'papers' && id && operation === 'changes' && !number) {
        const entry = entries.get(id);
        if (!entry || entry.deleted) return missing();
        const edit = read<Change>(init.body);
        return edit ? change(entry, edit) : invalid();
      }
      if (route === 'undo' && id && !operation) return undo(id);
    }
    return missing();
  }

  return { request, image, photo: (id: string, n: number) => image(id, n, 'full', true) };
}
