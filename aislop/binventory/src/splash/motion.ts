import type { Player } from './daydream.js';

export type Kind =
  | 'emma' | 'emmaInBin' | 'loaf' | 'splat' | 'swimmer' | 'donut' | 'peeker' | 'box' | 'tote' | 'house'
  | 'cloud' | 'leaf' | 'chip' | 'mushroom' | 'pizza' | 'ring' | 'lamp' | 'bong';

export interface Thing {
  kind: Kind;
  order: number;
  look: number;
  depth: number;
  size: number;
  radius: number;
  /** Half of its length, for something long. */
  half?: number;
  weight: number;
  phase: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  heading: number;
  speed: number;
  turning: number;
  tumble: number;
  lift: number;
}

export interface Field {
  x: number;
  y: number;
  vx: number;
  vy: number;
  strength: number;
}

/** Judging cats sit up and stare at the visitor. Sleepy ones sleep until something lifts them. */
export type Temper = 'judging' | 'sleepy' | 'sad' | 'mellow' | undefined;

export interface World {
  temper: Temper;
  width: number;
  height: number;
  time: number;
  things: Thing[];
  field: Field;
  center: { width: number; height: number };
  /** Where the title is, by its middle, when things bounce off it. */
  title?: { x: number; y: number; angle: number; width: number; height: number };
  player?: Player;
}

export type Random = () => number;

const ONLY_ONCE: readonly Kind[] = ['emma', 'emmaInBin'];
const REPEATED: readonly Kind[] = [
  'swimmer', 'box', 'tote', 'splat', 'house', 'donut', 'box', 'loaf', 'tote', 'peeker', 'house',
  'swimmer', 'tote', 'splat', 'box', 'donut', 'house', 'loaf', 'tote', 'peeker', 'box',
];
const kindAt = (index: number) => ONLY_ONCE[index] ?? REPEATED[(index - ONLY_ONCE.length) % REPEATED.length]!;
export const WEIGHTS: Record<Kind, number> = {
  emma: 1.1, emmaInBin: 2.1, loaf: 1.15, splat: 0.9, swimmer: 1, donut: 1.25, peeker: 1.9, box: 1.7, tote: 2.8, house: 4.5,
  cloud: 1.15, leaf: 0.6, chip: 0.6, mushroom: 0.8, pizza: 0.7, ring: 0.7, lamp: 1.7, bong: 1.5,
};
const DEPTHS = [0.62, 0.82, 1.06];
const CATS: ReadonlySet<Kind> = new Set(['emma', 'loaf', 'splat', 'swimmer', 'donut']);
const isCat = (kind: Kind) => CATS.has(kind);
/** Cats that turn upright again only when nothing worries them. */
const STEADY: ReadonlySet<Kind> = new Set(['cloud', 'emmaInBin', 'peeker']);

export const between = (random: Random, low: number, high: number) => low + random() * (high - low);
export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const toward = (rate: number, seconds: number) => 1 - Math.exp(-rate * seconds);

export const FRONT = DEPTHS.length - 1;

export const sizeIn = (width: number, height: number) => clamp(Math.sqrt(width * height) / 8, 66, 132);
const countIn = (width: number, height: number) =>
  Math.round(clamp((width * height) / (sizeIn(width, height) ** 2 * 3.6), 12, 40));

/** How far inside the area around the title a point is: 1 in the middle, 0 at its edge and outside. */
function nearCenter({ width, height, center }: World, x: number, y: number): number {
  const across = (x - width / 2) / (center.width / 2 + 24);
  const down = (y - height / 2) / (center.height / 2 + 24);
  return Math.max(0, 1 - Math.hypot(across, down));
}

function place(world: World, thing: Thing, random: Random): void {
  let best = -Infinity;
  for (let attempt = 0; attempt < 40; attempt++) {
    const x = between(random, thing.radius, world.width - thing.radius);
    const y = between(random, thing.radius, world.height - thing.radius);
    const wall = 2 * (Math.min(x, world.width - x, y, world.height - y) - thing.radius) + thing.radius;
    const gaps = world.things.map((other) => {
      const gap = Math.hypot(other.x - x, other.y - y) - other.radius - thing.radius;
      return other.depth === thing.depth ? gap : gap + thing.radius;
    });
    const room = Math.min(wall, ...gaps) - nearCenter(world, x, y) * world.width;
    if (room > best) {
      best = room;
      thing.x = x;
      thing.y = y;
    }
  }
}

function createThing(world: World, index: number, random: Random): Thing {
  const kind = kindAt(index);
  const isInFront = index < ONLY_ONCE.length || (isCat(kind) && random() < 0.6);
  const depth = isInFront ? FRONT : Math.floor(random() * DEPTHS.length);
  const size = sizeIn(world.width, world.height) * DEPTHS[depth]!;
  const direction = random() < 0.5 ? -1 : 1;
  const turning = direction * between(random, 0.06, 0.2);
  return {
    kind,
    order: index,
    look: Math.floor(random() * 12),
    depth,
    size,
    radius: size * 0.42,
    weight: WEIGHTS[kind],
    phase: random() * 20,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    angle: isCat(kind) ? between(random, -0.6, 0.6) : random() * Math.PI * 2,
    spin: turning,
    heading: random() * Math.PI * 2,
    speed: between(random, 9, 18) * DEPTHS[depth]!,
    turning,
    tumble: random() < 0.5 ? -1 : 1,
    lift: 0,
  };
}

export function createWorld(
  width: number,
  height: number,
  center: World['center'],
  random: Random = Math.random,
  temper?: Temper,
): World {
  const world: World = {
    temper,
    width,
    height,
    center,
    time: 0,
    things: [],
    field: { x: 0, y: 0, vx: 0, vy: 0, strength: 0 },
  };
  fill(world, random);
  return world;
}

function fill(world: World, random: Random): void {
  const count = countIn(world.width, world.height);
  const kept = [...world.things].sort((a, b) => a.order - b.order).slice(0, count);
  world.things = kept;
  for (let index = kept.length; index < count; index++) {
    const thing = createThing(world, index, random);
    place(world, thing, random);
    kept.push(thing);
  }
  kept.sort((a, b) => a.depth - b.depth);
}

export function resizeWorld(world: World, width: number, height: number, center: World['center'], random: Random = Math.random) {
  const size = sizeIn(width, height);
  for (const thing of world.things) {
    thing.x *= width / world.width;
    thing.y *= height / world.height;
    thing.size = size * DEPTHS[thing.depth]!;
    thing.radius = thing.size * 0.42;
  }
  Object.assign(world, { width, height, center });
  fill(world, random);
}

export const isCalm = ({ field, things }: World) => field.strength < 0.01 && things.every(({ lift }) => lift < 0.04);

/** How far a thing has to go until all of it is on the page again. */
export const wayBack = (position: number, limit: number, radius: number) =>
  position < radius ? radius - position : Math.min(0, limit - radius - position);

/** How strongly the pointer pushes at a distance: fully at 0, not at all from `reach` on. */
export function pullAt({ strength }: Field, distance: number, reach: number): number {
  const near = clamp(1 - distance / reach, 0, 1);
  return strength * near * near * (3 - 2 * near);
}

export function moveOne(world: World, thing: Thing, seconds: number): void {
  const { field, time } = world;
  const agility = 1 / thing.weight;
  const reach = clamp(Math.min(world.width, world.height) * 0.28, 105, 220) + thing.radius * 0.6;
  const { half = 0 } = thing;
  const [cos, sin] = [Math.cos(thing.angle), Math.sin(thing.angle)];
  const along = clamp((field.x - thing.x) * cos + (field.y - thing.y) * sin, -half, half);
  const dx = thing.x + along * cos - field.x;
  const dy = thing.y + along * sin - field.y;
  const distance = Math.max(1, Math.hypot(dx, dy));
  const pull = pullAt(field, distance, reach);

  thing.lift += (pull - thing.lift) * toward(pull > thing.lift ? 11 * Math.sqrt(agility) : 0.6, seconds);

  thing.vx += (dx / distance) * pull * 2300 * agility * seconds;
  thing.vy += (dy / distance) * pull * 2300 * agility * seconds;
  thing.vy -= pull * 1000 * Math.sqrt(agility) * seconds;
  thing.vx += (field.vx - thing.vx) * pull * 1.6 * agility * seconds;
  thing.vy += (field.vy - thing.vy) * pull * 1.6 * agility * seconds;
  thing.spin += thing.tumble * pull * 26 * agility * seconds;

  if (isCat(thing.kind) || (world.temper === 'mellow' && STEADY.has(thing.kind))) {
    const righting = (world.temper === 'judging' ? 1 : clamp(thing.lift * 2.2, 0, 1)) * (1 - pull);
    thing.spin -= (Math.sin(thing.angle) * 11 + thing.spin * 2.4) * righting * seconds;
  }

  const inside = world.temper === 'mellow' ? 0 : nearCenter(world, thing.x, thing.y);
  if (inside > 0) {
    const across = thing.x - world.width / 2;
    const down = (thing.y - world.height / 2) * 1.5;
    const length = Math.max(1, Math.hypot(across, down));
    thing.vx += (across / length) * inside * 90 * seconds;
    thing.vy += (down / length) * inside * 90 * seconds;
  }

  const heading = thing.heading + Math.sin(time * 0.09 + thing.phase) * 0.9;
  const bob = Math.sin(time * 0.9 + thing.phase) * 5;
  const settling = toward(0.45 + (1 - thing.lift) * 0.75 + pull * 2, seconds);
  thing.vx += (Math.cos(heading) * thing.speed - thing.vx) * settling;
  thing.vy += (Math.sin(heading) * thing.speed + bob - thing.vy) * settling;
  thing.spin += (thing.turning - thing.spin) * toward(0.5, seconds);

  const back = {
    x: wayBack(thing.x, world.width, thing.radius),
    y: wayBack(thing.y, world.height, thing.radius),
  };
  if (back.x * Math.cos(thing.heading) < 0) thing.heading = Math.PI - thing.heading;
  if (back.y * Math.sin(thing.heading) < 0) thing.heading = -thing.heading;
  thing.vx += back.x * 1.6 * seconds;
  thing.vy += back.y * 1.6 * seconds;

  thing.x += thing.vx * seconds;
  thing.y += thing.vy * seconds;
  thing.angle += thing.spin * seconds;
}

function spread(a: Thing, b: Thing, wanted: number, seconds: number): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.max(1, Math.hypot(dx, dy));
  if (distance >= wanted) return;
  const push = ((1 - distance / wanted) * 46 * seconds) / distance;
  a.vx -= dx * push;
  a.vy -= dy * push;
  b.vx += dx * push;
  b.vy += dy * push;
}

function bump(a: Thing, b: Thing, seconds: number): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.max(1, Math.hypot(dx, dy));
  const overlap = a.radius + b.radius - distance;
  if (overlap <= 0) return;
  const nx = dx / distance;
  const ny = dy / distance;
  const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  const shared = 1 / (1 / a.weight + 1 / b.weight);
  const impulse = (Math.max(0, closing) * 1.55 + overlap * 5 * seconds) * shared;
  const startle = clamp((closing - 40) / 260, 0, 0.6);
  const twist = (Math.max(0, closing) * shared * 0.006 * ((a.x * 7 + b.y * 3) % 2 > 1 ? 1 : -1));
  for (const [thing, side] of [[a, -1], [b, 1]] as const) {
    thing.vx += (side * nx * impulse) / thing.weight;
    thing.vy += (side * ny * impulse) / thing.weight;
    thing.spin += (side * twist) / thing.weight;
    thing.lift = Math.max(thing.lift, startle);
  }
}

const LONGEST_STEP = 1 / 55;

export function advance(world: World, seconds: number): void {
  const steps = Math.ceil(seconds / LONGEST_STEP);
  const wanted = 1.35 * Math.sqrt((world.width * world.height) / world.things.length);
  for (let step = 0; step < steps; step++) {
    const part = seconds / steps;
    world.time += part;
    for (const thing of world.things) moveOne(world, thing, part);
    world.things.forEach((thing, index) => {
      for (let other = index + 1; other < world.things.length; other++) {
        const second = world.things[other]!;
        spread(thing, second, wanted, part);
        if (second.depth === thing.depth) bump(thing, second, part);
      }
    });
  }
}
