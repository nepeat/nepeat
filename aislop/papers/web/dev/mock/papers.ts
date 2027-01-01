import type { Card, Change, Day, Field, Key, Line, Paper, Place, Value } from '../../src/shared/types.js';
import { currencyDigits, isReceipt, lastDay, paperKinds, receiptKind } from '../../src/client/rules.js';
import { senders } from './artwork.js';
import { today, type Sample } from './fixtures.js';
import { draw } from './pages.js';

interface Source {
  id: string;
  name: string;
  title: string;
  kind: string;
  uploaded: Day;
  sample?: Sample;
  original?: File;
  photos?: { uri: string; file: File }[];
  joined?: { uri: string; file: File };
}

export interface Entry {
  paper: Paper;
  pages: { source: Source; n: number }[];
  readings: { key: Field; value: Value; anchor: number | null; skipped?: boolean }[];
  deleted?: { day: Day; expires: Day; order: number };
  skipped: Set<Key>;
  arrived: number;
  rank: number;
}

export function filed(paper: Paper, sample?: Sample, original?: File, photos?: Source['photos']): Entry {
  const { id, title, kind } = paper;
  const source = { id, title, kind, uploaded: sample?.uploaded ?? today, name: original?.name ?? `${id}.svg`, sample, original, photos };
  const pages = Array.from({ length: paper.pages }, (_, i) => ({ source, n: i + 1 }));
  const readings = fields.flatMap(key => paper.fields[key] ? [{ key, value: paper.fields[key], anchor: paper.fields[key].place?.page ?? 1 }] : []);
  return { paper, pages, readings, skipped: new Set(), arrived: 0, rank: 0 };
}

/** The same as on the server. */
export function added({ paper, pages }: Entry): Day | undefined {
  return paper.date ? undefined : pages.map(page => page.source.uploaded).sort()[0] ?? today;
}

export function card(entry: Entry): Card {
  const { fields, lines, paystub, chapters, revision, sources, description, ...rest } = entry.paper;
  return { ...rest, added: added(entry) };
}

const fields: Field[] = ['title', 'sender', 'number', 'recipient', 'tracking', 'event', 'message', 'kind', 'summary', 'maker', 'model', 'date', 'due', 'ends', 'amount', 'gross'];
const rates = [
  { code: 'EUR', day: today, rate: 1.091 },
  { code: 'EUR', day: '2026-10-17', rate: 1.084 },
  { code: 'JPY', day: today, rate: 0.00641 },
  { code: 'JPY', day: '2026-12-15', rate: 0.00638 },
];

export function estimate(paper: Paper) {
  delete paper.estimate;
  const day = paper.due && lastDay(paper.due) >= today ? today : paper.date && lastDay(paper.date);
  if (!day || !paper.amount) return;
  const quote = rates.find(r => paper.amount!.startsWith(r.code) && r.day <= day);
  if (quote) {
    const usd = Math.round(Number(paper.amount.slice(3)) * quote.rate * 100) / 100;
    paper.estimate = { usd, rate: quote.rate, day: quote.day };
  }
}

export function reading(value: string | null, unsure: boolean, place: Place | null = null): Value {
  return { value, state: value === null ? 'none' : 'found', sure: unsure ? .52 : .99,
    unsure, corrected: false, place, choices: [] };
}

function detail(base: Card): Paper {
  const paper: Paper = { ...base, revision: `initial-${base.id}`, fields: {} };
  for (const key of fields) {
    const value = base[key];
    if (value !== undefined) paper.fields[key] = reading(value, base.unsure.includes(key));
  }
  estimate(paper);
  return paper;
}

export function uploadPaper(id: string, title: string, pages: number) {
  if (title === 'chaos-post') return detail({
    id, title: 'Chaos Post postcard', pages, ready: 1, kind: 'Postcard', date: null, plain: false, unsure: [],
    sender: 'Robin Assembly Moonbeam', recipient: 'Mira Test DECT 1234', tracking: '88MOONBEAM0000TEST99',
    message: 'Meet me by the moon rover at sunset.\nI will bring the spare stars.',
    summary: 'Postcard from Robin Assembly Moonbeam to Mira Test DECT 1234.',
  });
  return detail({ id, title, pages, ready: 1, kind: 'Document', date: today, plain: false, unsure: ['date'] });
}

export function samplePaper(doc: Sample): Paper {
  const { id, title, kind, pages, thing, original, short, summary, due, ends, paper: p } = doc;
  const sender = p.from && senders[p.from].name;
  const book = p.tpl === 'manual' || p.tpl === 'datasheet';
  const plain = p.tpl === 'manual' ? !p.photo : p.tpl === 'datasheet' && !p.pictured;
  const model = p.tpl === 'manual' ? p.model : p.tpl === 'datasheet' ? p.part : undefined;
  const money = (s: string) => (doc.currency ?? 'USD') + s.replaceAll(',', '');
  const bill = p.tpl === 'bill' || p.tpl === 'receipt';
  const paper = detail({
    id, title, kind, pages, ready: pages, thing, original, short, summary, due, ends, sender, number: doc.number,
    plain, model, maker: book ? sender : undefined, date: doc.date ?? null,
    amount: bill ? money(p.total) : doc.amount, unsure: doc.unsure ? [doc.unsure] : [],
    gross: p.tpl === 'paystub' ? p.gross : undefined,
    editions: doc.editions?.map(({ name, pages }, i) => ({ id: i ? `${id}-${i}` : id, name, pages })),
  });
  if (p.tpl === 'paystub') paper.paystub = p.data;
  if (doc.chapters) paper.chapters = doc.chapters.map(([name, page]) => ({ name, page }));
  const spots = draw(doc, 1).spots;
  if (p.tpl === 'receipt') spots.push(...draw(doc, 2).spots);
  for (const key of fields) {
    const field = paper.fields[key];
    if (!field) continue;
    const matches = spots.filter(spot => spot.key === key || key === 'maker' && spot.key === 'sender');
    field.place = matches[0]?.place ?? null;
    for (const { value, place } of matches.slice(1)) {
      if (value && value !== field.value) field.choices.push({ value, place });
    }
    if (key === 'kind' && doc.unsure === key) field.choices.push({ value: 'Prescription', place: null });
  }
  if (bill) {
    const rows = [...p.items, ...p.sums ?? []];
    const role = (name: string) => name === 'Veterinary services' ? 'subtotal' : name === 'Paid by card' ? 'payment' : null;
    const gap = rows.reduce((rest, [name, value, , unread]) => unread || role(name) ? rest : rest - Math.round(Number(value.replaceAll(',', '')) * 100),
      Math.round(Number(p.total.replaceAll(',', '')) * 100));
    paper.lines = rows.map(([name, amount, quantity, unread], i): Line => {
      const key = `line:${i}` as const;
      const place = spots.find(s => s.key === key)!.place;
      if (unread) paper.unsure.push(key);
      const kind = /discount/i.test(name) ? 'discount' : /tax/i.test(name) ? 'tax'
        : /shipping|delivery/i.test(name) ? 'shipping' : 'item';
      return { key, name, kind: role(name) ?? kind, quantity, amount: reading(money(unread ? (gap / 100).toFixed(2) : amount), !!unread, place) };
    });
    if (gap && rows.length && !rows.some(row => row[3])) {
      paper.fields.amount!.unsure = true;
      paper.fields.amount!.sure = .52;
      paper.unsure.push('amount');
    }
  }
  return paper;
}

function validPlace(place: Place | null, pages: number) {
  if (place === null) return true;
  if (!place || !Number.isInteger(place.page) || place.page < 1 || place.page > pages) return false;
  if (!Array.isArray(place.box) || place.box.length !== 4 || !place.box.every(Number.isFinite)) return false;
  const [x, y, width, height] = place.box;
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1;
}

function validValue(key: Key, value: string | null) {
  if (value === null) return key !== 'title' && key !== 'kind';
  if (typeof value !== 'string' || !value.trim()) return false;
  if (key === 'date' || key === 'due' || key === 'ends') {
    return /^\d{4}(-\d\d(-\d\d)?)?$/.test(value) && Number.isFinite(Date.parse(value))
      && new Date(value).toISOString().slice(0, value.length) === value;
  }
  if (key === 'amount' || key === 'gross' || key.startsWith('line:')) {
    const fraction = value.split('.')[1];
    const digits = currencyDigits(value.slice(0, 3));
    return /^[A-Z]{3}-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value.slice(3)))
      && (!fraction || fraction.length === digits || digits === 3 && fraction.length === 2 || !digits && fraction === '00');
  }
  return true;
}

export function correct(entry: Entry, { key, value, place }: Extract<Change, { action: 'correct' }>) {
  const { paper } = entry;
  if (typeof key !== 'string' || !validValue(key, value) || !validPlace(place, paper.pages)) return false;
  if (key === 'number' && !isReceipt(paper)) return false;
  if (key === 'kind' && value) {
    const typed = value.trim().toLowerCase();
    value = receiptKind(typed) ?? paperKinds.find(kind => kind.toLowerCase() === typed) ?? value;
  }
  const corrected = { ...reading(value, false, place), sure: 1, corrected: true };
  if (key.startsWith('line:')) {
    const line = paper.lines?.find(row => row.key === key);
    if (!line || (paper.amount && value && value.slice(0, 3) !== paper.amount.slice(0, 3))) return false;
    line.amount = corrected;
  } else {
    const field = fields.find(name => name === key);
    if (!field) return false;
    const before = paper.fields[field];
    if (before) {
      corrected.choices = before.choices.filter(choice => choice.value !== value);
      if (before.value && before.value !== value) corrected.choices.push({ value: before.value, place: before.place });
    }
    paper.fields[field] = corrected;
    const previous = entry.readings.find(r => r.key === field && r.value.corrected);
    entry.readings = [{ key: field, value: corrected, anchor: place?.page ?? null }, ...entry.readings.filter(r => r !== previous)];
    if (value !== null) paper[field] = value;
    else if (field === 'date') paper.date = null;
    else if (field !== 'title' && field !== 'kind') delete paper[field];
    estimate(paper);
  }
  paper.unsure = paper.unsure.filter(k => k !== key);
  return true;
}
