import { between, clamp, FRONT, moveOne, pullAt, sizeIn, toward, wayBack, WEIGHTS, type Kind, type Random, type Thing, type World } from './motion.js';

/** The video, floating like everything else but far heavier. It lies on top of the canvas, so nothing may be behind it. */
export interface Player {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  heading: number;
  width: number;
  height: number;
  /** Still, and too heavy to push, while somebody has to hit something on it. */
  isHeld: boolean;
}

interface Sort {
  kind: Kind;
  look: number;
  /** In sizes of a cat on this page. */
  size: number;
}
/** What floats, the most important first. A small page shows only the first ones. */
const SORTS: readonly Sort[] = [
  { kind: 'emmaInBin', look: 0, size: 1.45 },
  { kind: 'swimmer', look: 0, size: 0.8 },
  { kind: 'splat', look: 1, size: 1 },
  { kind: 'lamp', look: 0, size: 0.85 },
  { kind: 'cloud', look: 2, size: 0.95 },
  { kind: 'leaf', look: 0, size: 0.8 },
  { kind: 'peeker', look: 3, size: 0.95 },
  { kind: 'mushroom', look: 0, size: 0.75 },
  { kind: 'chip', look: 0, size: 0.55 },
  { kind: 'emma', look: 0, size: 0.9 },
  { kind: 'bong', look: 0, size: 0.8 },
  { kind: 'pizza', look: 0, size: 0.7 },
  { kind: 'ring', look: 0, size: 0.6 },
  { kind: 'leaf', look: 0, size: 0.6 },
  { kind: 'splat', look: 0, size: 0.9 },
  { kind: 'chip', look: 0, size: 0.5 },
  { kind: 'cloud', look: 3, size: 0.85 },
  { kind: 'pizza', look: 0, size: 0.6 },
  { kind: 'leaf', look: 0, size: 0.75 },
  { kind: 'peeker', look: 1, size: 0.85 },
  { kind: 'ring', look: 0, size: 0.5 },
  { kind: 'mushroom', look: 0, size: 0.6 },
];

/** How far a drawing reaches from its middle, as a part of its size. The long cat is as wide as this and much longer. */
const REACH: Partial<Record<Kind, number>> = {
  emmaInBin: 0.56, swimmer: 0.32, splat: 0.54, cloud: 0.58, peeker: 0.54, emma: 0.62, lamp: 0.36, mushroom: 0.36, chip: 0.28,
  bong: 0.38, pizza: 0.34, ring: 0.3, leaf: 0.42,
};
const LONG_HALF = 1.18;

/** YouTube allows no player that is less high or wide than this. */
const SMALLEST_PLAYER = 200;
const PLAYER_WEIGHT = 9;
const GAP = 8;

const countIn = ({ width, height }: World) => Math.round(clamp((width * height) / (sizeIn(width, height) ** 2 * 3.7), 11, SORTS.length));

function sizePlayer({ width, height }: World) {
  const down = Math.max(SMALLEST_PLAYER, Math.sqrt((width * height * 0.065 * 9) / 16));
  return { width: Math.round(Math.max(SMALLEST_PLAYER, Math.min((down * 16) / 9, width * 0.62))), height: Math.round(down) };
}

function setSize(world: World, thing: Thing): void {
  thing.size = sizeIn(world.width, world.height) * 1.06 * SORTS[thing.order]!.size;
  thing.radius = thing.size * REACH[thing.kind]!;
  if (thing.kind === 'swimmer') thing.half = thing.size * LONG_HALF;
}

function createFloating(world: World, order: number, random: Random): Thing {
  const { kind, look } = SORTS[order]!;
  const turning = (random() < 0.5 ? -1 : 1) * between(random, 0.05, 0.14);
  const thing: Thing = {
    kind, order, look, depth: FRONT, size: 0, radius: 0, weight: WEIGHTS[kind], phase: random() * 20,
    x: 0, y: 0, vx: 0, vy: 0, angle: between(random, -0.35, 0.35), spin: turning, heading: random() * Math.PI * 2,
    speed: between(random, 8, 15), turning, tumble: random() < 0.5 ? -1 : 1, lift: 0,
  };
  setSize(world, thing);
  return thing;
}

interface Circle {
  x: number;
  y: number;
  radius: number;
}
/**
 * The circles that a thing is made of when it touches something. Each is worked out when it is asked for, because the
 * one before it may just have moved the thing.
 */
function* circlesOf(thing: Thing): Generator<Circle> {
  const { half = 0 } = thing;
  const steps = Math.ceil(half / thing.radius);
  for (let index = -steps; index <= steps; index++) {
    const along = steps && (half * index) / steps;
    yield {
      x: thing.x + Math.cos(thing.angle) * along,
      y: thing.y + Math.sin(thing.angle) * along,
      radius: thing.radius * (1 + thing.lift * 0.16),
    };
  }
}

type Box = Pick<Player, 'x' | 'y' | 'angle' | 'width' | 'height'>;

/** How deep a circle is in a box, and the way out. Below zero, it is that far away from it. */
function depthIn(box: Box, circle: Circle): { depth: number; nx: number; ny: number } {
  const [cos, sin] = [Math.cos(box.angle), Math.sin(box.angle)];
  const [dx, dy] = [circle.x - box.x, circle.y - box.y];
  const [across, down] = [dx * cos + dy * sin, dy * cos - dx * sin];
  const [halfWidth, halfHeight] = [box.width / 2, box.height / 2];
  const outX = across - clamp(across, -halfWidth, halfWidth);
  const outY = down - clamp(down, -halfHeight, halfHeight);
  const distance = Math.hypot(outX, outY);
  const turned = (x: number, y: number, depth: number) => ({ depth, nx: x * cos - y * sin, ny: x * sin + y * cos });
  if (distance > 0) return turned(outX / distance, outY / distance, circle.radius + GAP - distance);
  const [toSide, toEnd] = [halfWidth - Math.abs(across), halfHeight - Math.abs(down)];
  return toSide < toEnd
    ? turned(Math.sign(across) || 1, 0, circle.radius + GAP + toSide)
    : turned(0, Math.sign(down) || 1, circle.radius + GAP + toEnd);
}

/** Moves a thing that touched something. Off its middle, it turns as well. */
function shove(thing: Thing, at: Circle, dx: number, dy: number, bounce: number): void {
  const length = Math.hypot(dx, dy);
  if (!length) return;
  const [nx, ny] = [dx / length, dy / length];
  thing.x += dx;
  thing.y += dy;
  const speed = thing.vx * nx + thing.vy * ny;
  if (speed < 0) {
    thing.vx -= nx * speed * bounce;
    thing.vy -= ny * speed * bounce;
    thing.spin += thing.tumble * Math.min(1.5, -speed * 0.006);
    if (thing.vx * Math.cos(thing.heading) + thing.vy * Math.sin(thing.heading) < 0) thing.heading = Math.atan2(thing.vy, thing.vx);
  }
  const turn = (at.x - thing.x) * dy - (at.y - thing.y) * dx;
  if (thing.half) thing.angle += turn / (thing.half ** 2 * 1.5);
}

function boundsOf({ width, height, title }: World, player: Player) {
  const [cos, sin] = [Math.abs(Math.cos(player.angle)), Math.abs(Math.sin(player.angle))];
  const across = (player.width * cos + player.height * sin) / 2;
  const down = (player.width * sin + player.height * cos) / 2;
  const top = title ? title.y + title.height / 2 + GAP : 0;
  return { left: Math.min(width / 2, across), right: Math.max(width / 2, width - across), top: top + down, bottom: height - down - 1 };
}

function keepPlayerIn(world: World, player: Player): void {
  const { left, right, top, bottom } = boundsOf(world, player);
  const [x, y] = [clamp(player.x, left, right), clamp(player.y, top, Math.max(top, bottom))];
  if (x !== player.x) {
    if ((x - player.x) * player.vx < 0) player.vx *= -0.5;
    if ((x - player.x) * Math.cos(player.heading) < 0) player.heading = Math.PI - player.heading;
  }
  if (y !== player.y) {
    if ((y - player.y) * player.vy < 0) player.vy *= -0.5;
    if ((y - player.y) * Math.sin(player.heading) < 0) player.heading = -player.heading;
  }
  Object.assign(player, { x, y });
}

function movePlayer(world: World, player: Player, seconds: number): void {
  const { field, time } = world;
  const room = Math.max(0, (world.width - player.width) / 2 - 2) / (player.height / 2);
  const most = Math.min(0.075, room * 0.9);
  if (player.isHeld) {
    const stop = Math.exp(-5 * seconds);
    player.vx *= stop;
    player.vy *= stop;
    player.spin *= stop;
  } else {
    const { depth, nx, ny } = depthIn(player, { x: field.x, y: field.y, radius: 0 });
    const pull = pullAt(field, Math.max(0, GAP - depth), 150);
    player.vx -= nx * pull * 230 * seconds;
    player.vy -= ny * pull * 230 * seconds;
    const turn = (field.x - player.x) * -ny - (field.y - player.y) * -nx;
    player.spin += ((turn / player.width) * pull * 1.6 - player.angle * 1.1 + most * 0.5 * Math.sin(time * 0.9)) * seconds;
    const heading = player.heading + Math.sin(time * 0.13) * 0.8;
    const settling = toward(0.5, seconds);
    player.vx += (Math.cos(heading) * 13 - player.vx) * settling;
    player.vy += (Math.sin(heading) * 13 - player.vy) * settling;
    player.spin *= Math.exp(-0.7 * seconds);
  }
  player.x += player.vx * seconds;
  player.y += player.vy * seconds;
  player.angle = clamp(player.angle + player.spin * seconds, -most, most);
  if (player.isHeld) player.angle *= Math.exp(-3 * seconds);
  keepPlayerIn(world, player);
}

function meet(a: Thing, b: Thing): void {
  for (const first of circlesOf(a)) for (const second of circlesOf(b)) {
    const [dx, dy] = [second.x - first.x, second.y - first.y];
    const distance = Math.max(0.01, Math.hypot(dx, dy));
    const overlap = first.radius + second.radius - distance;
    if (overlap <= 0) continue;
    const part = (overlap * 0.25) / (distance * (a.weight + b.weight));
    shove(a, first, -dx * part * b.weight, -dy * part * b.weight, 1.4);
    shove(b, second, dx * part * a.weight, dy * part * a.weight, 1.4);
  }
}

/** Pushes everything apart, away from the title and the player, and back onto the page. */
function sortOut(world: World): void {
  const { things, player, title } = world;
  const bringBack = (thing: Thing) => {
    for (const circle of circlesOf(thing)) {
      const back = { x: wayBack(circle.x, world.width, circle.radius), y: wayBack(circle.y, world.height, circle.radius) };
      if (back.x) shove(thing, circle, back.x * 0.6, 0, 1.5);
      if (back.y) shove(thing, circle, 0, back.y * 0.6, 1.5);
    }
  };
  things.forEach((thing, index) => {
    for (let other = index + 1; other < things.length; other++) meet(thing, things[other]!);
  });
  for (const thing of things) {
    if (title) for (const circle of circlesOf(thing)) {
      const { depth, nx, ny } = depthIn(title, circle);
      if (depth > 0) shove(thing, circle, nx * depth * 0.5, ny * depth * 0.5, 1.5);
    }
    bringBack(thing);
    if (player) for (const circle of circlesOf(thing)) {
      const { depth, nx, ny } = depthIn(player, circle);
      if (depth <= 0) continue;
      const yielding = player.isHeld ? 0 : thing.weight / (thing.weight + PLAYER_WEIGHT);
      const hit = Math.max(0, -(thing.vx * nx + thing.vy * ny)) * yielding;
      player.x -= nx * depth * yielding * 0.6;
      player.y -= ny * depth * yielding * 0.6;
      player.vx -= nx * hit;
      player.vy -= ny * hit;
      shove(thing, circle, nx * depth * (1 - yielding) * 0.8, ny * depth * (1 - yielding) * 0.8, 1.5);
    }
    bringBack(thing);
    // What is still under the player is caught between it and an edge, so the player gives way.
    if (player && !player.isHeld) for (const circle of circlesOf(thing)) {
      const { depth, nx, ny } = depthIn(player, circle);
      if (depth <= 0) continue;
      player.x -= nx * depth * 0.4;
      player.y -= ny * depth * 0.4;
      const speed = player.vx * nx + player.vy * ny;
      if (speed <= 0) continue;
      player.vx -= nx * speed * 1.3;
      player.vy -= ny * speed * 1.3;
      if (Math.cos(player.heading) * nx + Math.sin(player.heading) * ny > 0) player.heading = Math.atan2(player.vy, player.vx);
    }
  }
  if (player) keepPlayerIn(world, player);
}

export function advanceDaydream(world: World, seconds: number): void {
  const steps = Math.ceil(seconds / (1 / 55));
  for (let step = 0; step < steps; step++) {
    const part = seconds / steps;
    world.time += part * 0.55;
    if (world.player) movePlayer(world, world.player, part);
    for (const thing of world.things) moveOne(world, thing, part);
    sortOut(world);
  }
}

/** Looks for the place with the most room around it. */
function place(world: World, thing: Thing, random: Random): void {
  let best = -Infinity;
  let found = { x: thing.x, y: thing.y };
  for (let attempt = 0; attempt < 120; attempt++) {
    thing.x = between(random, thing.radius + (thing.half ?? 0), world.width - thing.radius - (thing.half ?? 0));
    thing.y = between(random, thing.radius, world.height - thing.radius);
    const circles = [...circlesOf(thing)];
    const others = world.things.flatMap((other) => [...circlesOf(other)]);
    const boxes = [world.player, world.title].filter((box) => box !== undefined);
    const room = Math.min(...circles.flatMap((circle) => [
      thing.size * 0.6,
      ...others.map((other) => Math.hypot(other.x - circle.x, other.y - circle.y) - other.radius - circle.radius),
      ...boxes.map((box) => -depthIn(box, circle).depth * 1.5),
    ]));
    if (room > best) {
      best = room;
      found = { x: thing.x, y: thing.y };
    }
  }
  Object.assign(thing, found);
}

/** Fills the page with what floats, or fits what is there to another size of the page. */
export function resizeDaydream(world: World, width: number, height: number, title: World['title'], random: Random = Math.random): void {
  const [across, down] = [width / world.width, height / world.height];
  Object.assign(world, { width, height, title });
  const size = sizePlayer(world);
  if (world.player) Object.assign(world.player, size, { x: world.player.x * across, y: world.player.y * down });
  else {
    world.things = [];
    const top = title ? title.y + title.height / 2 : 0;
    world.player = {
      ...size, x: width / 2, y: (top + height) / 2, vx: 0, vy: 0, angle: 0, spin: 0, heading: random() * Math.PI * 2, isHeld: true,
    };
  }
  keepPlayerIn(world, world.player);
  const count = countIn(world);
  world.things = world.things.filter(({ order }) => order < count);
  for (const thing of world.things) {
    Object.assign(thing, { x: thing.x * across, y: thing.y * down });
    setSize(world, thing);
  }
  for (let order = 0; order < count; order++) {
    if (world.things.some((thing) => thing.order === order)) continue;
    const thing = createFloating(world, order, random);
    place(world, thing, random);
    world.things.push(thing);
  }
  for (let round = 0; round < 200; round++) sortOut(world);
  for (const thing of world.things) Object.assign(thing, { vx: 0, vy: 0, spin: thing.turning });
}
