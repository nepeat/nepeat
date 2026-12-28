import { checkEasterEgg, cleanCode, codeIn } from '../shared/invite-code.js';
import '../client/standalone.js';
import { beforeLogin } from '../client/pairing.js';
import { advanceDaydream, resizeDaydream } from './daydream.js';
import { createPalettes, drawThing } from './drawing.js';
import { advance, createWorld, isCalm, resizeWorld, type Temper } from './motion.js';
import { createCover, createPlayer, watchPlayer } from './player.js';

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
beforeLogin();
const code = document.querySelector<HTMLInputElement>('#code');

let player: HTMLIFrameElement | undefined;
let palettes = createPalettes(dark.matches);
let scale = 1;
let frame = 0;
let drawnAt = 0;

/**
 * Has to run in the event that carries the answer. The video waits in one place until it plays, so that it can be tapped.
 * Before the first tap on a page, browsers start a video only without its sound.
 */
function startDaydream(answer: string, isTapped: boolean) {
  const startsMuted = !isTapped && !still.matches;
  const frame = createPlayer(answer, !still.matches, startsMuted);
  const cover = startsMuted ? createCover(frame) : undefined;
  const state = { isPlaying: false, isPointedAt: false };
  const hold = (change: Partial<typeof state>) => {
    Object.assign(state, change);
    world.player!.isHeld = !state.isPlaying || state.isPointedAt;
  };
  watchPlayer(frame, startsMuted, (isPlaying, isMuted) => {
    hold({ isPlaying });
    if (isPlaying && !isMuted) cover?.remove();
    else if (cover) cover.style.zIndex = isPlaying ? '1' : '';
  });
  // The page does not see the pointer while it is over the player. Holding still is for a mouse that came to the
  // player, not for one that the player came to.
  frame.addEventListener('pointerenter', ({ pointerType, clientX, clientY }) => {
    const hasMoved = pointer.x + pointer.y > 0 && Math.hypot(clientX - pointer.x, clientY - pointer.y) > 2;
    leave();
    hold({ isPointedAt: pointerType === 'mouse' && hasMoved });
  });
  frame.addEventListener('pointerleave', () => hold({ isPointedAt: false }));
  player = frame;
  world.temper = 'mellow';
  main.className = 'mellow';
  main.replaceChildren(main.querySelector('h1')!, ...(cover ? [cover] : []), frame);
  resize();
}

const read = (text: string) => cleanCode(codeIn(text, location.origin));

if (code?.form) {
  code.addEventListener('input', () => {
    const value = read(code.value);
    if (value !== code.value) code.value = value;
  });
  code.form.addEventListener('submit', (event) => {
    if (!checkEasterEgg(code.value)) return;
    event.preventDefault();
    const answer = code.value;
    const body = new URLSearchParams({ code: answer });
    code.value = '';
    // A link sends the form without its button.
    startDaydream(answer, event.submitter !== null);
    void fetch('/auth/invite', { method: 'POST', body, keepalive: true }).catch(() => undefined);
  });
}

/** Back opens this address again. The answer to a form cannot be shown again, and browsers say so instead. */
function openAgain() {
  if (location.pathname !== '/auth/invite') return;
  const offer = document.querySelector<HTMLInputElement>('input[type=hidden][name=code]');
  if (temper === 'sad') history.replaceState(null, '', location.href);
  if (offer) main.addEventListener('click', (event) => {
    if ((event.target as Element).closest('a:not([target]), button')) history.replaceState(null, '', `${location.pathname}#${offer.value}`);
  });
}

function decoded(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Sends the code of a link the way a typed one is sent. */
function openLink() {
  if (location.pathname !== '/auth/invite' || !location.hash) return;
  if (!code?.form?.isConnected) {
    // An open invitation has no field for another code. Its address is written again, so that a reload asks for the page
    // and does not send its form.
    history.replaceState(null, '', location.href);
    location.reload();
    return;
  }
  const value = decoded(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  code.value = read(value);
  code.form.requestSubmit();
}
addEventListener('hashchange', openLink);
openAgain();
openLink();

function draw() {
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, world.width, world.height);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const thing of world.things) drawThing(ctx, thing, palettes[thing.depth]!, world);
  if (player && world.player) {
    const { x, y, angle, width, height } = world.player;
    player.style.transform = `translate(${x - width / 2}px, ${y - height / 2}px) rotate(${angle}rad)`;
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
  if (player) advanceDaydream(world, seconds);
  else advance(world, seconds);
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
  if (player) {
    const title = main.querySelector('h1')!.getBoundingClientRect();
    resizeDaydream(world, width, height, {
      // Up to far above the page, because nothing fits between its edge and the title.
      x: title.x + title.width / 2, y: title.bottom - 500, angle: 0, width: title.width, height: 1000,
    });
    player.width = String(world.player!.width);
    player.height = String(world.player!.height);
  } else resizeWorld(world, width, height, centerOf());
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
