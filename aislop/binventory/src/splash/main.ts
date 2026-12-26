import { createPalettes, drawThing } from './drawing.js';
import { advance, createWorld, isCalm, resizeWorld, type Temper } from './motion.js';

const MOST_PIXELS = 7_000_000;
const CALM_FRAME = 30;
const LIVELY_FRAME = 12;

const root = document.documentElement;
const canvas = document.querySelector('canvas')!;
const main = document.querySelector('main')!;
const ctx = canvas.getContext('2d')!;
const dark = matchMedia('(prefers-color-scheme: dark)');
const still = matchMedia('(prefers-reduced-motion: reduce)');

const centerOf = () => ({ width: main.offsetWidth, height: main.offsetHeight });
const pointer = { x: 0, y: 0, isNear: false };
const temper = document.querySelector<HTMLElement>('[data-temper]')?.dataset['temper'] as Temper;
const world = createWorld(innerWidth, innerHeight, centerOf(), Math.random, temper);
let palettes = createPalettes(dark.matches);
let scale = 1;
let frame = 0;
let drawnAt = 0;

function draw() {
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, world.width, world.height);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const thing of world.things) drawThing(ctx, thing, palettes[thing.depth]!, world);
}

function followPointer(seconds: number) {
  const { field } = world;
  if (field.strength < 0.02) {
    field.x = pointer.x;
    field.y = pointer.y;
  }
  const catchUp = 1 - Math.exp(-18 * seconds);
  const dx = (pointer.x - field.x) * catchUp;
  const dy = (pointer.y - field.y) * catchUp;
  field.x += dx;
  field.y += dy;
  field.vx = dx / seconds;
  field.vy = dy / seconds;
  field.strength += (Number(pointer.isNear) - field.strength) * (1 - Math.exp(-(pointer.isNear ? 9 : 5) * seconds));
}

function animate(now: number) {
  frame = requestAnimationFrame(animate);
  const passed = now - drawnAt;
  if (passed < (isCalm(world) && !pointer.isNear ? CALM_FRAME : LIVELY_FRAME)) return;
  drawnAt = now;
  const seconds = Math.min(passed, 50) / 1000;
  followPointer(seconds);
  advance(world, seconds);
  draw();
}

function run() {
  cancelAnimationFrame(frame);
  if (still.matches || document.hidden) return;
  drawnAt = performance.now();
  frame = requestAnimationFrame(animate);
}

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas;
  scale = Math.min(devicePixelRatio, 2, Math.sqrt(MOST_PIXELS / (width * height)));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  resizeWorld(world, width, height, centerOf());
  root.style.touchAction = root.scrollHeight > innerHeight ? 'auto' : 'pinch-zoom';
  draw();
}

const follow = ({ clientX, clientY }: PointerEvent) => Object.assign(pointer, { x: clientX, y: clientY, isNear: true });
const leave = () => {
  pointer.isNear = false;
};
addEventListener('pointermove', follow, { passive: true });
addEventListener('pointerdown', follow, { passive: true });
addEventListener('pointercancel', leave);
addEventListener('pointerup', ({ pointerType }) => pointerType !== 'mouse' && leave());
addEventListener('blur', leave);
root.addEventListener('pointerleave', leave);

document.addEventListener('visibilitychange', run);
still.addEventListener('change', run);
dark.addEventListener('change', () => {
  palettes = createPalettes(dark.matches);
  draw();
});
new ResizeObserver(resize).observe(canvas);

resize();
canvas.classList.add('ready');
run();
