import { describe, expect, it } from 'vitest';
import { advanceDaydream, resizeDaydream } from '../src/splash/daydream.js';
import { createWorld, type Thing, type World } from '../src/splash/motion.js';

const SIZES = [[382, 580], [594, 368], [669, 867], [951, 585], [1440, 900]] as const;

function numbers(seed: number) {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}
const titleOf = (width: number) => ({ x: width / 2, y: -400, angle: 0, width: 170, height: 1000 });
function open(width: number, height: number, isHeld = false) {
  const random = numbers(29);
  const world = createWorld(width, height, { width: 170, height: 50 }, random, 'mellow');
  resizeDaydream(world, width, height, titleOf(width), random);
  world.player!.isHeld = isHeld;
  return world;
}
const run = (world: World, seconds: number, before: (time: number) => void = () => undefined) => {
  for (let frame = 0; frame < seconds * 60; frame++) {
    before(frame / 60);
    advanceDaydream(world, 1 / 60);
  }
};
/** Moves the pointer all over the page. */
const stir = ({ field, width, height }: World) => (time: number) => {
  Object.assign(field, { x: width * (0.5 + 0.45 * Math.sin(time * 1.1)), y: height * (0.5 + 0.45 * Math.cos(time * 1.7)), strength: 1 });
};

/** The middle and both ends of a thing. */
const pointsOf = ({ x, y, angle, half = 0 }: Thing) =>
  [-half, 0, half].map((along) => ({ x: x + Math.cos(angle) * along, y: y + Math.sin(angle) * along }));
function hidden({ things, player }: World) {
  const { x, y, angle, width, height } = player!;
  return things.filter((thing) => pointsOf(thing).some((point) => {
    const [dx, dy] = [point.x - x, point.y - y];
    const across = Math.abs(dx * Math.cos(angle) + dy * Math.sin(angle));
    const down = Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle));
    return across < width / 2 + thing.radius * 0.8 && down < height / 2 + thing.radius * 0.8
      && Math.hypot(Math.max(0, across - width / 2), Math.max(0, down - height / 2)) < thing.radius * 0.8;
  })).map(({ kind }) => kind);
}
const gone = ({ things, width, height }: World) =>
  things.filter((thing) => pointsOf(thing).some(({ x, y }) =>
    Math.min(x, width - x, y, height - y) < thing.radius * 0.8)).map(({ kind }) => kind);
const isPlayerOnPage = ({ player, width, height }: World) => {
  const { x, y, angle, width: across, height: down } = player!;
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const [halfWidth, halfHeight] = [(across * cos + down * sin) / 2, (across * sin + down * cos) / 2];
  return x >= halfWidth - 1 && x <= width - halfWidth + 1 && y >= halfHeight + 100 - 1 && y <= height - halfHeight + 1;
};

describe.each(SIZES)('on a page of %i x %i', (width, height) => {
  it('starts with everything beside the player and on the page', () => {
    const world = open(width, height, true);
    expect(world.things.length).toBeGreaterThan(10);
    expect([hidden(world), gone(world), isPlayerOnPage(world)]).toEqual([[], [], true]);
  });

  it('stays that way while it drifts', () => {
    const world = open(width, height);
    const { x, y } = world.player!;
    run(world, 20);
    expect(Math.hypot(world.player!.x - x, world.player!.y - y)).toBeGreaterThan(5);
    expect([hidden(world), gone(world), isPlayerOnPage(world)]).toEqual([[], [], true]);
  });

  it('comes back to it after the pointer has thrown everything around', () => {
    const world = open(width, height);
    run(world, 40, stir(world));
    expect(isPlayerOnPage(world)).toBe(true);
    world.field.strength = 0;
    run(world, 6);
    expect([hidden(world), gone(world), isPlayerOnPage(world)]).toEqual([[], [], true]);
  });
});

it('leaves the player where it is while it is held, whatever hits it', () => {
  const world = open(951, 585, true);
  const { x, y } = world.player!;
  run(world, 10, stir(world));
  expect(world.player).toMatchObject({ x, y });
});

it('pushes the player away from the pointer, more slowly than a cat', () => {
  const world = open(1440, 900);
  const player = world.player!;
  const cat = world.things.find(({ kind }) => kind === 'splat')!;
  world.things = [cat];
  Object.assign(player, { x: 700, y: 500, vx: 0, vy: 0, angle: 0 });
  Object.assign(cat, { x: 200, y: 500, vx: 0, vy: 0 });
  const pushed = (thing: { x: number; vx: number }, x: number) => {
    const before = thing.x;
    run(world, 0.5, () => Object.assign(world.field, { x, y: 500, strength: 1 }));
    world.field.strength = 0;
    return thing.x - before;
  };
  const cats = pushed(cat, 150);
  const players = pushed(player, 700 - player.width / 2 - 20);
  expect(players).toBeGreaterThan(5);
  expect(cats).toBeGreaterThan(players * 3);
});

it('fits a page that is folded or turned', () => {
  const world = open(382, 580);
  for (const [width, height] of [[951, 585], [669, 867], [382, 580]] as const) {
    resizeDaydream(world, width, height, titleOf(width), numbers(3));
    run(world, 3);
    expect([hidden(world), gone(world), isPlayerOnPage(world)]).toEqual([[], [], true]);
  }
});
