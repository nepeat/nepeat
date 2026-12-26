import { describe, expect, it } from 'vitest';
import { advance, createWorld, isCalm, resizeWorld, type Kind, type World } from '../src/splash/motion.js';

const SIZES = [[390, 844], [382, 580], [594, 368], [669, 867], [951, 585], [1440, 900], [3840, 2160]] as const;
const CENTER = { width: 290, height: 150 };

function numbers(seed: number) {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}
const open = (width = 1440, height = 900) => createWorld(width, height, CENTER, numbers(7));
const run = (world: World, seconds: number) => {
  for (let frame = 0; frame < seconds * 60; frame++) advance(world, 1 / 60);
};
const isOnPage = ({ width, height, things }: World) =>
  things.every(({ x, y }) => x > 0 && x < width && y > 0 && y < height);

/** One thing of a kind, just right of the pointer, with nothing else around. */
function pushed(kind: Kind) {
  const world = open();
  const thing = world.things.find((candidate) => candidate.kind === kind)!;
  Object.assign(thing, { x: 400, y: 450, vx: 0, vy: 0, spin: 0, speed: 0, turning: 0, size: 100, radius: 42 });
  world.things = [thing];
  Object.assign(world.field, { x: 340, y: 450, strength: 1 });
  run(world, 0.4);
  return thing;
}

describe.each(SIZES)('on a page of %i x %i', (width, height) => {
  it('shows every kind of thing, and each of the two Emmas once', () => {
    const kinds = open(width, height).things.map(({ kind }) => kind);
    expect(new Set(kinds).size).toBe(10);
    for (const emma of ['emma', 'emmaInBin']) expect(kinds.filter((kind) => kind === emma)).toHaveLength(1);
  });

  it('keeps everything on the page while it drifts', () => {
    const world = open(width, height);
    expect(isOnPage(world)).toBe(true);
    run(world, 60);
    expect(isOnPage(world)).toBe(true);
    expect(isCalm(world)).toBe(true);
  });
});

it('pushes things away from the pointer, lifts them and makes them tumble', () => {
  const thing = pushed('splat');
  expect(thing.x).toBeGreaterThan(440);
  expect(thing.y).toBeLessThan(450);
  expect(thing.lift).toBeGreaterThan(0.2);
  expect(Math.abs(thing.spin)).toBeGreaterThan(0.5);
});

it('moves a cat farther than a box, and a box farther than a house', () => {
  const [cat, box, house] = (['splat', 'box', 'house'] as const).map((kind) => pushed(kind).x);
  expect(cat).toBeGreaterThan(box! + 10);
  expect(box).toBeGreaterThan(house! + 10);
});

it('turns cats upright when they judge somebody', () => {
  const world = createWorld(1440, 900, CENTER, numbers(7), 'judging');
  const cat = world.things.find(({ kind }) => kind === 'splat')!;
  cat.angle = 2.5;
  run(world, 8);
  expect(Math.cos(cat.angle)).toBeGreaterThan(0.95);
});

it('calms down after the pointer has left, with everything back on the page', () => {
  const world = open();
  for (let frame = 0; frame < 600; frame++) {
    Object.assign(world.field, { x: 720 + 600 * Math.cos(frame / 40), y: 450 + 350 * Math.sin(frame / 25), strength: 1 });
    advance(world, 1 / 60);
  }
  expect(isCalm(world)).toBe(false);
  world.field.strength = 0;
  run(world, 12);
  expect(isCalm(world)).toBe(true);
  expect(isOnPage(world)).toBe(true);
  expect(world.things.every(({ vx, vy }) => Math.hypot(vx, vy) < 60)).toBe(true);
});

it('keeps the same things when a phone is folded or turned', () => {
  const world = open(382, 580);
  const before = [...world.things];
  resizeWorld(world, 951, 585, CENTER, numbers(3));
  expect(world.things).toEqual(expect.arrayContaining(before));
  expect(isOnPage(world)).toBe(true);
  resizeWorld(world, 382, 580, CENTER, numbers(3));
  expect(new Set(world.things)).toEqual(new Set(before));
  expect(isOnPage(world)).toBe(true);
});
