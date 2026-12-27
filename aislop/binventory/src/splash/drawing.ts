import { FRONT, type Temper, type Thing, type World } from './motion.js';

type Context = CanvasRenderingContext2D;
type Part = { path: Path2D; width?: number };

const LINE = 2.4;
const shape = (data: string): Part => ({ path: new Path2D(data) });

const HEAD = shape('M-21 2L-20.5-20Q-20-25-15.5-22L-7-14.5Q0-16.5 7-14.5L15.5-22Q20-25 20.5-20L21 2C21 13 12 17 0 17S-21 13-21 2z');
const INNER_EARS = shape('M-17.5-18.5L-17.5-10.5L-10.5-14zM17.5-18.5L17.5-10.5L10.5-14z');
const FACE_STRIPES = shape('M0-14.5V-8.5M-5.5-14V-10M5.5-14V-10M-20 2.5H-15.5M20 2.5H15.5');
const FACE_PATCH = shape('M-21 2L-20.5-20Q-20-25-15.5-22L-7-14.5Q-1-15-2-9C-3-2-9 4-20.5 6z');
const WHISKERS = shape('M13.5 6.5L26 4M13.5 9L25 11.5M-13.5 6.5L-26 4M-13.5 9L-25 11.5');
const NOSE = shape('M-2.5 4.5H2.5L0 7.5z');
const FROWN = shape('M-4.5 12Q0 8.5 4.5 12');
const SMILE = shape('M-6 9Q-3 13 0 9Q2 11 5 9');
const LIPS = shape('M-5 10Q-2 10 0 9L6 9Q6 15 0 14Q-4 14-5 10Z');
const HALF_OPEN = shape('M-5.5 -1Q0 -1 5.5 .5C5 7-5.5 7-5.5-1Z');
const ROLL = shape('M1 10L30 5Q32 8 31 11L2 13Z');
const WISP = shape('M0 0C1-11 10-13 4-20C-8-31-5-37 7-42Q13-45 9-53Q27-45 11-37C-1-33 0-30 7-22C15-12 1-9 0 0Z');
const CHIP = shape('M-9 -9Q-9 -11 -6 -10L10 -3Q12 -1 10 1L-3 11Q-6 13 -7 9Z');
const LEAF = shape('M0 0L-5-8L-3-7L-6-15L-4-14L-5-22L-3-21L0-33L3-21L5-22L4-14L6-15L3-7L5-8Z');
const CLOUD = shape('M-38 20C-55 23-58 8-40 6C-44-7-19-12-12-5C-5-21 20-14 21-5C39-14 53 0 43 7C62 17 42 29 24 22Q7 35-8 23Q-29 34-38 20Z');
const LETTER_Z = shape('M0 0H5L0 6H5');
const MOUTH = shape('M-5 9.5Q-2.5 12.5 0 9Q2.5 12.5 5 9.5');

const LOAF = shape('M-38 22C-42-6-22-20 6-20C30-20 42-4 40 20Q40 30 30 30H-28Q-37 30-38 22z');
const LOAF_STRIPES = shape('M12-15.5Q15-11 13-5M22-12Q25-7 23-1M31-5Q34 0 32 5');
const LOAF_PATCH = shape('M8-20C30-20 42-4 40 14C28 16 12 4 8-20z');
const LOAF_PAWS = shape('M-28 30a7 5 0 0 1 14 0zM-11 30a7 5 0 0 1 14 0z');

const BELLY_UP = shape('M-19 4C-19-16 19-16 19 4C21 24 14 34 0 34S-21 24-19 4z');
const BELLY = shape('M-11 8C-11-6 11-6 11 8C12 22 8 28 0 28S-12 22-11 8z');

const LONG_BODY: Part = { path: new Path2D('M-22 1H26'), width: 25 };
const LONG_STRIPES = shape('M-2-8V-2M8-8V0M18-8V0M28-8V-2');
const LONG_PATCH = shape('M4-11.5H26Q38-9 38 2Q20 8 4-11.5z');

const CURL = shape('M34 4A34 30 0 1 1-34 4A34 30 0 1 1 34 4z');
const CURL_LINE = shape('M31 2C26-14 4-20-6-8');
const CURL_STRIPES = shape('M-2-21.5Q0-18-1-14M10-20.5Q12-16 9-11M20-15.5Q21-11 18-7');
const CURL_PATCH = shape('M4-26C24-24 36-8 33 10C22 8 8-6 4-26z');

const EMMA_HEAD = shape(
  'M-20.5-3L-22-25Q-21.5-30-17-27L-7.5-15.5Q0-17.5 7.5-15.5L17-27Q21.5-30 22-25L20.5-3Q23 1 22.5 5L26 9L21 10L23 15L16.5 14.5Q9 19 0 19Q-9 19-16.5 14.5L-23 15L-21 10L-26 9L-22.5 5Q-23 1-20.5-3z',
);
const EMMA_MASK = shape(
  'M-20.5-3L-22-25Q-21.5-30-17-27L-7.5-15.5Q-4-16.7-1.8-16.8L-2.6-8Q-4 1-8 6.5Q-14 9.5-22.5 5Q-23 1-20.5-3zM20.5-3L22-25Q21.5-30 17-27L7.5-15.5Q4-16.7 1.8-16.8L1.8-8Q3.5 1 8 6.5Q14 9.5 22.5 5Q23 1 20.5-3z',
);
const EMMA_SMUDGES = shape('M-8-13.5L-6-8.5M-3.6-14.2L-4.2-10M6-14L4.5-9M10.5-12.5L9.5-9');
const EMMA_EARS = shape('M-18.8-22L-18.3-10.5L-10.6-15zM18.8-22L18.3-10.5L10.6-15z');
const EMMA_TUFTS = shape('M-17-11L-15.5-17M-14.5-12.5L-13.8-17M17-11L15.5-17M14.5-12.5L13.8-17');
const EMMA_WHISKERS = shape('M13 7L31 3M13 9.5L32 11M12 12L28 18M-13 7L-31 3M-13 9.5L-32 11M-12 12L-28 18');
const EMMA_BODY = shape('M-15-6C-21 6-19 20-18 38Q-18 43-12 43H22C37 43 39 26 33 12C28 0 16-10 4-12z');
const EMMA_BACK = shape('M5-12C17-9 28 0 33 12C39 26 37 43 22 43H15C19 34 8 23 6 12C4 3 2-6 5-12z');
const EMMA_PATCHES = shape(
  'M17-6C25-1 30 6 32.5 12C29 16 25 11 22 8C17 6 14-1 17-6zM13 14C18 9 24 17 28 19C33 24 35 31 33 35C27 37 25 30 20 28C13 27 9 19 13 14z',
);
const EMMA_LEGS = shape('M-6.5 24V43M-13 38V43M1 38V43M5 24V38Q5 43 9 43');
const EMMA_RUFF = shape('M-16 13L-12.5 17L-10.5 14L-6 20L-2.5 14L1.5 17L3 13');

const CLOTH_BACK = shape('M-34 3L-27-7H27L34 3z');
const CLOTH_BIN = shape('M-35 2Q0 7 35 2L32 39Q32 41 30 41H-30Q-32 41-32 39z');
const CLOTH_SEAM = shape('M-33.5 11Q0 16 33.5 11');
const CLOTH_CARD = shape('M-12 20H12V32H-12z');
const CLOTH_WORDS = shape('M-7.5 24H7.5M-7.5 28H3');

const BOX_FRONT = shape('M-34-13H23V34H-34z');
const BOX_TOP = shape('M-34-13L-20-29H37L23-13z');
const BOX_SIDE = shape('M23-13L37-29V18L23 34z');
const BOX_TAPE = shape('M-10-13L4-29H13L-1-13V-3H-10z');
const BOX_ARROWS = shape('M7 27V13M2.5 17.5L7 12.5L11.5 17.5M17 27V13M12.5 17.5L17 12.5L21.5 17.5M2 30.5H22');

const CRATE_BACK = shape('M-34 2L-25-9H25L34 2z');
const CRATE_FRONT = shape('M-34 2H34V38H-34z');
const CRATE_FLAPS = shape('M-34 2L-50 11L-43 0L-25-9zM34 2L50 11L43 0L25-9z');
const CRATE_TAPE = shape('M-5 22H5V38H-5z');

const TOTE = shape('M-35-12H35L29 29Q28.5 33 25 33H-25Q-28.5 33-29 29z');
const TOTE_LID = shape('M-38-25H38Q42-25 42-21V-15Q42-11 38-11H-38Q-42-11-42-15V-21Q-42-25-38-25z');
const TOTE_RIBS = shape('M-25-4L-21.5 26M25-4L21.5 26M-34-18H34');
const TOTE_CARD = shape('M-14-3H14V20H-14z');
const TOTE_CODE = shape('M-10 1H-5V6H-10zM-10 11H-5V16H-10zM-2 1H1V4H-2zM-2 8H1V11H-2zM-2 13H1V16H-2z');
const TOTE_LINES = shape('M5 3H10M5 8.5H10M5 14H9');

const WALLS = shape('M-25-4H25V34H-25z');
const ROOF = shape('M-34-1L-3-32Q0-35 3-32L34-1Q35 3 31 3H-31Q-35 3-34-1z');
const CHIMNEY = shape('M13-34H22V-10H13z');
const DOOR = shape('M-18 34V17Q-18 10-11.5 10T-5 17V34z');
const WINDOW = shape('M3 11H19V26H3z');
const WINDOW_BARS = shape('M11 11V26M3 18.5H19');
const WINDOW_CAT = shape('M5.5 26V19L7 15.5L9.5 18H12.5L15 15.5L16.5 19V26z');
const ATTIC = shape('M5-13A5 5 0 1 1-5-13A5 5 0 1 1 5-13z');

const LIGHT = {
  ground: '#e9ecec', ink: '#14181a', snore: '#536064', pink: '#f2a09a', tongue: '#d4655f', shine: '#ffffff',
  card: '#cf9f66', cardTop: '#e2ba86', cardSide: '#ab7d4b', tape: '#f3dcb3', print: '#7d5730', hollow: '#7a5734',
  tote: '#39454a', toteRib: '#5a6a70', lid: '#ffd21f', lidRib: '#c79d00', paper: '#ffffff',
  walls: '#ffffff', roof: '#d8564c', otherRoof: '#3f8f66', door: '#8a5a34', glass: '#ffe682', chimney: '#a8605a',
  ginger: '#f3a54e', gingerMark: '#cd7628', gingerBelly: '#fde5c2',
  black: '#2b3336', blackMark: '#2b3336', blackBelly: '#4a575c', blackLine: '#93a3a8',
  grey: '#a6b3b6', greyMark: '#74858b', greyBelly: '#e6ecec',
  white: '#ffffff', whiteBelly: '#eef1f1',
  emma: '#fffaf3', apricot: '#efc08d', smoke: '#6f6560', olive: '#dcbd45', silver: '#d3dadb',
  cloth: '#7f9fae', clothSeam: '#5f7f8e', clothInside: '#2f3f47',
  red: '#e5483d', orange: '#f59a3c', green: '#4fae7a', sky: '#4f8fd9', violet: '#8b62c4',
  mint: '#a5e3bd', yellow: '#ffd21f', blue: '#a4d2ff',
};
type Color = keyof typeof LIGHT;
export type Palette = Record<Color, string>;

const DARK: Palette = {
  ...LIGHT,
  ground: '#111516', ink: '#050708', snore: '#a0adb0', shine: '#ffffff',
  card: '#b98b56', cardTop: '#cda371', cardSide: '#8f6638', tape: '#dcc398', hollow: '#4f371f', print: '#6a4826',
  tote: '#3d4a50', toteRib: '#5f7077', lid: '#f0c41a', paper: '#e3e8e8',
  walls: '#c5cfd0', roof: '#c54b42', otherRoof: '#377f5a', door: '#6b4426', glass: '#ffd84a', chimney: '#8d4f49',
  ginger: '#e79a45', gingerMark: '#b9661f', gingerBelly: '#f3d6ad',
  black: '#3a454a', blackMark: '#3a454a', blackBelly: '#56656b', blackLine: '#a3b3b8',
  grey: '#93a1a5', greyMark: '#647479', greyBelly: '#cfd8d9',
  white: '#e6ebeb', whiteBelly: '#d3dada',
  emma: '#efebe4', apricot: '#e0b07d', smoke: '#6b615c', silver: '#c3cbcc',
  cloth: '#6c8b99', clothSeam: '#4d6a77', clothInside: '#1a2327',
};

interface Coat {
  fur: Color;
  mark: Color;
  belly: Color;
  eyes: Color;
  line: Color;
  pattern: 'stripes' | 'patches' | 'plain' | 'emma';
}
const EMMA: Coat = { fur: 'emma', mark: 'apricot', belly: 'emma', eyes: 'olive', line: 'ink', pattern: 'emma' };
const COATS: readonly Coat[] = [
  { fur: 'ginger', mark: 'gingerMark', belly: 'gingerBelly', eyes: 'mint', line: 'ink', pattern: 'stripes' },
  { fur: 'black', mark: 'blackMark', belly: 'blackBelly', eyes: 'yellow', line: 'blackLine', pattern: 'plain' },
  { fur: 'white', mark: 'ginger', belly: 'whiteBelly', eyes: 'blue', line: 'ink', pattern: 'patches' },
  { fur: 'grey', mark: 'greyMark', belly: 'greyBelly', eyes: 'yellow', line: 'ink', pattern: 'stripes' },
];

const channels = (color: string) => [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
function blend(color: string, ground: string, amount: number): string {
  const to = channels(ground);
  return `rgb(${channels(color).map((value, index) => Math.round(value + (to[index]! - value) * amount)).join(' ')})`;
}

/** One palette for each depth. What is farther away is closer to the colour of the page. */
export function createPalettes(isDark: boolean): Palette[] {
  const colors = isDark ? DARK : LIGHT;
  return Array.from({ length: FRONT + 1 }, (_, depth) => {
    const haze = (FRONT - depth) * 0.22;
    return Object.fromEntries(
      Object.entries(colors).map(([name, color]) => [name, blend(color, colors.ground, haze)]),
    ) as Palette;
  });
}

function outline(ctx: Context, parts: Part[], fill: string, ink: string): void {
  ctx.strokeStyle = ink;
  for (const { path, width = 0 } of parts) {
    ctx.lineWidth = width + 2 * LINE;
    ctx.stroke(path);
  }
  ctx.fillStyle = ctx.strokeStyle = fill;
  for (const { path, width } of parts) {
    if (width) {
      ctx.lineWidth = width;
      ctx.stroke(path);
    } else ctx.fill(path);
  }
}

function flat(ctx: Context, { path }: Part, fill: string): void {
  ctx.fillStyle = fill;
  ctx.fill(path);
}

function lines(ctx: Context, { path }: Part, color: string, width = LINE): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke(path);
}

function limb(x: number, y: number, heading: number, length: number, width: number): Part & { x: number; y: number } {
  const end = { x: x + Math.cos(heading) * length, y: y + Math.sin(heading) * length };
  const path = new Path2D();
  path.moveTo(x, y);
  path.lineTo(end.x, end.y);
  return { path, width, ...end };
}

type Point = { x: number; y: number };
type Curve = [Point, Point, Point, Point];

function tailCurve(x: number, y: number, heading: number, length: number, swing: number): Curve {
  const step = (from: Point, direction: number, part: number) => ({
    x: from.x + Math.cos(direction) * length * part,
    y: from.y + Math.sin(direction) * length * part,
  });
  const first = step({ x, y }, heading, 0.4);
  const second = step(first, heading + swing * 0.6, 0.35);
  return [{ x, y }, first, second, step(second, heading + swing * 1.8, 0.35)];
}

function tail([start, first, second, tip]: Curve, width: number): Part {
  const path = new Path2D();
  path.moveTo(start.x, start.y);
  path.bezierCurveTo(first.x, first.y, second.x, second.y, tip.x, tip.y);
  return { path, width };
}

const TUFTS = 13;

/** A tail of long fur: thin at the body, wide in the middle, with a pointed tip and tufts at both sides. */
function plume(curve: Curve, width: number): Part {
  const along = (key: 'x' | 'y', t: number) => {
    const [a, b, c, d] = curve.map((point) => point[key]) as [number, number, number, number];
    const u = 1 - t;
    return {
      at: u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d,
      slope: 3 * u * u * (b - a) + 6 * u * t * (c - b) + 3 * t * t * (d - c),
    };
  };
  const sides: [Point[], Point[]] = [[], []];
  for (let index = 0; index <= TUFTS; index++) {
    const t = index / TUFTS;
    const [x, y] = [along('x', t), along('y', t)];
    const length = Math.hypot(x.slope, y.slope) || 1;
    const tuft = index % 3 === 2 ? 1.22 : 0.96;
    const half = (width / 2) * (0.5 + 0.62 * Math.sin(Math.PI * t ** 1.3)) * (1 - t ** 7) * tuft;
    [1, -1].forEach((side, which) =>
      sides[which]!.push({ x: x.at - (side * half * y.slope) / length, y: y.at + (side * half * x.slope) / length }),
    );
  }
  const path = new Path2D();
  const edge = [...sides[0], ...sides[1].reverse()];
  edge.forEach(({ x, y }, index) => {
    const next = edge[(index + 1) % edge.length]!;
    path.quadraticCurveTo(x, y, (x + next.x) / 2, (y + next.y) / 2);
  });
  path.closePath();
  return { path };
}

interface Mood {
  temper: Temper;
  tears?: boolean;
  time: number;
  alarm: number;
  open: number;
  lookX: number;
  lookY: number;
}

function moodOf(thing: Thing, { field, time, temper }: World): Mood {
  const own = time + thing.phase;
  const alarm = Math.min(1, thing.lift * 1.7);
  const blink = own % (3 + (thing.phase % 2.5));
  const awake = blink < 0.18 ? Math.abs(blink / 0.09 - 1) : 1;
  const asleep = Math.min(1, thing.lift * 5);
  const dx = field.x - thing.x;
  const dy = field.y - thing.y;
  const distance = Math.max(1, Math.hypot(dx, dy));
  const isAsleep = temper === 'sleepy' || (thing.kind === 'donut' && (!temper || temper === 'sad'));
  const glance = temper === 'judging' ? 0 : 0.35 * Math.sin(own * 0.4);
  const across = (dx / distance) * field.strength + glance * (1 - field.strength);
  const down = (dy / distance) * field.strength;
  return {
    temper,
    tears: thing.order % 3 === 0,
    time: own,
    alarm: temper === 'mellow' || temper === 'sad' ? 0 : alarm,
    open: temper === 'mellow' ? 0.48 : isAsleep ? asleep : Math.max(awake, alarm),
    lookX: across * Math.cos(-thing.angle) - down * Math.sin(-thing.angle),
    lookY: across * Math.sin(-thing.angle) + down * Math.cos(-thing.angle),
  };
}

function oval(ctx: Context, x: number, y: number, across: number, down: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x, y, across, down, 0, 0, Math.PI * 2);
  ctx.fill();
}

/** Covers the upper part of an eye, a little lower at the nose. */
function drawLid(ctx: Context, fur: string, line: string, side: number): void {
  const [outer, inner] = [side * 16.5, side * 2.6];
  ctx.fillStyle = fur;
  ctx.beginPath();
  ctx.moveTo(outer, -2.6);
  ctx.lineTo(inner, 0);
  ctx.quadraticCurveTo(side * 3.5, -8, side * 9.5, -8);
  ctx.quadraticCurveTo(outer, -8, outer, -2.6);
  ctx.fill();
  lines(ctx, { path: new Path2D(`M${outer}-2.6L${inner} 0`) }, line, 2);
}

function drawSnore(ctx: Context, color: string, time: number): void {
  for (const offset of [0, 0.5]) {
    const rise = (time * 0.35 + offset) % 1;
    ctx.save();
    ctx.globalAlpha = Math.sin(rise * Math.PI);
    ctx.translate(18 + rise * 12, -24 - rise * 22);
    ctx.scale(0.8 + rise * 0.7, 0.8 + rise * 0.7);
    lines(ctx, LETTER_Z, color, 2);
    ctx.restore();
  }
}

function drawBlunt(ctx: Context, colors: Palette, time: number, tilt: number) {
  const glow = .5 + .5 * Math.sin(time * 2);
  ctx.save();
  ctx.translate(2, 11);
  ctx.rotate(tilt);
  ctx.scale(1.09, 1);
  ctx.translate(-2, -11);
  flat(ctx, ROLL, '#ca8856');
  lines(ctx, ROLL, '#48332a', 1.4);
  lines(ctx, shape('M12 9l1 2m4-3 1 3m7-5 1 5'), '#8e4f2f', 1.1);
  ctx.save();
  ctx.translate(31, 8);
  ctx.shadowColor = '#ff9c35';
  ctx.shadowBlur = 6 + 5 * glow;
  oval(ctx, 0, 0, 2, 3.4, '#ff6831');
  oval(ctx, 0, -.4, 1.2, 1.6 + glow, '#ffe587');
  ctx.shadowBlur = 0;
  ctx.translate(0, -3);
  ctx.rotate(-tilt);
  ctx.scale(1 + .3 * Math.sin(time), .84 + .12 * Math.cos(time));
  const smoke = ctx.createLinearGradient(0, 0, 0, -52);
  smoke.addColorStop(0, colors.snore);
  smoke.addColorStop(.38, '#abb6c9cc');
  smoke.addColorStop(1, '#fffef600');
  ctx.fillStyle = smoke;
  ctx.fill(WISP.path);
  ctx.restore();
  ctx.restore();
}

function drawLeaf(ctx: Context, colors: Palette) {
  lines(ctx, shape('M0 14Q0 19 3 24'), colors.ink, 3);
  ctx.translate(0, 15);
  for (const n of [-3, 3, -2, 2, -1, 1, 0]) {
    ctx.save();
    ctx.rotate(n * .55);
    const size = 1.45 - Math.abs(n) * .25;
    ctx.scale(size, size);
    lines(ctx, LEAF, '#205640', 2.5);
    flat(ctx, LEAF, n % 2 ? '#66bd6f' : '#94d869');
    lines(ctx, shape('M0 0V-24'), '#357a41', 1.6);
    ctx.restore();
  }
}

type Treat = 'chip' | 'mushroom' | 'pizza' | 'donut' | 'lamp';

function drawTreat(ctx: Context, colors: Palette, kind: Treat, time: number) {
  if (kind === 'chip') {
    ctx.scale(2.2, 2.2);
    outline(ctx, [CHIP], '#ffbe43', colors.ink);
    for (const x of [-5, -2, 3]) oval(ctx, x, Math.sin(x) * 4, .85, .85, '#c05121');
  } else if (kind === 'mushroom') {
    outline(ctx, [shape('M-8-5L-13 17Q-15 26 0 26T13 17L8-5Z')], '#fff2d4', colors.ink);
    outline(ctx, [shape('M-27-4Q0-56 27-4Q33 7 0 6T-27-4Z')], '#f67678', colors.ink);
    for (const x of [-15, 0, 13]) oval(ctx, x, x === 0 ? -17 : -5, 5, 5, colors.paper);
    for (const x of [-5, 5]) oval(ctx, x, 14, 1.5, 2.5, colors.ink);
    lines(ctx, shape('M-2 17q2 3 4 0'), colors.ink, 1.4);
  } else if (kind === 'pizza') {
    outline(ctx, [shape('M-24-16Q0-30 24-16L0 30Z')], '#ffdb61', colors.ink);
    lines(ctx, shape('M-23-17Q0-30 23-17'), colors.ink, 12);
    lines(ctx, shape('M-23-17Q0-30 23-17'), '#eb9954', 7);
    for (const x of [-10, 8, 0]) oval(ctx, x, x ? -7 : 8, 5, 5, '#e94e4c');
  } else if (kind === 'donut') {
    const ring = shape('M-17 0A17 17 0 1 0 17 0A17 17 0 1 0-17 0');
    lines(ctx, ring, colors.ink, 21);
    lines(ctx, ring, '#eaa56c', 16);
    lines(ctx, ring, '#fa91bf', 11);
    for (let i = 0; i < 10; i++) {
      ctx.rotate(Math.PI / 5);
      lines(ctx, shape('M-2 15l4 4'), i % 2 ? colors.paper : colors.yellow, 2.6);
    }
  } else {
    outline(ctx, [shape('M-8-28H8L16 12H-16Z')], '#b786ec', colors.ink);
    oval(ctx, -2, -6 + 8 * Math.sin(time), 5, 8, '#ff7e5c');
    oval(ctx, 6, 5, 3, 4, '#ffe675');
    outline(ctx, [shape('M-10-27L-8-34H8L10-27ZM-16 14H16L11 23L16 32H-16L-11 23Z')], colors.cloth, colors.ink);
  }
}

function drawHead(ctx: Context, colors: Palette, coat: Coat, mood: Mood, x: number, y: number, tilt = 0, faceLeft = false): void {
  const line = colors[coat.line];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  if (coat.pattern === 'emma') {
    outline(ctx, [EMMA_HEAD], colors[coat.fur], colors.ink);
    flat(ctx, EMMA_MASK, colors[coat.mark]);
    lines(ctx, EMMA_SMUDGES, colors.smoke, 3);
    flat(ctx, EMMA_EARS, colors.pink);
    lines(ctx, EMMA_TUFTS, colors[coat.fur], 1.3);
    lines(ctx, EMMA_WHISKERS, line, 0.8);
  } else {
    outline(ctx, [HEAD], colors[coat.fur], colors.ink);
    if (coat.pattern === 'patches') flat(ctx, FACE_PATCH, colors[coat.mark]);
    if (coat.pattern === 'stripes') lines(ctx, FACE_STRIPES, colors[coat.mark], 2.6);
    flat(ctx, INNER_EARS, colors.pink);
    lines(ctx, WHISKERS, line, 0.9);
  }

  for (const side of [-1, 1]) {
    if (mood.temper === 'mellow') {
      ctx.save();
      ctx.scale(side, 1);
      ctx.translate(9.5, 0);
      const blink = Math.max(0, (Math.cos(mood.time * 2 + x * .23 + y * .08) - .955) / .045);
      if (blink > .62) {
        lines(ctx, shape('M-5 0Q0 4.5 5 0'), line, 2.2);
        ctx.restore();
        continue;
      }
      ctx.save();
      ctx.scale(1, 1 - .95 * blink);
      flat(ctx, HALF_OPEN, '#ffdfde');
      ctx.save();
      ctx.clip(HALF_OPEN.path);
      oval(ctx, 0, .8, 3.9, 4.8, colors[coat.eyes]);
      oval(ctx, -.6, .7, 2.1, 3.1, colors.ink);
      oval(ctx, -.2, 1.1, .8, .8, '#fff');
      ctx.restore();
      lines(ctx, HALF_OPEN, line, 1.3);
      lines(ctx, shape('M-5.5 -1Q0 -1 6 .5'), line, 2);
      ctx.restore();
      oval(ctx, 2, 6.2, 2.5, 1.1, '#f4a194');
      ctx.restore();
      continue;
    }
    if (mood.temper === 'sad') {
      lines(ctx, shape(`M${side * 5} -10l${side * 8} 3`), line, 2);
      if (mood.tears) oval(ctx, side * 11, 7, 2.1, 3.4, '#67c6ff');
    }
    if (mood.open < 0.2) {
      ctx.strokeStyle = line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(side * 9.5, -1.5, 4, 0.35, Math.PI - 0.35);
      ctx.stroke();
      continue;
    }
    const height = (5 + mood.alarm * 1.4) * mood.open;
    const width = 5 + mood.alarm * 0.9;
    oval(ctx, side * 9.5, 0, width + 1.4, height + 1.4, colors.ink);
    oval(ctx, side * 9.5, 0, width, height, colors[coat.eyes]);
    if (mood.temper === 'sad') {
      const x = side * 9.5 + .6 * Math.sin(mood.time * .33);
      const y = height * .16;
      oval(ctx, x, y, 4.3, height * .91, colors.ink);
      oval(ctx, x - 1.45, y - height * .31, 1.65, height * .34, colors.shine);
      oval(ctx, x + 1.5, y + height * .31, .78, height * .16, colors.shine);
      continue;
    }
    const eye = { x: side * 9.5 + mood.lookX * 1.9, y: mood.lookY * 1.7 * mood.open };
    oval(ctx, eye.x, eye.y, (coat.pattern === 'emma' ? 3.2 : 2.5) + mood.alarm * 1.2, Math.min(height, 3.9 + mood.alarm * 0.6), colors.ink);
    oval(ctx, eye.x + 1, eye.y - 1.6, 1, Math.min(1, height / 3), colors.shine);
    if (mood.temper === 'judging' && mood.alarm < 0.25) drawLid(ctx, colors[coat.pattern === 'emma' ? coat.mark : coat.fur], line, side);
  }
  if (mood.temper === 'sleepy' && mood.open < 0.2) drawSnore(ctx, colors.snore, mood.time);
  if (mood.alarm > 0.25) {
    oval(ctx, 0, 11.5, 2.4 + mood.alarm * 0.8, 1 + mood.alarm * 2.6, colors.ink);
    oval(ctx, 0, 12.5, 1.5 + mood.alarm * 0.4, mood.alarm * 1.5, colors.tongue);
  } else if (mood.temper === 'mellow') {
    if (faceLeft) ctx.scale(-1, 1);
    flat(ctx, LIPS, colors.ink);
    drawBlunt(ctx, colors, mood.time, faceLeft ? -.04 : -.17);
    flat(ctx, shape('M0 9Q2 12 5 9L5 7H0Z'), colors[coat.fur]);
    lines(ctx, SMILE, line, 1.65);
  } else lines(ctx, mood.temper === 'judging' || mood.temper === 'sad' ? FROWN : MOUTH, line, 1.7);
  flat(ctx, NOSE, colors.tongue);
  ctx.restore();
}

function drawBeans(ctx: Context, colors: Palette, x: number, y: number, heading: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(heading);
  oval(ctx, -1.5, 0, 2.7, 3.1, colors.pink);
  for (const side of [-1, 0, 1]) oval(ctx, 3.3 - Math.abs(side) * 1.2, side * 3.4, 1.35, 1.35, colors.pink);
  ctx.restore();
}

const COLLAR: readonly Color[] = ['red', 'orange', 'yellow', 'green', 'sky', 'violet'];

function drawCollar(ctx: Context, colors: Palette, mood: Mood, x: number, y: number): void {
  ctx.save();
  ctx.translate(x, y);
  const swing = Math.sin(mood.time * 2.1) * 0.2 + Math.sin(mood.time * 12) * mood.alarm * 0.7;
  const band = { path: new Path2D('M-14-5Q0 7 14-5'), width: 4.5 };
  outline(ctx, [band], colors.ink, colors.ink);
  COLLAR.forEach((color, index) => {
    const at = (part: number) => ({ x: -14 + 28 * part, y: -5 + 24 * part * (1 - part) });
    const [from, to] = [at(index / COLLAR.length), at((index + 1) / COLLAR.length)];
    ctx.lineCap = 'butt';
    lines(ctx, { path: new Path2D(`M${from.x} ${from.y}L${to.x} ${to.y}`) }, colors[color], 4);
    ctx.lineCap = 'round';
  });
  ctx.translate(0, 2);
  ctx.rotate(swing);
  oval(ctx, 0, 7, 6.2, 6.2, colors.ink);
  oval(ctx, 0, 7, 4, 4, colors.silver);
  oval(ctx, -1.2, 5.8, 1.1, 1.1, colors.shine);
  ctx.restore();
}

type Draw = (ctx: Context, colors: Palette, coat: Coat, mood: Mood, look: number) => void;

const swish = ({ time, alarm }: Mood, speed = 1.7) => Math.sin(time * speed) * 0.55 + Math.sin(time * 13) * alarm * 0.4;
const fluff = ({ alarm }: Mood) => 7.5 + alarm * 7;

const drawLoaf: Draw = (ctx, colors, coat, mood) => {
  outline(ctx, [tail(tailCurve(33, 20, -0.5, 34, -0.9 + swish(mood)), fluff(mood))], colors[coat.mark], colors.ink);
  outline(ctx, [LOAF], colors[coat.fur], colors.ink);
  if (coat.pattern === 'stripes') lines(ctx, LOAF_STRIPES, colors[coat.mark], 3.4);
  if (coat.pattern === 'patches') flat(ctx, LOAF_PATCH, colors[coat.mark]);
  outline(ctx, [LOAF_PAWS], colors[coat.belly], colors.ink);
  drawHead(ctx, colors, coat, mood, -15, 0, Math.sin(mood.time * 0.8) * 0.06, true);
};

const drawSplat: Draw = (ctx, colors, coat, mood) => {
  const flail = (offset: number) => Math.sin(mood.time * 1.6 + offset) * 0.1 + Math.sin(mood.time * 17 + offset) * mood.alarm * 0.32;
  const stretch = 27 + mood.alarm * 6;
  const limbs = [
    { heading: Math.PI + 0.5 + flail(0), x: -11, y: 0 },
    { heading: (mood.temper === 'mellow' ? .46 : -.5) + flail(1.7), x: 11, y: 0 },
    { heading: Math.PI - 0.8 + flail(3.1), x: -10, y: 23 },
    { heading: 0.8 + flail(4.6), x: 10, y: 23 },
  ].map(({ heading, x, y }) => ({ heading, ...limb(x, y, heading, stretch, 12.5) }));
  outline(ctx, [tail(tailCurve(0, 30, 1.5, 30, swish(mood)), fluff(mood))], colors[coat.mark], colors.ink);
  outline(ctx, [...limbs, BELLY_UP], colors[coat.fur], colors.ink);
  flat(ctx, BELLY, colors[coat.belly]);
  for (const { x, y, heading } of limbs) drawBeans(ctx, colors, x, y, heading);
  drawHead(ctx, colors, coat, mood, 0, -18, Math.sin(mood.time * 0.9) * 0.08);
};

const drawSwimmer: Draw = (ctx, colors, coat, mood) => {
  const paddle = (offset: number) =>
    Math.PI / 2 + Math.sin(mood.time * 2.4 + offset) * 0.45 + Math.sin(mood.time * 19 + offset) * mood.alarm * 0.45;
  const legs = (offset: number) => [
    limb(-17 + offset, 8, paddle(offset), 21, 9),
    limb(22 + offset, 8, paddle(offset + 2.4), 21, 9),
  ];
  if (mood.temper === 'mellow') {
    const wave = (x: number) => 10 * Math.sin((x + 124) * Math.PI / 116 - mood.time * 1.8);
    const body = { path: new Path2D(), width: 31 };
    body.path.moveTo(-124, wave(-124));
    for (let x = -120; x <= 108; x += 4) body.path.lineTo(x, wave(x));
    const toes = [-112, -92, 82, 102].map((x) => limb(x, wave(x) + 3, paddle(x / 80), 23, 10));
    outline(ctx, [tail(tailCurve(108, wave(108), -.6, 40, swish(mood)), 10)], colors[coat.mark], colors.ink);
    outline(ctx, [...toes, body], colors[coat.fur], colors.ink);
    lines(ctx, body, colors[coat.belly], 5);
    drawHead(ctx, colors, coat, mood, -125, wave(-124) - 10, -.07, true);
    return;
  }
  outline(ctx, legs(7), colors[coat.mark], colors.ink);
  outline(ctx, [tail(tailCurve(33, -4, -0.7, 38, swish(mood) - 0.3), fluff(mood))], colors[coat.mark], colors.ink);
  outline(ctx, [...legs(0), LONG_BODY], colors[coat.fur], colors.ink);
  if (coat.pattern === 'stripes') lines(ctx, LONG_STRIPES, colors[coat.mark], 3.4);
  if (coat.pattern === 'patches') flat(ctx, LONG_PATCH, colors[coat.mark]);
  drawHead(ctx, colors, coat, mood, -27, -9, Math.sin(mood.time * 1.1) * 0.07);
};

const drawDonut: Draw = (ctx, colors, coat, mood) => {
  const breath = 1 + Math.sin(mood.time * 1.5) * 0.018;
  ctx.scale(breath, breath);
  outline(ctx, [CURL], colors[coat.fur], colors.ink);
  if (coat.pattern === 'stripes') lines(ctx, CURL_STRIPES, colors[coat.mark], 3.4);
  if (coat.pattern === 'patches') flat(ctx, CURL_PATCH, colors[coat.mark]);
  lines(ctx, CURL_LINE, colors[coat.line], 1.8);
  drawHead(ctx, colors, coat, mood, -9, 7, -0.12);
  outline(ctx, [tail(tailCurve(30, 14, 2.1, 44, 0.75 + swish(mood, 0.8) * 0.3), fluff(mood))], colors[coat.mark], colors.ink);
};

const drawPeeker: Draw = (ctx, colors, coat, mood) => {
  const rise = Math.sin(mood.time * 0.9) * 2 + mood.alarm * 17 + (mood.temper === 'mellow' ? 11 : 0);
  outline(ctx, [CRATE_BACK], colors.hollow, colors.ink);
  outline(ctx, [limb(0, 22, -Math.PI / 2, 24 + rise, 25)], colors[coat.fur], colors.ink);
  drawHead(ctx, colors, coat, mood, 0, -11 - rise, Math.sin(mood.time * 0.7) * 0.1);
  outline(ctx, [CRATE_FLAPS], colors.cardTop, colors.ink);
  outline(ctx, [CRATE_FRONT], colors.card, colors.ink);
  flat(ctx, CRATE_TAPE, colors.tape);
  for (const side of [-1, 1]) {
    oval(ctx, side * 15, 3, 8.4, 6.9, colors.ink);
    oval(ctx, side * 15, 3, 6, 4.5, colors[coat.fur]);
  }
};

/** Like a real cat of that name, she has a lot to say. */
const yelling = (mood: Mood): Mood =>
  mood.temper || mood.time % 9 > 0.8 ? mood : { ...mood, alarm: Math.max(mood.alarm, 0.45) };

const drawEmma: Draw = (ctx, colors, _coat, mood) => {
  outline(ctx, [plume(tailCurve(25, 35, -0.45, 68, swish(mood) * 0.6 - 0.75), 17 + mood.alarm * 8)], colors.smoke, colors.ink);
  outline(ctx, [EMMA_BODY], colors.emma, colors.ink);
  flat(ctx, EMMA_BACK, colors.smoke);
  flat(ctx, EMMA_PATCHES, colors.apricot);
  lines(ctx, EMMA_LEGS, colors.ink, 1.7);
  lines(ctx, EMMA_RUFF, colors.ink, 1.5);
  drawCollar(ctx, colors, mood, -5, 1);
  drawHead(ctx, colors, EMMA, yelling(mood), -5, -20, Math.sin(mood.time * 0.8) * 0.09, true);
};

const drawEmmaInBin: Draw = (ctx, colors, _coat, mood) => {
  const rise = Math.sin(mood.time * 0.7) * 1.8 + mood.alarm * 27 + (mood.temper === 'mellow' ? 17 : 0);
  outline(ctx, [CLOTH_BACK], colors.clothInside, colors.ink);
  outline(ctx, [limb(0, 24, -Math.PI / 2, 20 + rise, 27)], colors.emma, colors.ink);
  if (mood.alarm > 0.05) drawCollar(ctx, colors, mood, 0, 18 - rise);
  const face = () => drawHead(ctx, colors, EMMA, mood, 0, -4 - rise, Math.sin(mood.time * 0.6) * 0.07);
  if (mood.temper !== 'mellow') face();
  outline(ctx, [CLOTH_BIN], colors.cloth, colors.ink);
  lines(ctx, CLOTH_SEAM, colors.clothSeam, 2);
  if (mood.temper === 'mellow') {
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      outline(ctx, [{ path: new Path2D('M10-8Q25-7 24 9T10 26'), width: 9 }], colors.emma, colors.ink);
      ctx.restore();
    }
    face();
    ctx.save();
    ctx.translate(0, 20);
    ctx.scale(.55, .55);
    drawBong(ctx, colors);
    ctx.restore();
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      oval(ctx, 11, 26, 7.8, 7, colors.ink);
      oval(ctx, 12, 25, 6.8, 6.2, colors.emma);
      lines(ctx, shape('M5 25l3 1M6 29l2 0'), colors.smoke, 1);
      ctx.restore();
    }
    return;
  }
  outline(ctx, [CLOTH_CARD], colors.paper, colors.ink);
  lines(ctx, CLOTH_WORDS, colors.ink, 1.8);
};

const drawBox: Draw = (ctx, colors) => {
  outline(ctx, [BOX_FRONT, BOX_TOP, BOX_SIDE], colors.card, colors.ink);
  flat(ctx, BOX_TOP, colors.cardTop);
  flat(ctx, BOX_SIDE, colors.cardSide);
  flat(ctx, BOX_TAPE, colors.tape);
  lines(ctx, BOX_ARROWS, colors.print, 2.4);
};

const drawTote: Draw = (ctx, colors, _coat, _mood, look) => {
  const isBright = look % 3 === 0;
  outline(ctx, [TOTE], isBright ? colors.lid : colors.tote, colors.ink);
  outline(ctx, [TOTE_LID], isBright ? colors.tote : colors.lid, colors.ink);
  lines(ctx, TOTE_RIBS, isBright ? colors.lidRib : colors.toteRib, 2);
  outline(ctx, [TOTE_CARD], colors.paper, colors.ink);
  flat(ctx, TOTE_CODE, colors.ink);
  lines(ctx, TOTE_LINES, colors.ink, 1.8);
};

const drawHouse: Draw = (ctx, colors, _coat, _mood, look) => {
  outline(ctx, [CHIMNEY], colors.chimney, colors.ink);
  outline(ctx, [WALLS], colors.walls, colors.ink);
  outline(ctx, [ROOF], look % 2 ? colors.roof : colors.otherRoof, colors.ink);
  outline(ctx, [DOOR], colors.door, colors.ink);
  outline(ctx, [WINDOW, ATTIC], colors.glass, colors.ink);
  if (look % 2) flat(ctx, WINDOW_CAT, colors.ink);
  else lines(ctx, WINDOW_BARS, colors.ink, 2);
  oval(ctx, -8.5, 23, 1.3, 1.3, colors.lid);
};

const DRAWINGS: Record<Thing['kind'], Draw> = {
  emma: drawEmma,
  emmaInBin: drawEmmaInBin,
  loaf: drawLoaf,
  splat: drawSplat,
  swimmer: drawSwimmer,
  donut: drawDonut,
  peeker: drawPeeker,
  box: drawBox,
  tote: drawTote,
  house: drawHouse,
};

export function drawThing(ctx: Context, thing: Thing, colors: Palette, world: World): void {
  const scale = (thing.size / 100) * (1 + thing.lift * 0.16);
  ctx.save();
  ctx.translate(thing.x, thing.y);
  const sad = world.temper === 'sad';
  ctx.rotate(sad ? .19 * Math.sin(world.time * .45 + thing.phase) : thing.angle);
  ctx.scale(scale, scale);
  const coat = COATS[thing.look % COATS.length]!;
  const draw = sad && thing.kind === 'splat' ? drawLoaf : DRAWINGS[thing.kind];
  draw(ctx, colors, sad && coat.fur === 'black' ? COATS[3]! : coat, moodOf(thing, world), thing.look);
  ctx.restore();
}

function drawBong(ctx: Context, colors: Palette) {
  const glass = shape('M-6-32H6V-4C25 13 22 29 0 29S-25 13-6-4Z');
  outline(ctx, [glass], '#adf7f1', colors.ink);
  flat(ctx, shape('M-14 10Q-5 6 3 10T15 10C21 32-23 33-14 10Z'), '#31a5cc');
  lines(ctx, shape('M-10 29H10M-7-32H7M8 10L22-14'), colors.ink, 7);
  lines(ctx, shape('M-10 29H10M-7-32H7M8 10L22-14'), '#65d5c5', 3);
  outline(ctx, [shape('M16-18H28L24-12H20Z')], '#fd995f', colors.ink);
  lines(ctx, shape('M-2-26V-5M-10 7l-2 4'), '#fff', 2.4);
  for (const x of [-6, 0, 3]) oval(ctx, x, 15 - x, 2, 2, '#fff');
}

/** Fills the room around the player in `box`: above and below it, or at its sides. `above` is where the title starts. */
export function drawDaydream(ctx: Context, world: World, colors: Palette, box: DOMRect, above: number) {
  const { width, height, time } = world;
  const below = height - box.bottom;
  const tall = below > box.left;
  const unit = tall ? Math.min(width / 4.5, below / 1.9, 160) : Math.min(box.left * 0.9, height / 5.5, 160);
  const place = (x: number, y: number, size: number, tilt: number, draw: () => void, sway = .11) => {
    const phase = time + (x / width) * 12 + (y / height) * 8;
    ctx.save();
    ctx.translate(x + unit * .04 * Math.sin(phase), y + unit * .05 * Math.cos(phase));
    ctx.rotate(tilt + sway * Math.sin(phase * .8));
    ctx.scale((size * unit) / 100, (size * unit) / 100);
    draw();
    ctx.restore();
  };
  const cat = (draw: Draw, look: number) => draw(ctx, colors, COATS[look]!, {
    temper: 'mellow', time, lookX: 0, lookY: 0, alarm: 0, open: .5,
  }, look);
  const treat = (kind: Treat, x: number, y: number, size: number, tilt: number) =>
    place(x, y, size, tilt, () => drawTreat(ctx, colors, kind, time));
  const leaf = (x: number, y: number, size: number, turn: number) => place(x, y, size, turn, () => drawLeaf(ctx, colors));
  const cloud = (x: number, y: number, size: number) => place(x, y, size, .05, () => {
    ctx.save();
    ctx.translate(0, 16);
    outline(ctx, [CLOUD], '#fffdf0', colors.snore);
    ctx.restore();
    cat(drawLoaf, 2);
  });
  const emma = (x: number, y: number, size: number) => place(x, y, size, 0, () => cat(drawEmmaInBin, 0));

  if (tall) {
    const under = (part: number) => box.bottom + below * part;
    leaf(width * .13, above * .3, .8, time * .28);
    treat('mushroom', width * .17, above * .8, .65, -.18);
    place(width * .5, above * .5, .82, 0, () => cat(drawSwimmer, 0), .02);
    treat('lamp', width * .87, above * .36, .8, .15);
    treat('chip', width * .82, above * .84, .5, .23);
    leaf(width * .92, under(.18), .5, .55 - time * .25);
    treat('donut', width * .29, under(.2), .42, -.1);
    treat('pizza', width * .73, under(.22), .45, .28);
    cloud(width * .15, under(.66), .85);
    place(width * .85, under(.7), .85, .05, () => cat(drawPeeker, 3));
    emma(width * .5, under(.54), 1.45);
    return;
  }
  const [left, right] = [box.left / 2, width - box.left / 2];
  place(width * .235, box.top / 2, .68, 0, () => cat(drawSwimmer, 0), .02);
  place(width * .76, box.top / 2, .8, .1, () => cat(drawSplat, 1));
  leaf(left, height * .11, .8, time * .28);
  treat('mushroom', left, height * .28, .6, -.18);
  place(left - unit * .15, height * .47, .58, .05, () => cat(drawEmma, 0));
  treat('donut', left, height * .65, .6, -.1);
  cloud(left - unit * .09, height * .84, .66);
  treat('lamp', right, height * .13, .8, .15);
  place(right + unit * .04, height * .35, .75, .05, () => cat(drawPeeker, 3));
  treat('pizza', right, height * .53, .6, .28);
  leaf(right, height * .69, .75, .55 - time * .25);
  emma(right, height * .87, .85);
}
