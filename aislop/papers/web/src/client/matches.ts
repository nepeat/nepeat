import { RE2JS, RE2JSSyntaxException } from 're2js';

export type Rule = { kind: 'name' | 'text' | 'pattern'; text: string; replacement?: string; alone?: boolean };
export type Span = { start: number; end: number; replacement: string };

export const examples: Record<string, string> = {
  SSN: String.raw`\b\d{3}[ -]?\d{2}[ -]?\d{4}\b`,
  'Credit card': String.raw`\b(?:\d{13,19}|\d{4}(?:[ -]\d{4}){2}[ -]\d{1,4}(?:[ -]\d{3})?|\d{4}[ -]\d{6}[ -]\d{4,5})\b`,
};

const cover = '████';
type Word = { key: string; start: number; end: number };
type Find = (text: string, words: Word[], add: (start: number, end: number) => void) => void;

function words(text: string): Word[] {
  const result: Word[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}\p{M}]+(?:(?!['’]s\b)['’\p{Pd}][\p{L}\p{N}\p{M}]+)*/giu)) {
    const key = m[0].normalize('NFKD').toLowerCase().replace(/[\p{M}'’\p{Pd}]/gu, '');
    if (key) result.push({ key, start: m.index, end: m.index + m[0].length });
  }
  return result;
}

function parts(text: string) {
  const keys = words(text).map(w => w.key);
  if (keys.length > 1 && text.includes(',')) keys.push(keys.shift()!);
  return keys;
}

const common = new Set([
  'bill', 'cash', 'chase', 'dawn', 'faith', 'frank', 'grace', 'grant', 'hope', 'jack', 'june', 'just', 'mark',
  'may', 'page', 'pat', 'penny', 'ray', 'rose', 'summer', 'will',
]);

export function defaultAlone(text: string): boolean {
  const first = parts(text)[0];
  return !!first && first.length >= 4 && !common.has(first);
}

function edits(a: string, b: string, budget: number, i = 0, j = 0): number {
  if (Math.abs((a.length - i) - (b.length - j)) > budget) return Infinity;
  while (i < a.length && a[i] === b[j]) { i++; j++; }
  if (i === a.length || j === b.length) return a.length - i + b.length - j;
  if (!budget) return Infinity;
  return 1 + Math.min(
    edits(a, b, budget - 1, i + 1, j + 1),
    edits(a, b, budget - 1, i + 1, j),
    edits(a, b, budget - 1, i, j + 1),
  );
}

function name(keys: string[], alone: boolean): Find {
  const first = keys[0]!;
  const last = keys.length > 1 ? keys.at(-1)! : '';
  const joined = first + last;
  const reversed = last + first;
  const full = keys.join('');
  const budget = joined.length >= 10 ? 2 : joined.length >= 6 ? 1 : 0;
  const distinctive = !common.has(first) && first.length >= 6;
  const cost = (value: string, target: string) => edits(value, target, target.length <= 3 ? 0 : budget);
  return (text, tokens, add) => {
    for (let i = 0; i < tokens.length; i++) {
      const { key, start, end } = tokens[i]!;
      const next = tokens[i + 1];
      const forward = key.length < first.length && key[0] !== first[0] ? Infinity : cost(key, first);
      if (last) {
        const third = tokens[i + 2];
        const split = next && key.length + next.key.length === joined.length && key + next.key === joined;
        const space = next && (split || forward <= budget) && /^\s+$/u.test(text.slice(end, next.start));
        const reverse = next && third?.key !== last && /^\s*,\s*$/u.test(text.slice(end, next.start))
          && cost(key, last) + cost(next.key, first) <= budget;
        if (next && (reverse || (space && (split || forward + cost(next.key, last) <= budget)))) {
          add(start, next.end);
          i++;
          continue;
        }
        if (key === full || (key !== first && (edits(key, joined, budget) <= budget || edits(key, reversed, budget) <= budget))) {
          add(start, end);
          continue;
        }
        if (space && next && third && next.key !== first && forward <= budget && forward + cost(third.key, last) <= budget
          && /^\.?\s+$/u.test(text.slice(next.end, third.start))
          && /^\p{L}+$/u.test(next.key) && !/^(the|and|for|to|of|in|is|or|at|with|an|this|that)$/u.test(next.key)
          && (next.key.length === 1 || !common.has(first) || /^\p{Lu}/u.test(text.slice(next.start)))) {
          add(start, third.end);
          i += 2;
          continue;
        }
      }
      if (alone && (key === first || (distinctive && key.length === first.length && forward === 1
        && (/^\p{Lu}/u.test(text.slice(start)) || /\d/.test(key))))) add(start, end);
    }
  };
}

function luhn(text: string) {
  const digits = text.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0 && !/^(\d)\1+$/.test(digits);
}

function prepare(rule: Rule): Find | string {
  if (typeof rule?.text !== 'string' || !rule.text.trim()) return 'Enter something to hide.';
  const { kind, text } = rule;
  if (kind === 'name') {
    const keys = parts(text);
    if (!keys.length || !/\p{L}/u.test(text)) return 'Enter a name.';
    const alone = rule.alone ?? defaultAlone(text);
    if (!alone && keys.length < 2) return 'Include a family name or allow the first name on its own.';
    return name(keys, alone);
  }
  if (kind !== 'pattern' && kind !== 'text') return 'Unknown rule type.';
  if (text.length > 256) return 'Use at most 256 characters.';
  if (kind === 'text') {
    const literal = new RegExp(RE2JS.quote(text), 'giu');
    return (input, _, add) => {
      for (const m of input.matchAll(literal)) add(m.index, m.index + m[0].length);
    };
  }
  let expression: RE2JS;
  try {
    expression = RE2JS.compile(text, RE2JS.CASE_INSENSITIVE);
    if (expression.programSize() > 128 || expression.groupCount() > 16) {
      return 'Use a simpler expression with fewer groups or repetitions.';
    }
  } catch (error) {
    if (error instanceof RE2JSSyntaxException) {
      switch (error.getDescription()) {
        case 'missing closing ]': return 'Missing closing bracket.';
        case 'missing closing )': return 'Missing closing parenthesis.';
        case 'unexpected )': return 'Unexpected closing parenthesis.';
        case 'invalid escape sequence': return 'Invalid escape or unsupported backreference.';
        case 'invalid repeat count': return 'Invalid repetition count.';
      }
    }
    return 'Invalid or unsupported expression.';
  }
  const card = text === examples['Credit card'];
  return (input, _, add) => {
    try {
      if (!expression.test(input)) return;
      const deadline = performance.now() + 32;
      const matcher = expression.matcher(input);
      let from: number | undefined;
      while (matcher.find(from)) {
        const start = matcher.start();
        const end = matcher.end();
        if (performance.now() > deadline) {
          add(0, input.length);
          break;
        }
        if (card) {
          from = start + 1;
          const number = input.slice(start, end);
          const withoutCode = number.replace(/[ -]\d{3}$/, '');
          if (luhn(number)) add(start, end);
          else if (withoutCode.length === 19 && luhn(withoutCode)) add(start, start + withoutCode.length);
        } else if (end > start) add(start, end);
      }
    } catch {
      add(0, input.length);
    }
  };
}

export function problem(rule: Rule): string | undefined {
  const result = prepare(rule);
  return typeof result === 'string' ? result : undefined;
}

export function compile(rules: Rule[]): (text: string) => Span[] {
  const active = rules.flatMap(rule => {
    const find = prepare(rule);
    const replacement = typeof rule?.replacement === 'string' && rule.replacement.trim() ? rule.replacement : cover;
    return typeof find === 'string' ? [] : [{ find, replacement, kind: rule.kind }];
  });
  const names = active.some(r => r.kind === 'name');
  function scan(text: string) {
    const spans: Span[] = [];
    if (!text) return spans;
    const tokens = names ? words(text) : [];
    for (const { find, replacement } of active) {
      find(text, tokens, (start, end) => spans.push({ start, end, replacement }));
    }
    return spans;
  }
  for (const entry of active) {
    if (entry.replacement !== cover && scan(entry.replacement).length) entry.replacement = cover;
  }
  return text => {
    const result: Span[] = [];
    for (const span of scan(text).sort((a, b) => a.start - b.start || b.end - a.end)) {
      const last = result.at(-1);
      if (!last || span.start > last.end || span.start === last.end &&
          (last.replacement !== cover || span.replacement !== cover)) result.push(span);
      else if (span.end > last.end) {
        last.end = span.end;
        if (last.replacement !== span.replacement) last.replacement = cover;
      }
    }
    return result;
  };
}
