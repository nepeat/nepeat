import type { Picture } from '../src/client/scanning/types.js';
import { FORMATS, type Case } from './cases.js';
import type { Decoder } from './decoders.js';

interface Score {
  read: number;
  pictures: number;
}

export interface Result {
  name: string;
  scores: Map<string, Score>;
  misreads: string[];
  times: number[];
  emptyTimes: number[];
  poleTimes: number[];
  ordinaryTimes: number[];
}

/** Product numbers count as the same with or without their leading zero. */
const plain = (code: string) => code.replace(/^0(?=\d{12}$)/, '');

export function createScorer(decoders: Decoder[]) {
  const results = decoders.map(({ name }): Result => ({
    name,
    scores: new Map(),
    misreads: [],
    times: [],
    emptyTimes: [],
    poleTimes: [],
    ordinaryTimes: [],
  }));
  const add = async (test: Case, picture: Picture) => {
    const known = test.placed.map(({ label }) => label.text);
    for (const [at, decoder] of decoders.entries()) {
      const result = results[at]!;
      const input = decoder.prepare(picture);
      const startedAt = performance.now();
      const codes = (await decoder.read(input)).map(plain);
      const time = performance.now() - startedAt;
      result.times.push(time);
      if (test.expected === null) result.emptyTimes.push(time);
      if (test.group === 'pole QR') result.poleTimes.push(time);
      if (!test.placed.some(({ cylinder }) => cylinder)) result.ordinaryTimes.push(time);
      for (const code of codes)
        if (!known.includes(code)) result.misreads.push(`${test.name}, ${test.format}: ${code}`);
      if (test.expected === null) continue;
      for (const key of ['all', test.name, test.format, test.group.startsWith('pole ') ? test.group : 'ordinary']) {
        const score = result.scores.get(key) ?? { read: 0, pictures: 0 };
        score.pictures++;
        if (codes.includes(test.expected)) score.read++;
        result.scores.set(key, score);
      }
    }
  };
  return { results, add };
}

const at = (values: number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * share)] ?? 0;
const milliseconds = (value: number) => `${value.toFixed(1)} ms`;

export function describeResults(results: Result[], cases: Case[]): string {
  const conditions = [...new Set(cases.filter(({ expected }) => expected !== null).map(({ name }) => name))];
  const share = (key: string) => (result: Result) => {
    const score = result.scores.get(key);
    return score ? `${score.read}/${score.pictures} (${Math.round((100 * score.read) / score.pictures)}%)` : '-';
  };
  const rows: [string, (result: Result) => string][] = [
    ['**All pictures**', share('all')],
    ['Wrong codes', ({ misreads }) => String(misreads.length)],
    ['Median time', ({ times }) => milliseconds(at(times, 0.5))],
    ['95% are faster than', ({ times }) => milliseconds(at(times, 0.95))],
    ['Median with no code in view', ({ emptyTimes }) => milliseconds(at(emptyTimes, 0.5))],
    ['Non-cylinder', share('ordinary')],
    ['Non-cylinder median', ({ ordinaryTimes }) => milliseconds(at(ordinaryTimes, 0.5))],
    ['Non-cylinder 95th percentile', ({ ordinaryTimes }) => milliseconds(at(ordinaryTimes, 0.95))],
    ['Pole QR', share('pole QR')],
    ['Pole QR median', ({ poleTimes }) => milliseconds(at(poleTimes, 0.5))],
    ['Pole QR 95th percentile', ({ poleTimes }) => milliseconds(at(poleTimes, 0.95))],
    ['Pole Code 128', share('pole bars')],
    ...FORMATS.map((format): [string, (result: Result) => string] => [format, share(format)]),
    ...conditions.map((name): [string, (result: Result) => string] => [name, share(name)]),
  ];
  return [
    ['', ...results.map(({ name }) => name)],
    ['---', ...results.map(() => '---:')],
    ...rows.map(([name, value]) => [name, ...results.map(value)]),
  ]
    .map((cells) => `| ${cells.join(' | ')} |`)
    .join('\n');
}
