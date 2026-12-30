import type { Card, Day, Hit, Results } from '../shared/types.js';
import type { Match } from './cover.js';
import { lastDay, placed } from './rules.js';

export type Shape = 'shelves' | 'list';
export const columns = ['title', 'sender', 'kind', 'date', 'amount'] as const;
export type Column = typeof columns[number];
export type Sort = Column | `-${Column}`;
export const facets = ['kind', 'sender', 'thing', 'year'] as const;
export type Facet = typeof facets[number];
export const NO_DATE = 'none';

/** What the page shows. All of it is in the address. */
export interface Ask extends Record<Facet, string[]> {
  view: Shape;
  q: string;
  sort?: Sort;
  from?: Day;
  to?: Day;
  min?: number;
  max?: number;
  look?: boolean;
}

export const everything = (view: Shape): Ask => ({ view, q: '', kind: [], sender: [], thing: [], year: [] });
export const filterCount = (ask: Ask) => facets.reduce((sum, facet) => sum + ask[facet].length, 0)
  + (ask.from || ask.to ? 1 : 0) + (ask.min !== undefined || ask.max !== undefined ? 1 : 0) + (ask.look ? 1 : 0);

const isSort = (text: string | null): text is Sort => columns.includes(text?.replace(/^-/, '') as Column);
const isDay = (text: string | null): text is Day => /^\d{4}-\d\d-\d\d$/.test(text ?? '') && !Number.isNaN(Date.parse(text!));

/** Dollars, also for what was paid in another currency when its rate is known. */
export function dollars({ amount, estimate }: Card) {
  return amount?.startsWith('USD') ? Number(amount.slice(3)) : estimate?.usd;
}

export function valuesOf(doc: Card, facet: Facet): string[] {
  if (facet === 'kind') return [doc.kind];
  if (facet === 'year') return [placed(doc)?.slice(0, 4) ?? NO_DATE];
  if (facet === 'thing') return [...new Set([doc.thing?.tag, doc.original?.tag])].filter(tag => tag !== undefined);
  return [...new Set([doc.sender, doc.maker])].filter(name => !!name) as string[];
}

const isDigit = (letter = '') => /\p{N}/u.test(letter);

/** The same for names that differ only in case, punctuation and spaces. "Unit 1-2" is not "Unit 12". */
const sameName = (name: string) => name.normalize('NFKC').toLowerCase()
  .replace(/[\p{P}\s]+/gu, (gap, at: number, text: string) => isDigit(text[at - 1]) && isDigit(text[at + gap.length]) ? ' ' : '') || name;

function read(papers: Card[], match?: Match) {
  const uses = { kind: new Map<string, number>(), sender: new Map<string, number>() };
  for (const doc of papers) for (const facet of ['kind', 'sender'] as const) {
    for (const name of valuesOf(doc, facet)) uses[facet].set(name, (uses[facet].get(name) ?? 0) + 1);
  }
  const best = (uses: Map<string, number>) => {
    const names = new Map<string, string>();
    const open = new Set<string>();
    for (const [name] of [...uses].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))) {
      const same = sameName(name);
      // One that redaction covers goes first. Else the choice would name whose papers those are.
      if (names.has(same) && !(open.has(same) && match?.(name).length)) continue;
      names.set(same, name);
      if (match?.(name).length) open.delete(same);
      else open.add(same);
    }
    const kept = new Map<string, string>();
    return (name: string) => {
      let spelled = kept.get(name);
      if (spelled === undefined) kept.set(name, spelled = names.get(sameName(name)) ?? name);
      return spelled;
    };
  };
  const names = { kind: best(uses.kind), sender: best(uses.sender) };
  const spell = (facet: Facet, value: string) => facet === 'kind' || facet === 'sender' ? names[facet](value) : value;
  const values = new WeakMap<Card, string[][]>();
  function known(doc: Card) {
    let own = values.get(doc);
    if (!own) values.set(doc, own = facets.map(facet => [...new Set(valuesOf(doc, facet).map(value => spell(facet, value)))]));
    return own;
  }
  return { spell, known };
}

const catalogs = new WeakMap<Card[], { match?: Match } & ReturnType<typeof read>>();
/** Every name under its most frequent spelling in all papers. */
function reading(papers: Card[], match?: Match) {
  let kept = catalogs.get(papers);
  if (!kept || kept.match !== match) catalogs.set(papers, kept = { match, ...read(papers, match) });
  return kept;
}

/** The same filters under the spellings of these papers, each once. */
export function spelled(ask: Ask, papers: Card[], match?: Match): Ask {
  const { spell } = reading(papers, match);
  const next = { ...ask };
  for (const facet of facets) next[facet] = [...new Set(ask[facet].map(value => spell(facet, value)))];
  return facets.every(facet => next[facet].join('\n') === ask[facet].join('\n')) ? ask : next;
}

const plain = (text: string) => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[\p{Pd}&/]/gu, ' ')
  .replace(/\p{P}/gu, '').replace(/\s+/gu, ' ').trim();

/** Whether a name contains what was typed, without a look at case, accents and punctuation. Nothing typed: `undefined`. */
export function finder(typed: string) {
  const text = plain(typed);
  if (!text) return undefined;
  const joined = text.replaceAll(' ', '');
  const isLoose = joined.length > 2 || joined !== text;
  return (name: string) => {
    const own = plain(name);
    return own.includes(text) || isLoose && own.replaceAll(' ', '').includes(joined);
  };
}

/** Stands for a value that redaction covers. It is found again among the papers. */
function stand(value: string) {
  let hash = 2166136261;
  for (const letter of value) hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619) >>> 0;
  return `~${hash.toString(36)}`;
}

/** After the #, which the browser does not send, because proxies write addresses into their logs. */
export function toAddress(ask: Ask, covered: (text: string) => boolean) {
  const params = new URLSearchParams({ view: ask.view });
  const safe = (text: string) => text.startsWith('~') || covered(text) ? stand(text) : text;
  if (ask.q) params.set('q', safe(ask.q));
  for (const facet of facets) for (const value of ask[facet]) params.append(facet, safe(value));
  for (const key of ['from', 'to', 'min', 'max', 'sort'] as const) {
    if (ask[key] !== undefined) params.set(key, safe(String(ask[key])));
  }
  if (ask.look) params.set('look', '1');
  return params.toString();
}

/** What cannot be read is left out. */
export function fromAddress(text: string, papers: Card[], remembered: Shape): Ask {
  const params = new URLSearchParams(text);
  const view = params.get('view');
  const ask = everything(view === 'list' || view === 'shelves' ? view : remembered);
  const q = params.get('q')?.trim() ?? '';
  if (!/^~[0-9a-z]+$/.test(q)) ask.q = q;
  for (const facet of facets) {
    const given = [...new Set(params.getAll(facet))];
    const stands = given.some(value => value.startsWith('~')) ?
      new Map(papers.flatMap(doc => valuesOf(doc, facet)).map(value => [stand(value), value])) : undefined;
    ask[facet] = given.map(value => value.startsWith('~') ? stands!.get(value) : value).filter(value => !!value) as string[];
  }
  Object.assign(ask, spelled(ask, papers));
  for (const key of ['from', 'to'] as const) {
    const day = params.get(key);
    if (isDay(day)) ask[key] = day;
  }
  for (const key of ['min', 'max'] as const) {
    const number = params.get(key);
    if (number?.trim() && Number.isFinite(Number(number))) ask[key] = Number(number);
  }
  const sort = params.get('sort');
  if (isSort(sort)) ask.sort = sort;
  if (params.get('look') === '1') ask.look = true;
  return ask;
}

export type Counts = Record<Facet, Map<string, number>> & { look: number };

/**
 * The papers that fit. The number behind a choice says how many there are with it and everything else that is set, so a
 * paper that only fails in one place still counts there. `all`: the papers that names are spelled after.
 */
export function sift(papers: Card[], ask: Ask, match?: Match, all = papers) {
  const { spell, known } = reading(all, match);
  const counts: Counts = { kind: new Map(), sender: new Map(), thing: new Map(), year: new Map(), look: 0 };
  const wanted = Object.fromEntries(facets.map(facet => [facet, new Set(ask[facet].map(value => spell(facet, value)))])) as Record<Facet, Set<string>>;
  const shown: Card[] = [];
  for (const doc of papers) {
    const own = known(doc);
    const failed: (Facet | 'look' | 'range')[] = [];
    facets.forEach((facet, i) => {
      if (wanted[facet].size && !own[i]!.some(value => wanted[facet].has(value))) failed.push(facet);
    });
    if (ask.look && !doc.unsure.length) failed.push('look');
    const day = placed(doc);
    if (ask.from && !(day && lastDay(day) >= ask.from) || ask.to && !(day && day <= ask.to)) failed.push('range');
    if (ask.min !== undefined || ask.max !== undefined) {
      const amount = dollars(doc);
      if (amount === undefined || amount < (ask.min ?? -Infinity) || amount > (ask.max ?? Infinity)) failed.push('range');
    }
    if (!failed.length) shown.push(doc);
    if (failed.length > 1) continue;
    facets.forEach((facet, i) => {
      if (failed.length && failed[0] !== facet) return;
      for (const value of own[i]!) counts[facet].set(value, (counts[facet].get(value) ?? 0) + 1);
    });
    if (doc.unsure.length && (!failed.length || failed[0] === 'look')) counts.look++;
  }
  return { shown, counts };
}

const letters = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** Papers without the value come last, whichever way it goes. Equal ones stay as they were. */
export function sorted(papers: Card[], sort: Sort) {
  const column = sort.replace(/^-/, '') as Column;
  const way = sort.startsWith('-') ? -1 : 1;
  const keyed = papers.map(doc => ({ doc, key: column === 'amount' ? dollars(doc) : column === 'date' ? placed(doc) : (column === 'sender' ? doc.sender ?? doc.maker : doc[column]) || undefined }));
  return keyed.sort(({ key: a }, { key: b }) => {
    if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
    if (column === 'title' || column === 'sender' || column === 'kind') return way * letters.compare(String(a), String(b));
    return a < b ? -way : a > b ? way : 0;
  }).map(({ doc }) => doc);
}

export const defaultSort = (ask: Ask): Sort | undefined => ask.sort ?? (ask.q ? undefined : '-date');

/** The first tap on a column, the other way round, and back to what it was. */
export function nextSort(ask: Ask, column: Column): Sort | undefined {
  const first: Sort = column === 'date' || column === 'amount' ? `-${column}` : column;
  const second: Sort = first === column ? `-${column}` : column;
  const now = defaultSort(ask);
  return now === first ? second : now === second ? undefined : first;
}

export function answer(papers: Card[], ask: Ask, results: Results | undefined, match?: Match) {
  // Only the list has a choice of the order.
  const sort = defaultSort(ask.view === 'shelves' ? { ...ask, sort: undefined } : ask);
  const order = (docs: Card[]) => sort ? sorted(docs, sort) : docs;
  if (!results) {
    const { shown, counts } = sift(papers, ask, match);
    return { shown: order(shown), almost: [], counts };
  }
  const byId = new Map(papers.map(doc => [doc.id, doc]));
  const pick = (ids: string[]) => ids.map(id => byId.get(id)).filter(doc => doc !== undefined);
  const { shown, counts } = sift(pick([...results.found.map(hit => hit.id), ...results.rest ?? []]), ask, match, papers);
  return { shown: order(shown), almost: order(sift(pick(results.almost.map(hit => hit.id)), ask, match, papers).shown), counts };
}

export type Answer = ReturnType<typeof answer>;

const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The server gives back the words of a search one by one, in small letters and without the ones between them, where a rule
 * for a whole name does not see it. So a word is covered when it was typed inside of what is covered.
 */
export function coverWords(words: string[], typed: string, match: Match | undefined) {
  if (!match) return words;
  const covers = [typed, words.join(' ')].flatMap(text => match(text).map(({ start, end, replacement }) => {
    while (start > 0 && /[\p{L}\p{N}\p{M}]/u.test(text[start - 1]!)) start--;
    while (end < text.length && /[\p{L}\p{N}\p{M}]/u.test(text[end]!)) end++;
    return { text: text.slice(start, end).toLowerCase(), instead: replacement === '████' ? 'Redacted' : replacement };
  }));
  const shown: string[] = [];
  let last: string | undefined;
  for (const word of words) {
    const own = match(word);
    const cover = own.length ? { instead: own[0]!.replacement === '████' ? 'Redacted' : own[0]!.replacement } :
      covers.find(({ text }) => wordsIn(word).some(part => text.includes(part)));
    if (!cover) shown.push(word);
    else if (cover.instead !== last) shown.push(cover.instead);
    last = cover?.instead;
  }
  return shown;
}

const MISSING = 'Missing: ';

export function coverResults(results: Results, typed: string, match: Match | undefined): Results {
  if (!match) return results;
  const cover = (list: string) => coverWords(list.split(', '), typed, match).join(', ');
  const hits = (hits: Hit[]) => hits.map(hit => hit.off?.startsWith(MISSING) ? { ...hit, off: MISSING + cover(hit.off.slice(MISSING.length)) } : hit);
  return { ...results, understood: cover(results.understood), found: hits(results.found), almost: hits(results.almost) };
}
