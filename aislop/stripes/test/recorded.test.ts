/** The recording of the real cradle and scanner, against the simulator and against image mode of the page. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Photo } from '../src/imager/photo.js';
import { hex } from '../src/protocol/bytes.js';
import { In, Out, SnapiScanner } from '../src/protocol/snapi.js';
import type { HidLink, Picture, Scan } from '../src/protocol/types.js';
import { simulatedLinks, simulator } from '../src/sim/index.js';
import { BARCODE_IN_VIEW, BY_HOST, CRADLE, MODES, PULLS, SAME_MODE, SCAN, SILENT, VIDEO } from './recorded.js';

const sim = simulator();
const bytes = (text: string) => Uint8Array.from(text.match(/../g) ?? [], byte => parseInt(byte, 16));
const lines = (recording: string) => recording.trim().split('\n').map(line => {
  const [at, way, data = ''] = line.split(' ');
  return { at: Number(at), way: way!, data };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return new Proxy({}, { get: (_, key) => key === 'getImageData' ? () => ({ data: new Uint8ClampedArray(4) }) : () => {}, set: () => true });
    }
    async convertToBlob() { return new Blob([new Uint8Array(20000).fill(0xff, 0, 1).fill(0xd8, 1, 2)]); }
  });
});
afterEach(() => {
  sim.asleep(false);
  sim.personality = 'cradle';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Sends the simulator what the real cradle was sent, and gives back what came, without the length and the counter of pictures. */
async function replay(recording: string): Promise<string[]> {
  const { hid, bulk } = simulatedLinks();
  const came: string[] = [];
  hid.onReport((id, data) => {
    came.push(`in ${hex(Uint8Array.of(id, ...data))}`);
    if (id !== In.status) void hid.send(Out.ack, Uint8Array.of(id, 1, 0));
  });
  for (const endpoint of [2, 3]) void (async () => {
    for (;;) {
      const data = await bulk.read(endpoint);
      if (data.length === 32) came.push(`bulk ${hex(data.subarray(4, 10))}`);
    }
  })().catch(() => {});
  let now = 0;
  for (const { at, way, data } of lines(recording)) {
    await vi.advanceTimersByTimeAsync(at - now);
    now = at;
    if (way === 'pull' || way === 'free') sim.hold(way === 'pull');
    if (way !== 'out') continue;
    const [id, ...rest] = bytes(data);
    await hid.send(id!, Uint8Array.from({ length: hid.outputSize(id!)! }, (_, index) => rest[index] ?? 0));
  }
  await vi.advanceTimersByTimeAsync(200);
  await hid.close();
  await bulk.close();
  return came;
}

const expected = (recording: string) => lines(recording).flatMap(({ way, data }) =>
  way === 'in' ? [`in ${data}`] : way === 'bulk' && !data.startsWith('+') ? [`bulk ${data.slice(8, 20)}`] : []);

test.each([['modes', MODES], ['the same mode again', SAME_MODE], ['a pull by report', BY_HOST], ['a barcode in view', BARCODE_IN_VIEW], ['five pulls', PULLS], ['video', VIDEO]])('the simulator answers like the real cradle and scanner: %s', async (_, recording) => {
  expect(await replay(recording)).toEqual(expected(recording));
});

test('asleep, the simulator answers like the cradle alone', async () => {
  sim.asleep(true);
  expect(await replay(SILENT)).toEqual(expected(SILENT));
});

test('the simulated cradle answers for itself, in the same bytes where nothing of its identity is in them', async () => {
  const same = ['0d4000060006200004b0', '0d40000600060200008a'];
  const all = lines(CRADLE);
  const answered = same.flatMap(request => {
    const from = all.findIndex(line => line.data === request);
    return all.slice(from + 1).filter((line, index, rest) => rest.slice(0, index + 1).every(one => one.way === 'in')).map(line => `in ${line.data}`);
  });
  const came = await replay(all.filter(line => same.includes(line.data)).map(({ at, way, data }) => `${at} ${way} ${data}`).join('\n'));
  expect(came.map(line => line.replace(/^(in 27.*?)(00)+$/, '$1'))).toEqual(answered.map(line => line.replace(/^(in 27.*?)(00)+$/, '$1')));
});

/** The page's side: the reports come when they came, whatever the page does. */
function playback() {
  const sent: string[] = [];
  let report: Parameters<HidLink['onReport']>[0] = () => {};
  const queue: Uint8Array[] = [];
  let reader: ((data: Uint8Array) => void) | undefined;
  const give = (data: Uint8Array) => {
    if (reader) reader(data);
    else queue.push(data);
    reader = undefined;
  };
  const scanner = new SnapiScanner({
    name: 'recorded', vendorId: 0x05e0, productId: 0x1900, simulated: true, outputSize: () => undefined,
    send: async (id, data) => {
      if (id === Out.ack) return;
      sent.push(hex(Uint8Array.of(id, ...data)));
      // The recording has no answer to what it was not sent.
      if (id !== Out.mode || data[0] === 0) report(In.status, Uint8Array.of(id, 1, 0));
    },
    feature: async () => new Uint8Array(),
    onReport: listener => { report = listener; return () => {}; },
    onClose: () => () => {},
    close: async () => {},
  });
  scanner.attachPictures({
    read: endpoint => new Promise(resolve => {
      if (endpoint !== 2) return;
      const next = queue.shift();
      if (next) resolve(next);
      else reader = resolve;
    }),
    close: async () => {},
  });
  return { scanner, sent, async play(recording: string) {
    let now = 0;
    let first = false;
    for (const { at, way, data } of lines(recording)) {
      await vi.advanceTimersByTimeAsync(at - now);
      now = at;
      if (way === 'in') report(bytes(data)[0]!, bytes(data).subarray(1));
      if (way !== 'bulk') continue;
      const head = !data.startsWith('+');
      const part = head ? bytes(data) : new Uint8Array(Number(data));
      if (first) part.set([0xff, 0xd8]);
      first = head;
      give(part);
    }
  } };
}

test('with the recorded reports the page keeps five pictures and has image mode set again after each', async () => {
  const { scanner, sent, play } = playback();
  const pictures: Picture[] = [];
  scanner.on('picture', picture => pictures.push(picture));
  scanner.on('fault', error => expect.unreachable(error.message));
  const photo = new Photo(scanner, { behindCradle: () => true });
  void photo.enter();
  await vi.advanceTimersByTimeAsync(0);
  await play(PULLS.slice(0, PULLS.indexOf('\n', PULLS.lastIndexOf(' in 2411'))));
  expect(pictures.map(({ mode, format, data }) => [mode, format, data.length])).toEqual([21575, 18900, 18995, 19066, 19130].map(length => ['image', 'jpeg', length]));
  expect(sent).toEqual(['0300', ...new Array(6).fill('0301')]);
  expect(photo.snapshot()).toMatchObject({ on: true, ready: true, receiving: undefined });
  await photo.leave();
  expect(sent.slice(7)).toEqual(['0300', '0a00', '0200']);
});

test('the recorded barcode is read', async () => {
  const { scanner, play } = playback();
  const scans: Scan[] = [];
  scanner.on('scan', scan => scans.push(scan));
  await play(SCAN);
  expect(scans).toMatchObject([{ codeType: 8, text: '012345678905' }]);
});
