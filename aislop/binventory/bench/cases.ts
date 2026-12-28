import type { Picture } from '../src/client/scanning/types.js';
import { ID_CHARACTERS } from '../src/shared/codes.js';
import {
  CLEAR,
  FOCAL_LENGTH,
  random,
  render,
  type Conditions,
  type Label,
  type LabelFormat,
  type Placed,
  type Pose,
} from './scene.js';

/** The camera picture of a phone held upright, and the part of it that the app shows. */
export const PICTURE = { width: 1080, height: 1920 };
export const VISIBLE = { width: 1080, height: 810 };

export const FORMATS: readonly BenchFormat[] = ['QRCode', 'DataMatrix', 'Aztec', 'Code128', 'Code39', 'UPCA', 'EAN13'];

const MODULE_SIZE: Record<BenchFormat, number> = {
  QRCode: 5,
  DataMatrix: 5,
  Aztec: 5,
  Code128: 3,
  Code39: 3,
  UPCA: 3,
  EAN13: 3,
};

type BenchFormat = Exclude<LabelFormat, 'UPCE' | 'EAN8'>;

export interface Case {
  group: string;
  name: string;
  format: BenchFormat | 'none';
  seed: number;
  placed: Placed[];
  conditions: Conditions;
  /** The code the person is pointing at, or null when there is nothing to read. */
  expected: string | null;
}

const digits = (count: number, next: () => number) =>
  Array.from({ length: count }, () => Math.floor(next() * 10)).join('');

function withCheckDigit(body: string): string {
  const sum = [...body].reverse().reduce((total, digit, at) => total + Number(digit) * (at % 2 === 0 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

export function labelOf(format: BenchFormat, next: () => number): Label {
  const text = {
    QRCode: () => `https://bins.example.com/BIN-${digits(3, next)}`,
    DataMatrix: () => `1P0${digits(5, next)}SCN${digits(8, next)}`,
    Aztec: () => `BIN-${digits(6, next)}`,
    Code128: () => `ASSET-${digits(5, next)}`,
    Code39: () => `AT${digits(5, next)}`,
    UPCA: () => withCheckDigit(`0${digits(10, next)}`),
    EAN13: () => withCheckDigit(`40${digits(10, next)}`),
  }[format]();
  return { text, format };
}

interface Setting {
  group: string;
  name: string;
  pose?: Partial<Pose>;
  scale?: number;
  conditions?: Partial<Conditions>;
}

const range = (values: readonly number[], make: (value: number) => Setting) => values.map(make);

const SETTINGS: Setting[] = [
  { group: 'front', name: 'facing' },
  ...range([15, 30, 45, 60], (tilt) => ({
    group: 'tilt',
    name: `tilt ${tilt} sideways`,
    pose: { tilt, tiltAxis: 90 },
  })),
  ...range([15, 30, 45, 60], (tilt) => ({ group: 'tilt', name: `tilt ${tilt} back`, pose: { tilt, tiltAxis: 0 } })),
  ...range([15, 30, 45, 60, 75, 90, 135, 180], (rotation) => ({
    group: 'rotation',
    name: `rotated ${rotation}`,
    pose: { rotation },
  })),
  ...range([30, 45], (angle) => ({
    group: 'both',
    name: `rotated ${angle}, tilt ${angle}`,
    pose: { rotation: angle, tilt: angle, tiltAxis: 45 },
  })),
  ...range([1.5, 2.5, 3.5], (blur) => ({ group: 'blur', name: `blur ${blur} px`, conditions: { blur } })),
  ...range([5, 9], (motion) => ({ group: 'blur', name: `moving ${motion} px`, conditions: { motion } })),
  { group: 'low light', name: 'dim', conditions: { white: 70, black: 18, noise: 6, blur: 0.9 } },
  { group: 'low light', name: 'dark', conditions: { white: 42, black: 14, noise: 7, blur: 1.1 } },
  ...range([0.7, 0.5, 0.4], (scale) => ({ group: 'small', name: `${scale} of normal size`, scale })),
];

const jitter = (next: () => number, by: number) => (next() * 2 - 1) * by;

function poseOf(format: BenchFormat, next: () => number, { pose, scale = 1 }: Pick<Setting, 'pose' | 'scale'>): Pose {
  return {
    x: jitter(next, 60),
    y: jitter(next, 60),
    tilt: 0,
    tiltAxis: 0,
    ...pose,
    rotation: (pose?.rotation ?? 0) + jitter(next, 4),
    pixelsPerModule: MODULE_SIZE[format] * scale * (1 + jitter(next, 0.08)),
  };
}

const NEIGHBOURS = [
  [-330, -270],
  [330, -270],
  [-330, 270],
  [330, 270],
] as const;

function severalCodes(seed: number, format: BenchFormat, rotation: number): Case {
  const next = random(seed);
  const label = labelOf(format, next);
  const others = NEIGHBOURS.map(([x, y], at): Placed => {
    const kind = FORMATS[(FORMATS.indexOf(format) + at + 1) % FORMATS.length]!;
    const pose = poseOf(kind, next, { scale: 0.75 });
    return { label: labelOf(kind, next), pose: { ...pose, x: x + jitter(next, 25), y: y + jitter(next, 20) } };
  });
  const middle = poseOf(format, next, { scale: 0.75, pose: { rotation } });
  return {
    group: 'several',
    name: rotation ? `five codes, middle one rotated ${rotation}` : 'five codes',
    format,
    seed,
    placed: [...others, { label, pose: { ...middle, x: middle.x / 2, y: middle.y / 2 } }],
    conditions: CLEAR,
    expected: label.text,
  };
}

/** Three linear codes one above the other, as on the label of a server or a drive. */
function stackedCodes(seed: number): Case {
  const next = random(seed);
  const pose = poseOf('Code128', next, { scale: 0.7 });
  const labels = [0, 1, 2].map(() => labelOf('Code128', next));
  return {
    group: 'several',
    name: 'three stacked codes',
    format: 'Code128',
    seed,
    placed: labels.map((label, at) => ({ label, pose: { ...pose, x: 0, y: (at - 1) * 125, rotation: 0 } })),
    conditions: CLEAR,
    expected: labels[1]!.text,
  };
}

export function poleCases(repeat: number): Case[] {
  const cases: Case[] = [];
  function add(name: string, tilt: number, turn = 0, rotation = -90, distance = 150, diameter = 25, conditions = CLEAR, bars = false) {
    const seed = 900_000 + repeat * 100 + cases.length;
    const next = random(seed);
    const code = 'LOC-Q6' + Array.from({ length: 4 }, () => ID_CHARACTERS[Math.floor(next() * ID_CHARACTERS.length)]).join('').toUpperCase();
    const format = bars ? 'Code128' : 'QRCode';
    const text = bars ? code : `HTTPS://GEAR.EXAMPLE.ORG/${code}`;
    const pose = poseOf(format, next, { pose: { rotation, tilt, tiltAxis: 90 } });
    pose.pixelsPerModule = (FOCAL_LENGTH * 0.5) / distance;
    cases.push({
      group: bars ? 'pole bars' : 'pole QR', name: `pole ${name}`, format, seed, conditions, expected: text,
      placed: [{ label: { format, text }, pose, cylinder: { diameterMm: diameter, turn } }],
    });
  }
  for (const tilt of [0, 10, 20, 30, 40, -10, -20, -30, -40]) add(`elevation ${tilt}°`, tilt);
  for (const turn of [10, -10, 20, -20, 30, 45, 60]) add(`around ${turn}°`, 20, turn);
  for (const rotation of [0, 35, 90, 135]) {
    for (const tilt of [-25, 25]) add(`axis ${rotation}°, elevation ${tilt}°`, tilt, 0, rotation);
  }
  for (const distance of [100, 200, 250, 300]) add(`at ${distance} mm`, -20, 0, -90, distance);
  for (const diameter of [32, 40]) add(`${diameter} mm across`, 25, 0, -90, 150, diameter);
  add('blur', 20, 0, -90, 150, 25, { ...CLEAR, blur: 1.5 });
  add('dim', -20, 0, -90, 150, 25, { ...CLEAR, white: 70, black: 18, noise: 6, blur: 0.9 });
  for (const tilt of [0, 20, -20]) add(`bars ${tilt}°`, tilt, 0, -90, 180, 25, CLEAR, true);
  return cases;
}

/** Pictures are numbered from `first`, so a new number gives pictures that were not used for tuning. */
export function buildCases(repeats: number, first = 0): Case[] {
  const cases: Case[] = [];
  for (let repeat = first; repeat < first + repeats; repeat++) {
    for (const [column, format] of FORMATS.entries()) {
      for (const [row, setting] of SETTINGS.entries()) {
        const seed = 1_000_000 + repeat * 1000 + column * 100 + row;
        const next = random(seed);
        const label = labelOf(format, next);
        cases.push({
          group: setting.group,
          name: setting.name,
          format,
          seed,
          placed: [{ label, pose: poseOf(format, next, setting) }],
          conditions: { ...CLEAR, ...setting.conditions },
          expected: label.text,
        });
      }
      cases.push(severalCodes(500_000 + repeat * 100 + column, format, 0));
      cases.push(severalCodes(600_000 + repeat * 100 + column, format, 40));
    }
    cases.push(stackedCodes(800_000 + repeat));
    cases.push(...poleCases(repeat));
    for (let empty = 0; empty < 6; empty++) {
      const seed = 700_000 + repeat * 100 + empty;
      cases.push({
        group: 'nothing',
        name: 'no code',
        format: 'none',
        seed,
        placed: [],
        conditions: CLEAR,
        expected: null,
      });
    }
  }
  return cases;
}

export const pictureOf = ({ seed, placed, conditions }: Case) => render({ ...PICTURE, seed, placed, conditions });

export function visiblePart({ data, width, height }: Picture): Picture {
  const top = (height - VISIBLE.height) / 2;
  const from = top * width * 4;
  return { ...VISIBLE, data: data.slice(from, from + VISIBLE.height * width * 4) };
}
