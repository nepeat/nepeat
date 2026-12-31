import type { Hit, Results } from '../../src/shared/types.js';
import { today } from './fixtures.js';
import { draw } from './pages.js';
import { added, type Entry } from './papers.js';

const ignored = new Set(('the a an about from of that this for my our in on at to one with last some thing ' +
  'was it is and when we got i me paper papers how do does can where').split(' '));
const synonyms = new Map(Object.entries({
  car: ['car', 'hatchback', 'vehicle'], vet: ['vet', 'veterinary'], cat: ['cat', 'biscuit'],
  taxes: ['tax', 'taxes'], landlord: ['landlord', 'alderfinch'], bank: ['bank', 'credit union'],
  washer: ['washer', 'washing machine'], electricity: ['power', 'electricity'], teeth: ['teeth', 'dental', 'dentist'],
  coffee: ['espresso', 'coffee'], heating: ['heating', 'boiler'], clean: ['clean', 'cleaning'], descale: ['descale', 'descaling'],
}));
const kinds = ['Letter', 'Bill', 'Receipt', 'Contract', 'Statement', 'Certificate', 'Warranty', 'Note', 'Manual', 'Datasheet', 'Reference', 'Recipe', 'Postcard', 'Paystub', 'Photo'];
const months = 'January February March April May June July August September October November December'.split(' ');
const seasons = new Map([['spring', 3], ['summer', 6], ['fall', 9], ['autumn', 9]]);

function interpret(query: string) {
  let kind: string | undefined;
  let year: string | undefined;
  let period: string | undefined;
  let start = 1, end = 12;
  const words: string[] = [];
  for (const token of query.toLowerCase().match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) ?? []) {
    if (ignored.has(token)) continue;
    const type = token === 'invoice' ? 'Bill' : kinds.find(name => name.toLowerCase() === token.replace(/s$/, ''));
    const month = token.length >= 3 ? months.findIndex(name => name.toLowerCase().startsWith(token)) : -1;
    const season = seasons.get(token);
    if (type) kind = type;
    else if (season) {
      start = season;
      end = season + 2;
      period = token[0]!.toUpperCase() + token.slice(1);
    } else if (month >= 0) {
      start = end = month + 1;
      period = months[month];
    } else if (/^20\d\d$/.test(token)) year = token;
    else words.push(token);
  }
  if (period) year ??= today.slice(0, 4);
  const understood = [kind, words.join(' '), [period, year].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const terms = words.map((word, i) => {
    const forms = (synonyms.get(word) ?? [word]).map(form => form.replaceAll('.', '\\.'));
    if (i < words.length - 1 && /^[a-z]{3,}$/.test(word)) forms.push(`${word.replace(/s$/, '')}s?`);
    if (i === words.length - 1 && query.trimEnd().toLowerCase().endsWith(word)) forms.push(`${word.replaceAll('.', '\\.')}[\\p{L}\\p{N}]*`);
    return new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
  });
  return { understood, terms, words, year, start, end, kind };
}

function oneEdit(word: string) {
  if (!/^[a-z]{6,20}$/.test(word)) return;
  const forms = [...word].flatMap((letter, i) => {
    const left = word.slice(0, i), right = word.slice(i + 1);
    const edits = [`${left}[a-z]?${right}`, `${left}[a-z]${letter}${right}`];
    if (right) edits.push(`${left}${right[0]}${letter}${right.slice(1)}`);
    return edits;
  });
  return new RegExp(`^(?:${forms.join('|')}|${word}[a-z])$`);
}

export function search(query: string, entries: Entry[], retry = true): Results {
  const { understood, terms, words, year, start, end, kind } = interpret(query);
  const results: Results = { understood, words: [...words], found: [], almost: [] };
  if (!understood) return results;
  const typo = retry && words.length === 1 && !kind ? oneEdit(words[0]!) : undefined;
  const alternatives = new Set<string>();
  const exact = new Set<string>();
  const day = (entry: Entry) => entry.paper.date ?? added(entry)!;
  for (const entry of entries.sort((a, b) => day(b).localeCompare(day(a)))) {
    const { paper, pages } = entry;
    const date = day(entry);
    const { id, title, sender, maker, model, summary, amount, thing, lines } = paper;
    const sources = [...new Set(pages.map(p => p.source))];
    const about = [title, sender, paper.number, paper.recipient, paper.tracking, paper.event, paper.message, maker, model, paper.kind, thing?.name, thing?.model, thing?.tag,
      ...sources.map(s => s.title)].join(' ');
    const inside = pages.flatMap(({ source: { sample }, n }, index) => {
      const match = sample?.inside?.find(p => p.page === n);
      return sample && match ? [{ ...match, sample, n, page: index + 1 }] : [];
    });
    const text = [about, summary, paper.description, amount, paper.gross, ...sources.map(s => s.sample?.words), ...inside.map(p => `${p.head} ${p.text}`),
      ...(paper.paystub?.rows ?? []).map(row => `${row.name} ${row.current ?? ''} ${row.ytd ?? ''}`),
      ...(lines ?? []).map(l => `${l.name} ${l.amount.value}`)].join(' ');
    if (!terms.every(term => term.test(text))) {
      if (typo) for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
        if (typo.test(token)) alternatives.add(token);
      }
      continue;
    }
    const last = words.at(-1);
    if (last) for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if (token === last) exact.add(id);
      if (token.startsWith(last) && !results.words.includes(token)) results.words.push(token);
    }
    const kindOk = !kind || kind === paper.kind;
    const month = Number(date.slice(5, 7));
    const dateOk = !year || (date.slice(0, 4) === year && (start === 1 && end === 12 || month >= start && month <= end));
    const hit: Hit = { id, passages: [], lines: [] };
    if (terms.some(term => term.test(paper.description ?? ''))) hit.inDescription = true;
    if (kindOk && dateOk) results.found.push(hit);
    else if (kindOk !== dateOk && terms.length) {
      hit.off = kindOk ? 'date' : 'kind';
      results.almost.push(hit);
    } else continue;

    const wanted = terms.filter(term => !term.test(about));
    if (wanted.length) {
      hit.passages = inside.map(p => ({
        ...p, score: wanted.reduce((sum, t) => sum + (t.test(p.head) ? 2 : t.test(p.text) ? 1 : 0), 0),
      })).filter(p => p.score).sort((a, b) => b.score - a.score || a.page - b.page).map(({ sample, n, page, text }) => ({
        page, text, places: draw(sample, n).spots.filter(s => s.key === 'inside').map(s => ({ ...s.place, page })),
      }));
    }
    for (const line of lines ?? []) {
      const value = line.amount.value;
      if (value && wanted.length && wanted.every(term => term.test(`${line.name} ${value}`))) {
        hit.lines.push({ name: line.name, amount: value });
      }
    }
  }
  if (!results.found.length && !results.almost.length && alternatives.size === 1) {
    const corrected = query.toLowerCase().replace(words[0]!, [...alternatives][0]!);
    const alternative = search(corrected, entries, false);
    if (alternative.found.length) return alternative;
  }
  results.found.sort((a, b) => Number(exact.has(b.id)) - Number(exact.has(a.id)));
  return results;
}
