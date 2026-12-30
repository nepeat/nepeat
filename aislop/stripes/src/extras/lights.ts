import type { Led } from '../protocol/types.js';
import type { Step } from './beeper.js';

export const LEDS: Led[] = ['green', 'yellow', 'red'];

export const LED_VALUES: Record<Led, { on: number; off: number }> = {
  green: { on: 43, off: 42 },
  yellow: { on: 45, off: 46 },
  red: { on: 47, off: 48 },
};

export const ALL_OFF = LEDS.map(led => LED_VALUES[led].off);

/** Which lights are lit after a value was sent. */
export function lit(before: ReadonlySet<Led>, value: number): ReadonlySet<Led> {
  const after = new Set(before);
  for (const led of LEDS) {
    if (value === LED_VALUES[led].on) after.add(led);
    if (value === LED_VALUES[led].off) after.delete(led);
  }
  return after;
}

export interface Frame {
  leds: Led[];
  ms: number;
}

/** Only what changes is sent. Starts from all lights off, so a show that repeats has to end that way. */
export function lightSteps(frames: Frame[]): Step[] {
  let before: Led[] = [];
  return frames.flatMap(({ leds, ms }, mark): Step[] => {
    const values = [
      ...before.filter(led => !leds.includes(led)).map(led => LED_VALUES[led].off),
      ...leds.filter(led => !before.includes(led)).map(led => LED_VALUES[led].on),
    ];
    before = leds;
    if (!values.length) return [{ ms, mark }];
    return values.map((value, index) => ({ value, ms: index === values.length - 1 ? ms : 0, mark }));
  });
}

const frame = (ms: number, ...leds: Led[]): Frame => ({ leds, ms });
const times = (count: number, frames: Frame[]) => Array.from({ length: count }, () => frames).flat();

export const blink = (led: Led, ms: number) => times(4, [frame(ms, led), frame(ms)]);

export const police = (ms: number) => [
  ...times(3, [frame(ms, 'red'), frame(ms)]),
  ...times(3, [frame(ms, 'green'), frame(ms)]),
];

export const heartbeat = (ms: number) => times(2, [frame(ms, 'red'), frame(ms), frame(ms, 'red'), frame(ms * 4)]);

const MORSE: Record<string, string> = {
  a: '.-', b: '-...', c: '-.-.', d: '-..', e: '.', f: '..-.', g: '--.', h: '....', i: '..', j: '.---', k: '-.-', l: '.-..', m: '--',
  n: '-.', o: '---', p: '.--.', q: '--.-', r: '.-.', s: '...', t: '-', u: '..-', v: '...-', w: '.--', x: '-..-', y: '-.--', z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
};

export const toMorse = (text: string) => text.toLowerCase().split(/\s+/)
  .map(word => [...word].map(char => MORSE[char]).filter(Boolean).join(' '))
  .filter(Boolean).join(' / ');

/** A dot is one unit and a dash three; one unit between them, three between letters, seven between words. */
export function morse(text: string, unit: number, led: Led): Frame[] {
  const frames: Frame[] = [];
  const widen = (units: number) => { frames.at(-1)!.ms = units * unit; };
  for (const sign of toMorse(text)) {
    if (sign === ' ') { if (frames.at(-1)!.ms < 7 * unit) widen(3); } else if (sign === '/') widen(7);
    else frames.push(frame(sign === '.' ? unit : 3 * unit, led), frame(unit));
  }
  if (frames.length) widen(7);
  return frames;
}

/** Green, then yellow faster, then red, one blink or two or four a second. */
export function countdown(seconds: number): Frame[] {
  const part = (second: number): Led => second > seconds * 0.5 ? 'green' : second > seconds * 0.2 ? 'yellow' : 'red';
  const frames = Array.from({ length: seconds }, (_, index) => {
    const led = part(seconds - index);
    const blinks = { green: 1, yellow: 2, red: 4 }[led as 'green' | 'yellow' | 'red'];
    return times(blinks, [frame(500 / blinks, led), frame(500 / blinks)]);
  }).flat();
  return [...frames, frame(1500, 'red', 'yellow', 'green'), frame(200)];
}
