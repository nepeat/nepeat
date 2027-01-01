import type { Arrange, Day, Field, Key, Line, Paper, Revision, SourcePage, Value } from '../../src/shared/types.js';
import { estimate, reading, type Entry } from './papers.js';

export function validStarts(starts: unknown, count: number): starts is number[] {
  return Array.isArray(starts) && starts.every((n, i) =>
    Number.isInteger(n) && n <= count && n > (i ? starts[i - 1] : 1));
}

function orderedPages(order: SourcePage[], inputs: Entry[]) {
  const remaining = new Map(inputs.map(({ paper }) => [paper.id, new Set(Array.from({ length: paper.pages }, (_, i) => i + 1))]));
  return Array.isArray(order) && order.every(ref => ref && remaining.get(ref.id)?.delete(ref.page))
    && [...remaining.values()].every(pages => !pages.size);
}

function project(value: Value, positions: Map<number, number>, keep: boolean) {
  const place = value.place;
  const page = place && positions.get(place.page);
  if (place ? !page : !keep) return;
  const choices = value.choices.flatMap(choice => {
    if (!choice.place) return [choice];
    const page = positions.get(choice.place.page);
    return page ? [{ ...choice, place: { ...choice.place, page } }] : [];
  });
  return { ...value, place: place && page ? { ...place, page } : null, choices };
}

function derive(inputs: Entry[], order: SourcePage[], keep: boolean, id: string, rank: number): Entry {
  const byId = new Map(inputs.map(e => [e.paper.id, e]));
  const pages = order.map(({ id, page }) => byId.get(id)!.pages[page - 1]!);
  const first = pages[0]!.source;
  const sources = [...new Set(pages.map(p => p.source))];
  const readings: Entry['readings'] = [];
  const lines: Line[] = [];
  const chapters: NonNullable<Paper['chapters']> = [];
  const keys = new Set<string>();
  const skipped = new Set<Key>();
  for (const entry of inputs) {
    const positions = new Map<number, number>();
    order.forEach((ref, i) => {
      if (ref.id === entry.paper.id) positions.set(ref.page, i + 1);
    });
    for (const { key, value, anchor, skipped } of entry.readings) {
      const page = anchor === null ? null : positions.get(anchor);
      if (page === undefined) continue;
      const mapped = project(value, positions, page !== null || keep);
      if (mapped) readings.push({ key, value: mapped, anchor: page, skipped });
    }
    for (const line of entry.paper.lines ?? []) {
      const amount = project(line.amount, positions, keep);
      if (!amount) continue;
      const key = keys.has(line.key) ? `line:${id}-${lines.length}` as const : line.key;
      keys.add(key);
      if (entry.skipped.has(line.key)) skipped.add(key);
      lines.push({ ...line, key, amount });
    }
    for (const chapter of entry.paper.chapters ?? []) {
      const page = positions.get(chapter.page);
      if (page) chapters.push({ name: chapter.name, page });
    }
  }
  const paper: Paper = {
    id, revision: `initial-${id}`, pages: pages.length, ready: pages.length,
    title: first.title, kind: first.kind, date: null, plain: pages[0]!.n === 1 && byId.get(order[0]!.id)!.paper.plain,
    thing: first.sample?.thing, original: first.sample?.original, unsure: [], fields: {},
    sources: sources.map(({ id, name }) => ({ id, name })),
  };
  const description = inputs.map(entry => entry.paper.description).filter(Boolean).join('\n\n');
  if (keep && description) paper.description = description;
  if (sources.length === 1 && first.sample?.editions) {
    paper.editions = first.sample.editions.map(({ name, pages: total }, i) => ({
      id: i ? `${id}-${i}` : id, name, pages: pages.filter(p => p.n <= total).length,
    })).filter(v => v.pages);
    if (paper.editions.length < 2) delete paper.editions;
  }
  const winners = new Map<Field, Entry['readings'][number]>();
  for (const candidate of readings) {
    const previous = winners.get(candidate.key);
    if (!previous || (!previous.value.corrected && candidate.value.corrected)) winners.set(candidate.key, candidate);
  }
  for (const [key, candidate] of winners) {
    const winner = candidate.value;
    if (candidate.skipped) skipped.add(key);
    const field = { ...winner, choices: [...winner.choices] };
    for (const other of readings) {
      const { value, place, corrected } = other.value;
      if (other.key === key && corrected && value && value !== winner.value && !field.choices.some(c => c.value === value)) {
        field.choices.push({ value, place });
      }
    }
    paper.fields[key] = field;
    if (field.value !== null) paper[key] = field.value;
    if (field.unsure) paper.unsure.push(key);
  }
  paper.fields.title ??= reading(paper.title, false);
  paper.fields.kind ??= reading(paper.kind, false);
  paper.fields.date ??= reading(null, false);
  if (lines.length) {
    paper.lines = lines.sort((a, b) => (a.amount.place?.page ?? 0) - (b.amount.place?.page ?? 0));
    for (const line of lines) if (line.amount.unsure) paper.unsure.push(line.key);
  }
  if (chapters.length) paper.chapters = chapters.sort((a, b) => a.page - b.page);
  estimate(paper);
  const arrived = Math.max(...inputs.map(e => e.arrived));
  return { paper, readings, pages, arrived, skipped, rank };
}

export interface Plan {
  before: Entry[];
  after: Entry[];
}

export function validRevision(ref: Revision) {
  return ref && typeof ref.id === 'string' && typeof ref.revision === 'string';
}

export function arrange(edit: Arrange, entries: Map<string, Entry>, serial: number, day: (offset?: number) => Day): Plan | 400 | 404 | 409 {
  const refs = edit.action === 'join' ? edit.papers : [edit.paper];
  if (!Array.isArray(refs) || !refs.every(validRevision)) return 400;
  if (edit.action === 'join' && (refs.length !== 2 || refs[0]!.id === refs[1]!.id)) return 400;
  const before: Entry[] = [];
  for (const { id, revision } of refs) {
    const entry = entries.get(id);
    if (!entry) return 404;
    if (entry.paper.digital && (edit.action === 'split' || edit.action === 'join')) return 409;
    if (entry.paper.revision !== revision || !!entry.deleted !== (edit.action === 'restore')) return 409;
    before.push(entry);
  }
  const entry = before[0]!;
  switch (edit.action) {
    case 'delete':
    case 'restore': {
      const deleted = edit.action === 'delete' ? { day: day(), expires: day(30), order: serial } : undefined;
      const paper = { ...entry.paper, revision: `r${serial}` };
      return { before, after: [{ ...entry, paper, deleted }] };
    }
    case 'split': {
      const { starts, keep } = edit;
      if (!validStarts(starts, entry.paper.pages) || !starts.length || !Number.isInteger(keep) || keep < 1 || keep > starts.length + 1) return 400;
      const after = [1, ...starts].map((start, i) => {
        const end = starts[i] ?? entry.paper.pages + 1;
        const pages = Array.from({ length: end - start }, (_, j) => ({ id: entry.paper.id, page: start + j }));
        return derive(before, pages, keep === i + 1, `split-${serial}-${i + 1}`, serial + i / (starts.length + 1));
      });
      return { before, after };
    }
    case 'join': {
      if (!orderedPages(edit.order, before)) return 400;
      return { before, after: [derive(before, edit.order, true, `join-${serial}`, serial)] };
    }
    default:
      return 400;
  }
}
