import { checkEasterEgg, cleanCode } from '../shared/invite-code.js';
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
const code = document.querySelector<HTMLInputElement>('#code');

function startSceneMedia() {}

if (code?.form) {
  const clean = (text: string) => {
    const prefix = `${location.origin}/auth/invite#`;
    return cleanCode(text.startsWith(prefix) ? text.slice(prefix.length) : text);
  };
  code.addEventListener('input', () => {
    const value = clean(code.value);
    if (value !== code.value) code.value = value;
  });
  code.form.addEventListener('submit', (event) => {
    if (!checkEasterEgg(code.value)) return;
    event.preventDefault();
    const body = new URLSearchParams({ code: code.value });
    code.value = '';
    world.temper = 'mellow';
    world.things = [];
    main.className = 'mellow';
    const portrait = document.createElement('div');
    portrait.className = 'portrait';
    main.replaceChildren(main.querySelector('h1')!, portrait);
    startSceneMedia();
    resize();
    void fetch('/auth/invite', { method: 'POST', body }).catch(() => undefined);
  });
}

function openLink() {
  if (location.pathname !== '/auth/invite' || !location.hash) return;
  const value = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  const field = document.querySelector<HTMLInputElement>('input[name=code]');
  if (!field?.form) return;
  field.value = value;
  field.form.submit();
}
addEventListener('hashchange', openLink);
openLink();
let palettes = createPalettes(dark.matches);
let scale = 1;
let frame = 0;
let drawnAt = 0;

function draw() {
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, world.width, world.height);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const thing of world.things) drawThing(ctx, thing, palettes[thing.depth]!, world);
  if (world.temper === 'mellow') {
    const box = main.querySelector('.portrait')!.getBoundingClientRect();
    const hero = { ...world.things[0]!, x: box.x + box.width / 2, y: box.y + box.height * .6, angle: 0, size: box.width * .94 };
    drawThing(ctx, { ...hero, kind: 'emmaInBin' }, palettes.at(-1)!, world);
    for (const side of [-1, 1]) drawThing(ctx, {
      ...hero, kind: 'box', order: -1, x: hero.x + side * box.width * .4, y: hero.y + box.width * .22,
      size: box.width * .27, angle: side * .5 + world.time,
    }, palettes.at(-1)!, world);
  }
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
  advance(world, world.temper === 'mellow' ? seconds * .2 : seconds);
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
new ResizeObserver(resize).observe(main);

resize();
canvas.classList.add('ready');
run();
