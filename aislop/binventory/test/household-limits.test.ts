import { createCanvas } from '@napi-rs/canvas';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { barcodes } from '../src/server/assistant-photos.js';
import { inHousehold, startHousehold } from '../src/server/households.js';
import { inTurn, limitAssistantUploads, limitAttachments, limitCalls, limitReaderUploads, limitStrangers } from '../src/server/limit-calls.js';
import { createScriptRunner, MAX_TRIALS, ScriptQueueFull, type ScriptOutcome } from '../src/server/script-runner.js';
import { MAX_SCRIPTS, readFindings } from '../src/shared/scripts.js';
import { SERVER, startApp } from './helpers.js';

it('counts an assistant upload until its work finishes, even after the caller leaves', async () => {
  const finish = Promise.withResolvers<void>();
  const controller = new AbortController();
  const app = new Hono().post('/', limitAssistantUploads, async (c) => {
    if (c.req.query('wait')) await finish.promise;
    return c.body(null, 204);
  });
  const upload = (wait = false) => app.request(wait ? '/?wait=1' : '/', {
    method: 'POST', headers: { 'content-length': '100000' }, signal: controller.signal,
  });
  const pending = [upload(true), upload(true)];
  try {
    controller.abort();
    expect((await app.request('/', { method: 'POST' })).status).toBe(503);
  } finally {
    finish.resolve();
    await Promise.all(pending);
  }
  expect((await app.request('/', { method: 'POST' })).status).toBe(204);
});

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

it('answers two requests of a household at a time with a hundred in line, while others go on', async () => {
  const finish = Promise.withResolvers<void>();
  const started: number[] = [];
  const ask = (id: number) => inHousehold(2, () => inTurn(async () => {
    started.push(id);
    await finish.promise;
    if (id === 0) throw new Error('failed');
    return id;
  }));
  const line = Array.from({ length: 100 }, (_, id) => ask(id));
  const results = Promise.allSettled(line);
  await vi.waitFor(() => expect(started).toEqual([0, 1]));
  await expect(ask(100)).rejects.toMatchObject({ status: 503 });
  expect(await inHousehold(3, () => inTurn(async () => 'done'))).toBe('done');
  expect(await Promise.all(Array.from({ length: 200 }, () => inTurn(async () => 'done')))).toHaveLength(200);
  finish.resolve();
  expect((await results).filter(({ status }) => status === 'fulfilled')).toHaveLength(99);
  expect(started).toEqual(Array.from({ length: 100 }, (_, id) => id));
  expect(await ask(101)).toBe(101);
});

it('answers two people who are not signed in at a time, with a short line and a share for each address', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const limited = limitStrangers({ atOnce: 2, inLine: 3, perMinute: 4 });
    const finish = Promise.withResolvers<void>();
    const started: number[] = [];
    const ask = (id: number, address = `address ${id}`) => limited(address, async () => {
      started.push(id);
      await finish.promise;
      if (id === 0) throw new Error('failed');
      return { id };
    });
    const line = Promise.allSettled(Array.from({ length: 5 }, (_, id) => ask(id)));
    expect(started).toEqual([0, 1]);
    expect(await ask(5)).toBeNull();
    finish.resolve();
    expect((await line).map((answer) => answer.status === 'fulfilled' && answer.value)).toEqual([false, { id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(await ask(5)).toEqual({ id: 5 });
    for (let call = 0; call < 4; call++) expect(await ask(6, 'one address')).toEqual({ id: 6 });
    expect(await ask(6, 'one address')).toBeNull();
    expect(await ask(6, 'another')).toEqual({ id: 6 });
    vi.advanceTimersByTime(60_000);
    expect(await ask(6, 'one address')).toEqual({ id: 6 });
  } finally {
    vi.useRealTimers();
  }
});

it.skipIf(!SERVER)('answers others in the household while the end of some requests is still on its way', async () => {
  const app = await startApp();
  const home = { 'x-binventory-household': String(await startHousehold(app.db, 'Elm', 1)) };
  const rest = Promise.withResolvers<void>();
  const body = () => new ReadableStream<Uint8Array>({
    pull: async (parts) => {
      await rest.promise;
      parts.enqueue(Buffer.from('{"type":"bin","name":"Box"}'));
      parts.close();
    },
  });
  try {
    const slow = Array.from({ length: 8 }, () => app.request('/api/things', {
      method: 'POST', headers: { ...home, 'content-type': 'application/json', 'content-length': '27' }, body: body(), duplex: 'half',
    } as RequestInit));
    expect((await app.request('/api/overview', { headers: home })).status).toBe(200);
    rest.resolve();
    expect((await Promise.all(slow)).map(({ status }) => status)).toEqual(Array(8).fill(201));
  } finally {
    await app.close();
  }
});

it('stops reading what a script returned once it is too much', () => {
  let looks = 0;
  const text = Object.assign(Object.create(String.prototype) as string, { includes: () => ++looks < 0 });
  expect(() => readFindings({ identifier: Array.from({ length: 3_000 }, (_, n) => `N${n}`) }, [{ text, format: '' }])).toThrow('at most 20');
  expect(looks).toBe(20);
});

it.skipIf(!SERVER)('gives every household but the first a limit for things and for what is typed', async () => {
  const app = await startApp();
  try {
    const second = await startHousehold(app.db, 'Elm', 1);
    const fill = (rows: number) => app.db.transaction(async (tx) => {
      await tx.run('SET LOCAL session_replication_role = replica');
      await tx.run(
        "INSERT INTO things (id, code, type, name, portable, last_seen_at, created_at) SELECT new_thing_id(), 'ITM-' || n, 'asset', 'Screw', 1, 1, 1 FROM generate_series(1, ?) n", rows,
      );
    });
    const save = async (home: number, path: string, body: object, method = 'POST') => (await app.request(path, {
      method, headers: { 'content-type': 'application/json', 'x-binventory-household': String(home) }, body: JSON.stringify(body),
    })).status;
    const shelf = { name: 'Rack', tiers: 2 };
    await fill(5_000);
    await inHousehold(second, () => fill(4_998));
    expect(await save(second, '/api/shelves', shelf)).toBe(409);
    expect(await save(second, '/api/things', { type: 'bin', name: 'Box' })).toBe(201);
    expect(await save(second, '/api/things', { type: 'bin', name: 'Box' })).toBe(201);
    expect(await save(second, '/api/things', { type: 'bin', name: 'Box' })).toBe(409);
    expect(await save(1, '/api/shelves', shelf)).toBe(201);
    const { id } = (await inHousehold(second, () => app.db.first<{ id: string }>('SELECT id FROM things LIMIT 1')))!;
    expect(await save(second, `/api/things/${id}`, { name: 'Bolt' }, 'PATCH')).toBe(200);
    await inHousehold(second, async () => {
      await app.db.run('ALTER TABLE scripts ALTER COLUMN source SET STORAGE EXTERNAL');
      await app.db.run("INSERT INTO scripts (name, source, sample, enabled) SELECT 'Filler ' || n, repeat('x', 10000000), '', 0 FROM generate_series(1, 20) n");
    });
    expect(await save(second, `/api/things/${id}`, { name: 'Nut' }, 'PATCH')).toBe(409);
    expect((await app.request(`/api/things/${id}`, { headers: { 'x-binventory-household': String(second) } })).status).toBe(200);
  } finally {
    await app.close();
  }
}, 60_000);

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
