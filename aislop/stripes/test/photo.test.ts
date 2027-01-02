import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Photo } from '../src/imager/photo.js';
import { Refused, Silent } from '../src/protocol/types.js';
import { fake } from './fake-scanner.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const SET = ['mode barcode', 'mode image'];
const BACK = ['mode barcode', 'trigger 0', 'aim 0'];

/** `behind`: a cradle tells of the mode, and the test says when the scanner does. */
async function entered({ behind = false, notices = true } = {}) {
  const one = fake({}, { notices });
  const notes: string[] = [];
  const photo = new Photo(one.scanner, { behindCradle: () => behind, note: line => notes.push(line) });
  await photo.enter();
  const before = one.calls.splice(0);
  return { ...one, photo, notes, before };
}

test('each time the scanner leaves image mode it is set again', async () => {
  const { photo, calls, before, picture, notice } = await entered();
  expect(before).toEqual(SET);
  expect(photo.snapshot()).toMatchObject({ on: true, ready: true });
  for (let pull = 0; pull < 3; pull++) {
    await pass(700);
    picture('image');
    notice('barcode-mode');
    await pass();
  }
  expect(calls.splice(0)).toEqual(['mode image', 'mode image', 'mode image']);
  // Its time limit passes unheard.
  await pass(32_000);
  expect(calls.splice(0)).toEqual(SET);
  await photo.leave();
  expect(calls).toEqual(BACK);
  expect(photo.snapshot()).toMatchObject({ on: false, ready: false });
  notice('barcode-mode');
  await pass(60_000);
  expect(calls).toEqual(BACK);
});

test('behind a cradle it is ready when the scanner has answered too, and is asked again until then', async () => {
  const { photo, calls, notice } = await entered({ behind: true });
  expect(photo.snapshot()).toMatchObject({ on: true, ready: false });
  await pass(2600);
  expect(calls.splice(0)).toEqual(SET);
  notice('image-mode');
  expect(photo.snapshot().ready).toBe(true);
  await pass(30_000);
  expect(calls).toEqual([]);

  // Both tell of the end, and the page has answered the first before the second comes.
  notice('barcode-mode');
  notice('barcode-mode');
  await pass();
  notice('barcode-mode');
  await pass();
  expect(calls).toEqual(['mode image']);
});

test('a barcode that is read shows that the scanner has not heard of image mode', async () => {
  const { calls, events } = await entered({ behind: true });
  events.emit('scan', { at: 1, codeType: 3, codeName: 'Code 128', data: new Uint8Array(1), text: 'A' });
  await pass();
  expect(calls).toEqual(SET);
});

test('the button on the page takes one picture, and waits for as long as it arrives', async () => {
  const { photo, calls, events, picture } = await entered();
  void photo.take();
  void photo.take();
  await pass(7000);
  expect(calls).toEqual(['trigger 1']);
  events.emit('receiving', { mode: 'image', got: 40, of: 100 });
  expect(photo.snapshot()).toMatchObject({ taking: true, receiving: { got: 40, of: 100 } });
  await pass(7000);
  picture('image');
  await pass();
  expect(calls).toEqual(['trigger 1', 'trigger 0']);
  expect(photo.snapshot()).toMatchObject({ taking: false, receiving: undefined, message: undefined });
});

test('no picture, and a trigger that is left to the hand, are said and leave image mode on', async () => {
  const { photo, scanner, calls, picture } = await entered();
  void photo.take();
  await pass(8000);
  expect(photo.snapshot()).toMatchObject({ on: true, taking: false, message: 'No picture arrived' });
  expect(calls).toEqual(['trigger 1', 'trigger 0']);
  scanner.trigger = () => Promise.reject(new Refused(0xe4, 4));
  await photo.take();
  expect(photo.snapshot()).toMatchObject({ on: true, taking: false, message: 'This scanner takes pictures only with its own trigger' });
  picture('image');
  expect(photo.snapshot().message).toBeUndefined();
});

test('a scanner without image mode, or one that does not answer, is put back', async () => {
  const refusing = fake({}, { refuse: ['image', 'video'] });
  const photo = new Photo(refusing.scanner);
  await expect(photo.enter()).rejects.toThrow('does not support');
  expect([photo.active, refusing.calls]).toEqual([false, ['mode barcode', ...BACK]]);

  const { photo: later, scanner, notice } = await entered();
  scanner.mode = () => Promise.reject(new Silent('report'));
  await pass(700);
  notice('barcode-mode');
  await pass();
  expect(later.snapshot()).toMatchObject({ on: false, message: 'The scanner did not answer (report)' });
});

test('leaving while it is being entered, or while a picture is on its way, sends nothing after barcode mode', async () => {
  const { scanner, calls } = fake({}, { notices: true });
  const photo = new Photo(scanner);
  const entering = photo.enter();
  await photo.leave();
  await entering;
  await pass(60_000);
  expect(calls.slice(-3)).toEqual(BACK);
  expect(photo.active).toBe(false);

  const other = await entered();
  void other.photo.take();
  await pass();
  await other.photo.leave();
  await pass(60_000);
  expect(other.calls).toEqual(['trigger 1', ...BACK]);
});

test('a scanner that leaves image mode at once is not asked again at once', async () => {
  const { calls, notice } = await entered();
  notice('barcode-mode');
  notice('barcode-mode');
  await pass(1999);
  expect(calls).toEqual([]);
  await pass(1);
  expect(calls).toEqual(SET);
});

test('a picture that stops on its way is given up, also without the button on the page', async () => {
  const { photo, events } = await entered();
  events.emit('receiving', { mode: 'image', got: 40, of: 100 });
  await pass(8000);
  expect(photo.snapshot()).toMatchObject({ on: true, receiving: undefined });
});

test('a connection that ends sends nothing more', async () => {
  const { photo, calls, events } = await entered({ behind: true });
  events.emit('close', undefined);
  await pass(60_000);
  expect([photo.active, calls]).toEqual([false, []]);
});
