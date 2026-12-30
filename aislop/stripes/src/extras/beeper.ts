/**
 * Beeper and lights of a scanner: the values of action attribute 6000, and playing them in time.
 * The values are those of "Action Attributes and Values" in Zebra's Scanner SDK guides.
 */
import type { Attribute, Scanner } from '../protocol/types.js';

export const ACTION = 6000;
export const BEEPER_VOLUME = 140;
export const BEEPER_TONE = 145;
export const TONE_OFF = 3;

export interface Beep { high: boolean; long: boolean }

export interface Sound {
  value: number;
  name: string;
  beeps: Beep[];
}

const repeated = (first: number, high: boolean, long: boolean) => [1, 2, 3, 4, 5].map((count): Sound => ({
  value: first + count - 1,
  name: `${count} ${high ? 'high' : 'low'} ${long ? 'long' : 'short'}`,
  beeps: Array<Beep>(count).fill({ high, long }),
}));

const mixed = (value: number, name: string, pitches: string, long = false): Sound =>
  ({ value, name, beeps: [...pitches].map(pitch => ({ high: pitch === 'h', long })) });

export const SOUNDS: Sound[] = [
  ...repeated(0, true, false), ...repeated(5, false, false), ...repeated(10, true, true), ...repeated(15, false, true),
  mixed(20, 'Fast warble', 'hlhlhlhl'), mixed(21, 'Slow warble', 'hlhl', true), mixed(22, 'High low', 'hl'), mixed(23, 'Low high', 'lh'),
  mixed(24, 'High low high', 'hlh'), mixed(25, 'Low high low', 'lhl'), mixed(26, 'High high low low', 'hhll'),
];

/** A guess at how long a sound lasts, so that the next one is not sent into it. */
export function lasts(value: number): number {
  if (value === 20) return 500;
  return SOUNDS[value]?.beeps.reduce((sum, beep) => sum + (beep.long ? 300 : 120), 0) ?? 0;
}

const voices = new WeakMap<Scanner, { last: Promise<unknown>; waiting: number }>();

/** Sends one value after the answer to the one before it. */
export function sound(scanner: Scanner, value: number): Promise<void> {
  const voice = voices.get(scanner) ?? { last: Promise.resolve(), waiting: 0 };
  voices.set(scanner, voice);
  voice.waiting++;
  const sent = voice.last.then(() => scanner.action(ACTION, value)).finally(() => { voice.waiting--; });
  voice.last = sent.catch(() => {});
  return sent;
}

export const backlog = (scanner: Scanner) => voices.get(scanner)?.waiting ?? 0;

export interface Step {
  /** Missing for a rest. */
  value?: number;
  /** From the start of this step to the start of the next. */
  ms: number;
  /** What the page highlights. */
  mark: number;
}

export interface Performance {
  send(value: number): Promise<void>;
  signal: AbortSignal;
  loop?: () => boolean;
  step?: (step: Step) => void;
  /** Smoothed time from sending a value to its answer. */
  roundTrip?: (ms: number) => void;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal.addEventListener('abort', done);
  });
}

/** Sends each step half a round trip early. When answers are late the timeline moves back; it never catches up in a burst. */
export async function perform(steps: Step[], { send, signal, loop, step: show, roundTrip }: Performance): Promise<void> {
  let due = Date.now();
  let trip = 0;
  do {
    for (const step of steps) {
      await pause(due - trip / 2 - Date.now(), signal);
      if (signal.aborted) return;
      show?.(step);
      const sent = Date.now();
      due = Math.max(due, sent + trip / 2) + step.ms;
      if (step.value === undefined) continue;
      await send(step.value);
      const took = Date.now() - sent;
      trip = trip ? 0.7 * trip + 0.3 * took : took;
      roundTrip?.(Math.round(trip));
    }
  } while (steps.length && loop?.() && !signal.aborted);
  await pause(due - Date.now(), signal);
}

let current: AbortController | undefined;
let finished: Promise<void> = Promise.resolve();

export function stop(): void { current?.abort(); }

/** One show at a time: stops the one before and starts when it has cleaned up. */
export function run(job: (signal: AbortSignal) => Promise<void>): Promise<void> {
  stop();
  const control = current = new AbortController();
  const next = finished.then(() => control.signal.aborted ? undefined : job(control.signal));
  finished = next.catch(() => {});
  return next;
}

const loans = new WeakMap<Scanner, Map<number, { before: Promise<Attribute | undefined>; users: number }>>();

/** Changes a setting without storing it. The returned call puts the old value back. */
export async function borrow(scanner: Scanner, id: number, value: number): Promise<() => Promise<void>> {
  const open = loans.get(scanner) ?? new Map<number, { before: Promise<Attribute | undefined>; users: number }>();
  loans.set(scanner, open);
  const loan = open.get(id) ?? { before: scanner.getAttributes([id]).then(found => found.get(id)), users: 0 };
  open.set(id, loan);
  loan.users++;
  const release = async () => {
    if (--loan.users) return;
    open.delete(id);
    const before = await loan.before.catch(() => undefined);
    if (before) await scanner.setAttribute(before, false);
  };
  try {
    const before = await loan.before;
    if (before) await scanner.setAttribute({ ...before, value }, false);
  } catch (error) {
    await release().catch(() => {});
    throw error;
  }
  return release;
}

export interface Tune {
  /** Steps per minute. */
  tempo: number;
  /** Sound values; null is a rest. */
  steps: (number | null)[];
}

export const TEMPO = { min: 60, max: 600 };
export const LONGEST = 64;

export function tuneSteps({ tempo, steps }: Tune): Step[] {
  const beat = 60000 / tempo;
  return steps.map((value, mark) => value === null ? { ms: beat, mark } : { value, ms: Math.max(beat, lasts(value)), mark });
}

/** A tune as part of an address: tempo, a dot, one base 36 digit or "-" per step. */
export const encodeTune = ({ tempo, steps }: Tune) => `${tempo}.${steps.map(value => value === null ? '-' : value.toString(36)).join('')}`;

export function decodeTune(code: string): Tune | undefined {
  const [, tempo, steps] = /^(\d{2,3})\.([0-9a-q-]*)$/.exec(code) ?? [];
  if (tempo === undefined || steps === undefined || steps.length > LONGEST) return undefined;
  return {
    tempo: Math.min(TEMPO.max, Math.max(TEMPO.min, Number(tempo))),
    steps: [...steps].map(digit => digit === '-' ? null : parseInt(digit, 36)),
  };
}

export const TUNES: (Tune & { name: string })[] = [
  ['Doorbell', '150.m--n'],
  ['Sonar', '120.a---0---0-----'],
  ['Gallop', '360.015-015-015-a--'],
  ['Clockwork', '240.05050505016-'],
  ['Level up', '300.n-n-012-o-e'],
  ['Game over', '150.m-m-p--j'],
  ['Telegraph', '240.000-aaa-000----'],
  ['Question', '210.5-5-0-n--p-0-'],
].map(([name, code]) => ({ name: name!, ...decodeTune(code!)! }));

export interface Rule {
  by: 'type' | 'starts' | 'contains';
  /** A code type number or a piece of text. */
  match: string;
  sound: number;
}

export function ruleFor(rules: Rule[], scan: { codeType: number; text: string }): Rule | undefined {
  return rules.find(({ by, match }) => {
    if (by === 'type') return scan.codeType === Number(match);
    return match !== '' && (by === 'starts' ? scan.text.startsWith(match) : scan.text.includes(match));
  });
}
