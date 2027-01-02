import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Photo, settlePhoto } from '../src/imager/photo.js';
import { Refused, Silent } from '../src/protocol/types.js';
import { fake } from './fake-scanner.js';

const store = new Map<string, string>();
const marked = () => store.has('stripes.photo.simulated');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  store.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const TAKE = ['mode image', 'trigger 1'];
const AGAIN = ['trigger 0', 'aim 0', 'mode video'];
const BACK = ['trigger 0', 'aim 0', 'mode barcode'];

async function entered(options: Parameters<typeof fake>[1] = { notices: true }, values?: Record<number, number>) {
  const one = fake(values, options);
  const notes: string[] = [];
  const photo = new Photo(one.scanner, { note: line => notes.push(line) });
  const way = await photo.enter();
  const before = one.calls.splice(0);
  return { ...one, photo, notes, way, before };
}

test('it waits in video mode, or in image mode with the aim on where there is no video', async () => {
  const video = await entered();
  expect([video.way, video.before]).toEqual(['video', ['mode video']]);
  expect(marked()).toBe(true);
  await video.photo.leave();
  expect(video.calls).toEqual(BACK);
  expect(marked()).toBe(false);

  const image = await entered({ refuse: ['video'] }, { 300: 0 });
  expect([image.way, image.before]).toEqual(['image', ['mode image', 'set 300=1', 'aim 1']]);
  await image.photo.leave();
  expect(image.calls).toEqual([...BACK, 'set 300=0']);
});

test('a scanner without picture modes is put back and refuses', async () => {
  const { scanner, calls } = fake({}, { refuse: ['image', 'video'] });
  const photo = new Photo(scanner);
  await expect(photo.enter()).rejects.toThrow('does not support');
  expect(calls).toEqual(BACK);
  expect([photo.active, marked()]).toEqual([false, false]);
});

test('a scanner that does not answer is given up, and the next connection tries again', async () => {
  const { scanner } = fake();
  scanner.mode = scanner.trigger = scanner.aim = () => Promise.reject(new Silent('report'));
  const photo = new Photo(scanner);
  await expect(photo.enter()).rejects.toThrow(Silent);
  await pass();
  expect([photo.active, marked()]).toEqual([false, true]);
});

test('a hold aims, and letting go takes one picture', async () => {
  const { photo, calls, notes, picture, notice } = await entered();
  for (let frame = 0; frame < 3; frame++) {
    picture('video');
    await pass(100);
  }
  expect(calls).toEqual(['aim 1']);
  expect(photo.holding).toBe(true);
  notice('barcode-mode');
  await pass(5000);
  expect(calls).toEqual(['aim 1', ...TAKE]);
  expect(photo.taking).toBe(true);
  picture('image');
  await pass();
  expect(calls).toEqual(['aim 1', ...TAKE, ...AGAIN]);
  expect(photo.snapshot()).toMatchObject({ way: 'video', aiming: false, taking: false });
  expect(notes).toEqual([
    'Photo mode: on, picture at the release', 'Photo pull 1: held by hand', 'Photo pull 1: let go, seen by notice 10, after 300 ms and 3 frames',
    'Photo pull 1: jpeg, 4 bytes, by the picture interface, 5000 ms after the release',
  ]);
});

test('a short pull works the same way, also when its notice overtakes its only frame', async () => {
  const { calls, picture, notice } = await entered();
  picture('video');
  notice('barcode-mode');
  await pass();
  picture('image');
  await pass();
  expect(calls).toEqual(['aim 1', ...TAKE, ...AGAIN]);

  calls.length = 0;
  notice('barcode-mode');
  await pass(200);
  expect(calls).toEqual([]);
  picture('video');
  await pass();
  picture('image');
  await pass();
  expect(calls).toEqual([...TAKE, 'trigger 0', 'mode video']);
});

test('without notices the end of the frames is the release', async () => {
  const { calls, picture } = await entered({});
  picture('video');
  await pass(599);
  expect(calls).toEqual(['aim 1']);
  await pass(1);
  expect(calls).toEqual(['aim 1', ...TAKE]);
  picture('image');
  await pass();
  expect(calls).toEqual(['aim 1', ...TAKE, ...AGAIN]);
});

test('the button on the page holds the trigger, and letting go takes one picture', async () => {
  const { photo, calls, picture, notice } = await entered();
  await photo.hold();
  picture('video');
  expect(calls).toEqual(['aim 1', 'trigger 1']);
  void photo.letGo(true);
  notice('barcode-mode');
  await pass();
  expect(calls).toEqual(['aim 1', 'trigger 1', 'trigger 0', ...TAKE]);
  picture('image');
  await pass();
  expect(calls).toEqual(['aim 1', 'trigger 1', 'trigger 0', ...TAKE, ...AGAIN]);
});

test.each([false, true])('a cancelled hold takes no picture, whatever still comes of it; notices: %s', async notices => {
  const { photo, calls, picture, notice } = await entered({ notices });
  await photo.hold();
  picture('video');
  const cancelled = photo.letGo(false);
  picture('video');
  if (notices) notice('barcode-mode');
  await cancelled;
  picture('video');
  await pass(3000);
  expect(calls).toEqual(['aim 1', 'trigger 1', ...AGAIN]);
});

test('a pull right after a cancelled hold leaves the scanner in photo mode', async () => {
  const { photo, calls, picture, notice } = await entered();
  await photo.hold();
  await photo.letGo(false);
  calls.length = 0;
  picture('video');
  notice('barcode-mode');
  await pass(3000);
  expect(calls).toEqual(['mode video']);
});

test('letting go at once waits for the commands of the hold', async () => {
  const { photo, calls, picture } = await entered();
  void photo.hold();
  void photo.letGo(true);
  await pass();
  picture('image');
  await pass();
  expect(calls).toEqual(['aim 1', 'trigger 1', 'trigger 0', ...TAKE, ...AGAIN]);
});

test('holds and releases while a picture is on its way change nothing', async () => {
  const { photo, events, calls, picture, notice } = await entered();
  picture('video');
  notice('barcode-mode');
  await pass();
  events.emit('receiving', { mode: 'image', got: 40, of: 100 });
  expect(photo.snapshot().receiving).toEqual({ got: 40, of: 100 });
  picture('video');
  notice('barcode-mode');
  await photo.hold();
  await photo.letGo(true);
  await pass(7000);
  events.emit('receiving', { mode: 'image', got: 80, of: 100 });
  await pass(7000);
  expect(calls).toEqual(['aim 1', ...TAKE]);
  picture('image');
  await pass();
  expect(calls).toEqual(['aim 1', ...TAKE, ...AGAIN]);
  expect(photo.snapshot().receiving).toBeUndefined();
});

test.each(['hand', 'page'])('leaving while it is held by the %s takes no picture', async by => {
  const { photo, calls, picture, notice } = await entered();
  if (by === 'page') await photo.hold();
  picture('video');
  await pass();
  calls.length = 0;
  const left = photo.leave();
  void photo.letGo(true);
  notice('barcode-mode');
  await left;
  await pass(60_000);
  expect(calls).toEqual(BACK);
});

test('leaving while it is being entered puts the scanner back', async () => {
  const { scanner, calls } = fake();
  const photo = new Photo(scanner);
  const entering = photo.enter();
  await photo.leave();
  expect(await entering).toBeUndefined();
  expect(calls).toEqual(['mode video', ...BACK]);
  expect(photo.active).toBe(false);
});

test('a connection that ends while it is held sends nothing, and the next one puts the scanner right', async () => {
  const { photo, calls, events, picture } = await entered();
  await photo.hold();
  picture('video');
  calls.length = 0;
  events.emit('close', undefined);
  void photo.letGo(true);
  await pass(60_000);
  expect([photo.active, calls, marked()]).toEqual([false, [], true]);
  const next = fake();
  await settlePhoto(next.scanner);
  expect(next.calls).toEqual(['mode barcode', 'trigger 0', 'aim 0']);
  await settlePhoto(next.scanner);
  expect(next.calls).toHaveLength(3);
});

test('the next connection also puts the setting back', async () => {
  const { events } = await entered({ refuse: ['video'] }, { 300: 0 });
  events.emit('close', undefined);
  const next = fake({ 300: 1 });
  await settlePhoto(next.scanner);
  expect(next.calls).toEqual(['mode barcode', 'trigger 0', 'aim 0', 'set 300=0']);
});

test('a scanner that refuses or stays silent is not put right for ever', async () => {
  const refusing = await entered();
  refusing.scanner.trigger = () => Promise.reject(new Refused(0x0a, 3));
  await refusing.photo.leave();
  expect(marked()).toBe(false);

  const { events } = await entered();
  events.emit('close', undefined);
  const silent = fake();
  let asked = 0;
  silent.scanner.mode = async () => { asked++; throw new Silent('report'); };
  for (let connection = 0; connection < 3; connection++) await expect(settlePhoto(silent.scanner)).rejects.toThrow(Silent);
  await settlePhoto(silent.scanner);
  expect([asked, silent.calls, marked()]).toEqual([3, [], false]);
});

test('a real scanner is not put right for a simulated one', async () => {
  const { scanner, calls } = fake();
  await entered();
  await settlePhoto(Object.assign(scanner, { simulated: false }));
  expect(calls).toEqual([]);
});

test('without video the scanner takes the picture at the pull and is made ready for the next', async () => {
  const { events, calls, picture, notice } = await entered({ refuse: ['video'], notices: true });
  picture('image');
  await pass();
  expect(calls).toEqual(['mode image']);
  notice('barcode-mode');
  await pass(3000);
  expect(calls.splice(0)).toEqual(['mode image', 'mode image']);

  notice('barcode-mode');
  events.emit('receiving', { mode: 'image', got: 1, of: 2 });
  await pass(5000);
  expect(calls).toEqual([]);
  picture('image');
  await pass(3000);
  expect(calls.splice(0)).toEqual(['mode image']);

  // The notice of this pull came first, so the next one is about the next pull.
  notice('barcode-mode');
  await pass(1000);
  expect(calls).toEqual([]);
  picture('image');
  await pass();
  expect(calls).toEqual(['mode image']);
});

test('without video the button takes the picture when it is let go, also past the time limit', async () => {
  const { photo, calls, picture, notice } = await entered({ refuse: ['video'], notices: true });
  await photo.hold();
  await photo.letGo(false);
  expect(calls).toEqual([]);
  for (const late of ['before', 'while', 'never']) {
    if (late === 'before') {
      notice('barcode-mode');
      await pass(500);
    }
    await photo.hold();
    if (late === 'while') notice('barcode-mode');
    void photo.letGo(true);
    await pass(3000);
    expect(calls).toEqual(TAKE);
    picture('image');
    await pass();
    notice('barcode-mode');
    await pass(3000);
    expect(calls.splice(0)).toEqual([...TAKE, 'trigger 0', 'mode image', 'mode image']);
  }
  expect(photo.active).toBe(true);
});

test('a scanner that leaves the trigger to the hand stays in photo mode', async () => {
  const { photo, scanner, calls, picture } = await entered({ refuse: ['video'] });
  scanner.trigger = () => Promise.reject(new Refused(0xe4, 4));
  await photo.letGo(true);
  await pass(10_000);
  expect(photo.snapshot()).toMatchObject({ way: 'image', taking: false, message: 'This scanner takes pictures only with its own trigger' });
  picture('image');
  await pass();
  expect(calls).toEqual(['mode image', 'mode image']);
  expect(photo.snapshot().message).toBeUndefined();
});

test('a picture that comes as a scan counts', async () => {
  const { events, calls, picture, notice } = await entered();
  picture('video');
  notice('barcode-mode');
  await pass();
  events.emit('scan', { at: 1, codeType: 105, codeName: 'Signature', data: Uint8Array.of(1, 8, 0, 0, 0, 2, 0xff, 0xd8), text: '' });
  await pass();
  expect(calls).toEqual(['aim 1', ...TAKE, ...AGAIN]);
});

test('a scanner that does not stay in the mode is put back twice and then given up', async () => {
  const { photo, calls, notice } = await entered();
  for (const times of [1, 2]) {
    notice('barcode-mode');
    await pass(500);
    expect(calls).toEqual(new Array(times).fill('mode video'));
  }
  calls.length = 0;
  notice('barcode-mode');
  await pass(500);
  expect(photo.snapshot()).toMatchObject({ way: undefined, message: 'The scanner keeps leaving photo mode' });
  expect(calls).toEqual(BACK);
});

test('pulls too short for a frame do not end photo mode', async () => {
  const { photo, calls, notice } = await entered();
  for (let pull = 0; pull < 5; pull++) {
    await pass(1000);
    notice('barcode-mode');
  }
  await pass(1000);
  expect(photo.active).toBe(true);
  expect(calls).toEqual(new Array(5).fill('mode video'));
});

test('without notices the mode is set again ahead of its time limit', async () => {
  const { calls } = await entered({ refuse: ['video'] });
  await pass(55_000);
  expect(calls).toEqual(['mode image', 'mode image']);
});

test('without a picture photo mode ends and says so', async () => {
  const { photo, calls, picture, notice } = await entered();
  picture('video');
  notice('barcode-mode');
  await pass(8000);
  expect(photo.snapshot()).toMatchObject({ way: undefined, message: 'No picture arrived' });
  expect(calls).toEqual(['aim 1', ...TAKE, ...BACK]);
});
