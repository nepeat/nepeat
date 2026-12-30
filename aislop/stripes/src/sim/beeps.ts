export interface Tone {
  hz: number;
  ms: number;
}

const HIGH = 2700;
const LOW = 900;
const SHORT = 80;
const LONG = 240;

const high = (ms = SHORT): Tone => ({ hz: HIGH, ms });
const low = (ms = SHORT): Tone => ({ hz: LOW, ms });
const times = (count: number, tone: Tone) => Array.from({ length: count }, () => tone);
const warble = (ms: number) => [high(ms), low(ms), high(ms), low(ms)];

/** The sounds of attribute 6000, by their number. */
export const SOUNDS: Tone[][] = [
  ...[high(), low(), high(LONG), low(LONG)].flatMap(tone => [1, 2, 3, 4, 5].map(count => times(count, tone))),
  warble(50),
  warble(130),
  [high(), low()],
  [low(), high()],
  [high(), low(), high()],
  [low(), high(), low()],
  [high(LONG), low(), high()],
];

export const DECODE = SOUNDS[0]!;
export const ERROR = SOUNDS[17]!;
export const POWER_UP = [low(), { hz: 1800, ms: SHORT }, high()];
