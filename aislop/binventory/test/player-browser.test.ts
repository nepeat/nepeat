import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContextOptions, Page } from 'playwright-core';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';
import { checkEasterEgg } from '../src/shared/invite-code.js';
import { openChromium, serveBrowserApp } from './browser-app.js';

const SIZES = [
  { width: 382, height: 580 },
  { width: 669, height: 867 },
  { width: 951, height: 585 },
  { width: 1104, height: 800 },
  { width: 1440, height: 900 },
];
const PLAYER = 'https://www.youtube-nocookie.com/';
const AFTER_A_TAP = '--autoplay-policy=document-user-activation-required';
/** What an iPhone does: a tap on the page does not count for a frame from another site. */
const AFTER_A_TAP_ON_THE_PLAYER = '--autoplay-policy=user-gesture-required';

/**
 * Stands in for the player. It says whether the browser lets it play a sound. A tap anywhere on it starts it too, and
 * pauses it while it plays silently.
 */
const standIn = (lateStatus: boolean) => `<!doctype html><style>html, body { height: 100%; margin: 0; background: #000; color: #fff }</style><p>waiting</p><script>
  const sound = new Uint8Array(8044).fill(128);
  sound.set(new TextEncoder().encode('RIFF....WAVEfmt '));
  const header = new DataView(sound.buffer);
  for (const [at, value] of [[4, 8036], [16, 16], [24, 8000], [28, 8000], [40, 8000]]) header.setUint32(at, value, true);
  for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) header.setUint16(at, value, true);
  sound.set(new TextEncoder().encode('data'), 36);
  const video = document.createElement('video');
  video.src = URL.createObjectURL(new Blob([sound], { type: 'audio/wav' }));
  const options = new URLSearchParams(location.search);
  video.loop = true;
  video.muted = options.get('mute') === '1';
  const say = (text) => { document.querySelector('p').textContent = text; };
  let listener;
  let state = -1;
  const tell = () => {
    if (${lateStatus} && video.muted) return;
    listener?.source.postMessage(JSON.stringify({ event: 'infoDelivery', info: { playerState: state, muted: video.muted } }), listener.origin);
  };
  const start = () => video.play().then(() => { state = 1; say(video.muted ? 'silent' : 'playing'); }, (error) => say(error.name)).then(tell);
  addEventListener('message', (event) => {
    const { event: kind, func } = JSON.parse(event.data);
    if (kind === 'listening') listener = event;
    if (func === 'unMute') video.muted = false;
    if (func === 'playVideo') start();
    else tell();
  });
  video.addEventListener('pause', () => { state = 2; say('paused'); tell(); });
  if (options.get('autoplay') === '1') start();
  addEventListener('click', () => (video.muted && !video.paused ? video.pause() : start()));
</script>`;

let app: Awaited<ReturnType<typeof serveBrowserApp>>;
let page: Page;
let asked: { url: string; referrer: string | undefined }[];
let problems: string[];

beforeEach(async () => {
  app = await serveBrowserApp(inject('site'), { splash: inject('splash') });
  [asked, problems] = [[], []];
});
afterEach(async () => {
  await page?.context().close();
  await app?.close();
});

async function open(policy: string, options: BrowserContextOptions = {}, isBlocked = false, path = '/', lateStatus = false) {
  await app.running.db.run('DELETE FROM sessions');
  const browser = await openChromium([policy]);
  page = await (await browser.newContext({ baseURL: app.address, viewport: SIZES[0]!, ...options })).newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => message.text().includes('Content Security Policy') && problems.push(message.text()));
  await page.route(`${PLAYER}**`, (route) => {
    asked.push({ url: route.request().url(), referrer: route.request().headers()['referer'] });
    return isBlocked ? route.abort() : route.fulfill({ contentType: 'text/html', body: standIn(lateStatus) });
  });
  await page.goto(path);
}

const answer = () => {
  for (let guess = 0; guess < 1_000_000; guess++) {
    const code = String(guess).padStart(6, '0');
    if (checkEasterEgg(code)) return code;
  }
  throw new Error('No answer');
};
async function find(send: 'tap' | 'enter' = 'tap') {
  await page.getByText('Have an invite code?').click();
  const field = page.getByLabel('Invite code', { exact: true });
  await field.fill(answer());
  if (send === 'enter') await field.press('Enter');
  else await page.getByRole('button', { name: 'Check code' }).click();
  await page.locator('iframe').waitFor();
}
const says = (text: string) => page.frameLocator('iframe').getByText(text, { exact: true }).waitFor();
const tapPlayer = async () => {
  const { x, y, width, height } = (await page.locator('iframe').boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
};

it.each(['tap', 'enter'] as const)('starts with sound from the %s that sends the code, and asks for nothing before', async (send) => {
  await open(AFTER_A_TAP);
  const pages = await page.evaluate('history.length');
  expect(asked).toEqual([]);
  await find(send);
  await says('playing');
  expect(asked).toEqual([{ url: expect.any(String), referrer: `${app.address}/` }]);
  const url = new URL(asked[0]!.url);
  const [, video] = /^\/embed\/([\w-]{11})$/.exec(url.pathname)!;
  expect(Object.fromEntries(url.searchParams)).toEqual({
    autoplay: '1', controls: '0', disablekb: '1', playsinline: '1', loop: '1', playlist: video,
    rel: '0', enablejsapi: '1', origin: app.address,
  });
  const files = readdirSync(inject('splash')).filter((name) => /\.(js|html)$/.test(name));
  expect(files.length).toBeGreaterThan(1);
  for (const name of files) {
    const text = readFileSync(join(inject('splash'), name), 'utf8');
    for (const secret of [video!, answer()]) expect(text).not.toContain(secret);
  }
  expect(await page.evaluate('history.length')).toBe(pages);
  expect(problems).toEqual([]);
});

const tries = async () =>
  (await app.running.db.first<{ attempts: number }>('SELECT attempts FROM invalid_invite_codes WHERE code = ?', answer()))?.attempts;

it.each(['page', 'player'] as const)('takes the code of a link like a typed one, with the first tap on the %s', async (place) => {
  await open(AFTER_A_TAP, {}, false, `/auth/invite#${answer()}`);
  await says('silent');
  expect(new URL(asked[0]!.url).searchParams.get('mute')).toBe('1');
  expect(page.url()).toBe(`${app.address}/auth/invite`);
  if (place === 'player') await tapPlayer();
  else await page.mouse.click(5, 570);
  await says('playing');
  await expect.poll(async () => (await player()).isFree).toBe(true);
  await expect.poll(tries).toBe(1);
  expect(problems).toEqual([]);
});

it('turns the sound on with a tap before the player reports muted playback', async () => {
  await open(AFTER_A_TAP, {}, false, `/auth/invite#${answer()}`, true);
  await says('silent');
  await tapPlayer();
  await says('playing');
  await expect.poll(async () => (await player()).isFree).toBe(true);
  expect(problems).toEqual([]);
});

it('counts a link once each time it is opened, and not for a reload or going back', async () => {
  const link = `/auth/invite#${answer()}`;
  const seesField = () => page.getByLabel('Invite code', { exact: true }).waitFor();
  await open(AFTER_A_TAP, {}, false, link);
  await says('silent');
  await expect.poll(tries).toBe(1);
  await page.reload();
  await seesField();
  await page.goto('/about');
  await page.goBack();
  await seesField();
  expect(asked).toHaveLength(1);
  expect(await tries()).toBe(1);
  for (const [opened, address] of [[2, link.replace(/...$/, ' $&')], [3, link]] as const) {
    await page.goto(address);
    await expect.poll(() => asked.length).toBe(opened);
    await says('silent');
    await expect.poll(tries).toBe(opened);
  }
  expect(problems).toEqual([]);
});

it('starts with one tap on the player where the browser refuses', async () => {
  await open(AFTER_A_TAP_ON_THE_PLAYER);
  await find();
  await says('NotAllowedError');
  await tapPlayer();
  await says('playing');
  expect(problems).toEqual([]);
});

it('waits for a tap with reduced motion', async () => {
  await open(AFTER_A_TAP, { reducedMotion: 'reduce' });
  await find();
  await says('waiting');
  expect(new URL(asked[0]!.url).searchParams.get('autoplay')).toBe('0');
  await tapPlayer();
  await says('playing');
});

/** Where the player is, with its tilt, and whether anything lies on it. */
const player = () => page.evaluate(`(() => {
  const frame = document.querySelector('iframe');
  const { x, y, width, height } = frame.getBoundingClientRect();
  const isFree = [0.1, 0.5, 0.9].every((across) => [0.1, 0.5, 0.9].every((down) =>
    document.elementFromPoint(x + width * across, y + height * down) === frame));
  return { x, y, width, height, isFree, page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight] };
})()`) as Promise<{ x: number; y: number; width: number; height: number; isFree: boolean; page: number[] }>;

it('is small, in full view and uncovered at every size', async () => {
  await open(AFTER_A_TAP);
  await find();
  await says('playing');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect.poll(async () => (await player()).page).toEqual([size.width, size.height]);
    await page.mouse.move(size.width * 0.3, size.height * 0.9, { steps: 5 });
    await page.mouse.move(size.width * 0.7, size.height * 0.4, { steps: 15 });
    const box = await player();
    expect(box.isFree).toBe(true);
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(200);
    expect(box.width * box.height).toBeLessThan(size.width * size.height * 0.3);
    expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
  }
});

it('stays in one place until it plays, and while the pointer is on it', async () => {
  await open(AFTER_A_TAP_ON_THE_PLAYER);
  await find();
  await says('NotAllowedError');
  const moved = async (milliseconds: number) => {
    const before = await player();
    await page.waitForTimeout(milliseconds);
    const after = await player();
    return Math.hypot(after.x - before.x, after.y - before.y);
  };
  expect(await moved(1000)).toBe(0);
  await tapPlayer();
  await says('playing');
  await expect.poll(() => moved(500)).toBeGreaterThan(1);
  await page.mouse.move(2, 2);
  await tapPlayer();
  await page.waitForTimeout(1500);
  expect(await moved(1000)).toBeLessThan(1);
  await page.mouse.move(2, 2);
  await expect.poll(() => moved(500)).toBeGreaterThan(1);
});

it('leaves the cats alone when the video cannot be loaded', async () => {
  await open(AFTER_A_TAP, {}, true);
  await find();
  await expect.poll(() => asked.length).toBe(1);
  const picture = () => page.evaluate(`document.querySelector('canvas').toDataURL()`);
  const before = await picture();
  await expect.poll(picture).not.toBe(before);
  expect(problems).toEqual([]);
});
