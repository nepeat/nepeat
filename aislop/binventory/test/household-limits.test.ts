import { createCanvas } from '@napi-rs/canvas';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { barcodes } from '../src/server/assistant-photos.js';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { limitAssistantUploads, limitAttachments, limitCalls, limitReaderUploads } from '../src/server/limit-calls.js';
import { createScriptRunner, MAX_TRIALS, ScriptQueueFull, type ScriptOutcome } from '../src/server/script-runner.js';
import { MAX_SCRIPTS } from '../src/shared/scripts.js';
import { SERVER, startApp } from './helpers.js';

it.each([
  ['photos and receipts', limitReaderUploads, 2],
  ['attachments', limitAttachments, 4],
  ['assistant uploads', limitAssistantUploads, 2],
] as const)('keeps places for %s open in another household', async (_, limit, count) => {
  const finish = Promise.withResolvers<void>();
  const app = new Hono().post('/', limit, async (c) => {
    if (c.req.query('wait')) await finish.promise;
    return c.body(null, 204);
  });
  const upload = (wait = false) => app.request(wait ? '/?wait=1' : '/', { method: 'POST', headers: { 'content-length': '100000' } });
  const pending = Array.from({ length: count }, () => upload(true));
  try {
    expect((await upload()).status).toBe(503);
    expect((await inHousehold(2, () => upload())).status).toBe(204);
  } finally {
    finish.resolve();
    await Promise.all(pending);
  }
  expect((await upload()).status).toBe(204);
});

it('counts a reader’s pending and hourly calls in the home where they started', async () => {
  const limited = limitCalls({ perHour: 1, busy: 'busy', tooMany: 'hour' });
  const finish = Promise.withResolvers<void>();
  const first = limited(1, () => finish.promise);
  const read = () => limited(1, async () => 'done');
  await expect(read()).rejects.toMatchObject({ message: 'busy' });
  expect(await inHousehold(2, read)).toBe('done');
  finish.resolve();
  await first;
  await expect(read()).rejects.toMatchObject({ message: 'hour' });
});

it('can scan a barcode in each home but not two at once in the same home', async () => {
  const jpeg = await createCanvas(120, 80).encode('jpeg');
  const scan = () => barcodes({ body: new Blob([new Uint8Array(jpeg)]).stream(), size: jpeg.length }, { upload: 'photo' });
  const first = scan();
  await expect(scan()).rejects.toMatchObject({ status: 503 });
  expect(await Promise.all([first, inHousehold(2, scan)])).toEqual([[], []]);
});

it('admits scripts from a second household while the first queue is full', async () => {
  const runner = createScriptRunner();
  const run = () => runner.run({ source: 'return 42', codes: [] });
  try {
    const line = Promise.all(Array.from({ length: MAX_SCRIPTS + MAX_TRIALS }, run));
    await expect(run()).rejects.toBeInstanceOf(ScriptQueueFull);
    expect(await inHousehold(2, run)).toEqual({ ok: true, value: 42 });
    await line;
  } finally {
    await runner.close();
  }
});

it.skipIf(!SERVER)('lets one person try scripts in both homes at once', async () => {
  const app = await startApp();
  const finish = Promise.withResolvers<ScriptOutcome>();
  const run = vi.spyOn(app.runner, 'run').mockReturnValueOnce(finish.promise);
  const trial = (home: number) => app.request('/api/scripts/try', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-binventory-household': String(home) },
    body: JSON.stringify({ source: 'return null', sample: 'SN:0012345' }),
  });
  const second = await startHousehold(app.db, 'Elm', 1);
  const first = trial(1);
  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect((await trial(1)).status).toBe(429);
    expect((await trial(second)).status).toBe(200);
  } finally {
    finish.resolve({ ok: true, value: null });
    await first;
    await app.close();
  }
});
