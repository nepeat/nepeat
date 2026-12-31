import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { SIGNED_OUT, SOCKET_PATH, type PrintJob, type PrintOverview } from '../src/shared/printing.js';
import { labelCommands, readStatus } from '../src/shared/tspl.js';
import type { Thing } from '../src/shared/types.js';
import { NOTHING, SERVER, startApp, type TestApp } from './helpers.js';
import { connectComputer, labelFor, queue500More, readJobs, startPod, type Pod } from './printing.js';

const MINUTE = 60_000;

let app: TestApp;
let other: TestApp['db'];
let first: Pod;
let second: Pod;
let bin: Thing;

beforeEach(async () => {
  app = await startApp();
  other = SERVER ? app.connect() : app.db;
  first = await startPod(app);
  second = await startPod(app, { db: other });
  bin = await app.add({ type: 'bin', name: 'Cables' });
});
afterEach(async () => {
  await Promise.all([first.stop(), second.stop()]);
  if (SERVER) await other.close();
  await app.close();
});

const sendLabel = async (input = labelFor(bin.id)) => {
  const response = await app.send('POST', '/api/print/jobs', input);
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: number }).id;
};
const answer = (answer: string, { id, attempt }: PrintJob) =>
  app.send('POST', '/api/print/answers', { answer, jobs: [{ id, attempt }] });
const only = async () => {
  const jobs = await readJobs(app);
  expect(jobs).toHaveLength(1);
  return jobs[0]!;
};
const computers = async () => (await app.get<PrintOverview>('/api/print')).computers;
const soon = <T>(read: () => T) => expect.poll(read, { timeout: 5_000 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

describe('sending a label', () => {
  it('drops the picture on cancel, stop or manual confirmation, keeping the finished jobs', async () => {
    const stopped = labelFor(bin.id);
    await sendLabel(stopped);
    await app.send('POST', '/api/print/answers', { answer: 'stop', requests: [stopped.request] });
    const cancelled = await sendLabel();
    await app.send('POST', '/api/print/answers', { answer: 'cancel', jobs: [{ id: cancelled, attempt: 1 }] });
    const confirmed = await sendLabel();
    await app.db.run("UPDATE print_jobs SET state = 'unclear' WHERE id = ?", confirmed);
    await app.send('POST', '/api/print/answers', { answer: 'printed', jobs: [{ id: confirmed, attempt: 1 }] });
    expect((await readJobs(app)).map((job) => job.state)).toEqual(['printed', 'cancelled', 'cancelled']);
    expect(await app.db.all('SELECT length(picture) AS bytes FROM print_jobs')).toEqual([{ bytes: 0 }, { bytes: 0 }, { bytes: 0 }]);
  });

  it('admits just one last label and accepts the same request again when full', async () => {
    const request = labelFor(bin.id, 42);
    const id = await sendLabel(request);
    await queue500More(app, id);
    await app.db.run("UPDATE print_jobs SET state = 'cancelled' WHERE request IN ('batch-1', 'batch-2')");
    await app.db.run('UPDATE print_jobs SET asked_at = 1');
    const send = () => app.send('POST', '/api/print/jobs', labelFor(bin.id));
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await results.find((r) => r.status === 409)!.json()).toMatchObject({ error: expect.stringContaining('Print or cancel') });
    expect(await sendLabel(request)).toBe(id);
    expect(await app.db.first("SELECT count(*) AS n FROM print_jobs WHERE state = 'waiting'")).toEqual({ n: 500 });
    expect(await app.db.first('SELECT state, asked_at FROM print_jobs WHERE id = ?', id)).toEqual({ state: 'waiting', asked_at: 1 });
    expect((await app.send('POST', '/api/print/answers', { answer: 'cancel', jobs: [{ id, attempt: 1 }] })).ok).toBe(true);
    expect((await send()).status).toBe(201);
  });

  it('does not put Pole on a code-only or paired label', async () => {
    const consumable = await app.add({ type: 'consumable', name: 'Fuses', parent: bin.id });
    for (const label of [labelFor(bin.id, 42), { ...labelFor(bin.id), consumable: consumable.id }]) {
      expect((await app.send('POST', '/api/print/jobs', { ...label, pole: true })).status).toBe(400);
    }
    expect(await readJobs(app)).toEqual([]);
  });

  it('keeps the job until a computer is ready, also when it is on another server', async () => {
    const id = await sendLabel();
    expect(await only()).toMatchObject({ id, state: 'waiting', isOld: false, thing: { code: bin.code, name: 'Cables' } });
    expect(await computers()).toEqual([]);

    const laptop = await connectComputer(app, second);
    await soon(() => laptop.jobs().length).toBe(1);
    expect(laptop.jobs()[0]).toMatchObject({ job: id, attempt: 1, code: bin.code, length: 75 });
    expect(await only()).toMatchObject({ state: 'printing', computer: 'Laptop' });
    expect(await computers()).toEqual([{ name: 'Laptop', problem: null }]);

    laptop.send({ type: 'result', job: id, attempt: 1, outcome: 'printed', problem: null });
    await soon(() => laptop.received).toContainEqual({ type: 'saved', job: id, attempt: 1 });
    expect((await only()).state).toBe('printed');
    expect(await app.db.first('SELECT length(picture) AS bytes FROM print_jobs')).toEqual({ bytes: 0 });
  });

  it('makes one job when the same request comes twice', async () => {
    const label = labelFor(bin.id);
    expect(await sendLabel(label)).toBe(await sendLabel(label));
    await only();
  });

  it('offers only direct pairs, checks them at send time and keeps a sent pair after a move', async () => {
    const inside = await app.add({ type: 'bin', name: 'Inner box', parent: bin.id });
    const item = await app.add({ type: 'consumable', name: 'Fuses', parent: inside.id, quantity: 4 });
    const asset = await app.add({ name: 'Tester', parent: inside.id });
    const place = await app.add({ type: 'location', name: 'Garage' });
    const [, level] = await (await app.send('POST', '/api/shelves', { tiers: 1 })).json() as [Thing, Thing];
    for (const { id } of [place, level]) await app.add({ type: 'consumable', name: 'Tape', parent: id });
    expect(await app.get('/api/print/pairs')).toMatchObject([{ bin: { id: inside.id }, consumable: { id: item.id } }]);
    const paired = { ...labelFor(inside.id), consumable: item.id };
    for (const wrong of [{ thing: bin.id }, { consumable: asset.id }]) {
      expect((await app.send('POST', '/api/print/jobs', { ...paired, ...wrong })).status).toBe(409);
    }
    expect((await app.send('POST', '/api/print/jobs', { ...labelFor(inside.id, 42), consumable: item.id })).status).toBe(400);
    const id = await sendLabel(paired);
    expect((await app.move(item.id, bin.id)).ok).toBe(true);
    expect(await sendLabel(paired)).toBe(id);
    expect((await app.send('POST', '/api/print/jobs', { ...labelFor(inside.id), consumable: item.id })).status).toBe(409);
    expect(await only()).toMatchObject({ thing: { id: inside.id }, consumable: { id: item.id } });
  });

  it('holds a moved pair and gives the next valid pair to the computer', async () => {
    const otherBin = await app.add({ type: 'bin', name: 'Parts' });
    const moved = await app.add({ type: 'consumable', name: 'Fuses', parent: bin.id });
    const kept = await app.add({ type: 'consumable', name: 'Clips', parent: bin.id, quantity: 3 });
    const firstId = await sendLabel({ ...labelFor(bin.id), consumable: moved.id });
    const nextId = await sendLabel({ ...labelFor(bin.id), consumable: kept.id });
    expect((await app.move(moved.id, otherBin.id)).ok).toBe(true);
    await app.act(kept.id, 'pick', { take: 1 });

    const laptop = await connectComputer(app, second);
    await soon(() => laptop.jobs().length).toBe(1);
    expect(laptop.jobs().map(({ job }) => job)).toEqual([nextId]);
    expect(await readJobs(app)).toMatchObject([
      { id: nextId, state: 'printing' },
      { id: firstId, state: 'failed', problem: expect.stringContaining('no longer in this bin') },
    ]);
  });

  it('stops only the original waiting attempts of the requests that were sent', async () => {
    const original = labelFor(bin.id);
    const pending = labelFor(bin.id);
    const retry = await sendLabel(original);
    await app.db.run('UPDATE print_jobs SET asked_at = asked_at - ?', 11 * MINUTE);
    await answer('print', await only());
    const stopped = await sendLabel(pending);
    const other = await sendLabel();
    const response = await app.send('POST', '/api/print/answers', {
      answer: 'stop',
      requests: [original.request, pending.request, labelFor(bin.id).request],
    });
    expect(response.status).toBe(200);
    expect(await readJobs(app)).toMatchObject([
      { id: other, state: 'waiting' },
      { id: stopped, state: 'cancelled' },
      { id: retry, state: 'waiting', attempt: 2 },
    ]);
  });

  it('refuses a picture of another size and a thing that does not exist', async () => {
    const wrong = { ...labelFor(bin.id, 100), length: 75 };
    expect((await app.send('POST', '/api/print/jobs', wrong)).status).toBe(400);
    expect((await app.send('POST', '/api/print/jobs', labelFor(NOTHING))).status).toBe(404);
    expect(await readJobs(app)).toEqual([]);
  });
});

describe('a job', () => {
  it('distinguishes a silent printer tab from a disconnected computer and accepts another working computer', async () => {
    const printer = async () => (await app.get<PrintOverview>('/api/print')).printers[0];
    const laptop = await connectComputer(app, first);
    await soon(printer).toMatchObject({ online: true, problem: null });
    await app.db.run('UPDATE print_computers SET last_seen_at = last_seen_at - ?', 50_000);
    expect(await printer()).toMatchObject({ online: false, problem: 'The printer tab is not responding' });
    expect(await computers()).toEqual([]);
    await app.db.run('UPDATE print_computers SET last_seen_at = last_seen_at - ?', MINUTE);
    expect(await printer()).toMatchObject({ online: false, problem: 'No computer is ready to print' });
    laptop.send({ type: 'status', problem: 'There is no ribbon' });
    await soon(printer).toMatchObject({ online: true, problem: 'There is no ribbon' });
    await connectComputer(app, second);
    await soon(printer).toMatchObject({ online: true, problem: null });
    expect(await computers()).toHaveLength(2);
  });

  it('goes to one computer only', async () => {
    const laptops = await Promise.all([first, second, first, second].map((pod) => connectComputer(app, pod)));
    for (let round = 0; round < 4; round++) await sendLabel();
    await soon(() => laptops.flatMap((laptop) => laptop.jobs()).length).toBe(4);
    await settle();
    const given = laptops.flatMap((laptop) => laptop.jobs());
    expect(new Set(given.map((message) => message.type === 'job' && message.job)).size).toBe(4);
    expect(laptops.map((laptop) => laptop.jobs().length)).toEqual([1, 1, 1, 1]);
  });

  it('waits while the printer has a fault, and the sender sees the fault', async () => {
    const laptop = await connectComputer(app, first, { problem: 'There is no ribbon' });
    await sendLabel();
    await settle();
    expect([laptop.jobs().length, (await only()).state]).toEqual([0, 'waiting']);
    expect(await computers()).toEqual([{ name: 'Laptop', problem: 'There is no ribbon' }]);
    laptop.send({ type: 'status', problem: null });
    await soon(() => laptop.jobs().length).toBe(1);
  });

  it('waits again when the computer gives it back', async () => {
    const laptop = await connectComputer(app, first);
    const job = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'returned', problem: 'The print head is open' });
    await soon(async () => (await only()).state).toBe('waiting');
    await settle();
    expect(laptop.jobs()).toHaveLength(1);
    laptop.send({ type: 'status', problem: null });
    await soon(() => laptop.jobs().length).toBe(2);
  });

  it('needs a confirmation after ten minutes without a computer', async () => {
    await sendLabel();
    await app.db.run('UPDATE print_jobs SET asked_at = asked_at - ?', 11 * MINUTE);
    const laptop = await connectComputer(app, first);
    await settle();
    const old = await only();
    expect([laptop.jobs().length, old.state, old.isOld]).toEqual([0, 'waiting', true]);
    await answer('print', old);
    await soon(() => laptop.jobs().length).toBe(1);
  });

  it('does not repeat an unclear job when a second confirmation of an old label arrives late', async () => {
    const job = await sendLabel();
    await app.db.run('UPDATE print_jobs SET asked_at = asked_at - ?', 11 * MINUTE);
    const old = await only();
    await answer('print', old);
    const laptop = await connectComputer(app, first);
    await soon(() => laptop.jobs().length).toBe(1);
    const { attempt } = laptop.jobs()[0]!;
    laptop.send({ type: 'result', job, attempt, outcome: 'unclear', problem: 'Lost contact' });
    await soon(async () => (await only()).state).toBe('unclear');
    expect(await app.db.first('SELECT picture FROM print_jobs')).toEqual({ picture: labelFor(bin.id).picture });
    await answer('print', old);
    expect(await only()).toMatchObject({ state: 'unclear', attempt });
  });

  it('does not turn a delayed Cancel or Stop into an answer about an unclear label', async () => {
    const label = labelFor(bin.id);
    const id = await sendLabel(label);
    const waiting = await only();
    const laptop = await connectComputer(app, first);
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.send({ type: 'result', job: id, attempt: 1, outcome: 'unclear', problem: 'Lost contact' });
    await soon(async () => (await only()).state).toBe('unclear');
    const cancel = (state: string) =>
      app.send('POST', '/api/print/answers', { answer: 'cancel', jobs: [{ id, attempt: 1, state }] });
    await cancel(waiting.state);
    await answer('cancel', waiting);
    await app.send('POST', '/api/print/answers', { answer: 'stop', requests: [label.request] });
    expect(await only()).toMatchObject({ state: 'unclear', attempt: 1 });
    expect((await computers())[0]!.problem).toBe(`It waits for a decision about ${bin.code}`);
    await cancel('unclear');
    expect((await only()).state).toBe('cancelled');
    expect((await computers())[0]!.problem).toBeNull();
  });

  it('keeps the oldest waiting job visible after 500 newer jobs were cancelled', async () => {
    const id = await sendLabel(labelFor(bin.id, 42));
    await queue500More(app, id);
    const { jobs: shown, moreWaiting } = await app.get<PrintOverview>('/api/print');
    expect(shown).toHaveLength(500);
    expect(moreWaiting).toEqual([{ id, attempt: 1, isOld: false }]);
    const jobs = shown.map(({ id, attempt }) => ({ id, attempt }));
    const response = await app.send('POST', '/api/print/answers', { answer: 'cancel', jobs });
    expect(response.status).toBe(200);
    const waiting = (await readJobs(app)).filter(({ state }) => state === 'waiting');
    expect(waiting).toMatchObject([{ id, attempt: 1 }]);
    await answer('cancel', waiting[0]!);
    const laptop = await connectComputer(app, first);
    const next = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    expect(laptop.jobs()[0]!.job).toBe(next);
  });

  it('keeps the decision that blocks a printer visible behind a large batch', async () => {
    const job = await sendLabel(labelFor(bin.id, 42));
    const laptop = await connectComputer(app, first);
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'unclear', problem: 'Lost contact' });
    await soon(async () => (await only()).state).toBe('unclear');
    await queue500More(app, job);
    const shown = await readJobs(app);
    expect(shown).toHaveLength(500);
    expect(shown.at(-1)).toMatchObject({ id: job, state: 'unclear' });
  });

  it('does not get old while the labels before it are printed', async () => {
    const jobs = [await sendLabel(), await sendLabel()];
    await app.db.run('UPDATE print_jobs SET asked_at = asked_at - ?', 9 * MINUTE);
    const laptop = await connectComputer(app, first);
    await soon(() => laptop.jobs().length).toBe(1);
    await app.db.run("UPDATE print_jobs SET asked_at = asked_at - ? WHERE state = 'waiting'", 9 * MINUTE);
    laptop.send({ type: 'result', job: jobs[0]!, attempt: 1, outcome: 'printed', problem: null });
    await soon(() => laptop.jobs().length).toBe(2);
  });
});

describe('a connection that breaks while a label is printed', () => {
  it('does not matter when the same page comes back with the result', async () => {
    const laptop = await connectComputer(app, first);
    const job = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.socket.terminate();
    const { computer, page } = laptop;
    const again = await connectComputer(app, second, { computer, page, holding: [{ job, attempt: 1 }] });
    await settle();
    expect([(await only()).state, again.jobs().length]).toEqual(['printing', 0]);
    again.send({ type: 'result', job, attempt: 1, outcome: 'printed', problem: null });
    await soon(async () => (await only()).state).toBe('printed');
  });

  it('gives the job again when it never reached the page', async () => {
    const laptop = await connectComputer(app, first);
    await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.socket.terminate();
    const { computer, page } = laptop;
    const again = await connectComputer(app, second, { computer, page });
    await soon(() => again.jobs().length).toBe(1);
  });

  it('ignores what still arrives through the connection before', async () => {
    const laptop = await connectComputer(app, first);
    const job = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    const returned = { type: 'result', job, attempt: 1, outcome: 'returned', problem: 'The printer is busy' } as const;
    const { computer, page } = laptop;
    const again = await connectComputer(app, second, { computer, page, holding: [{ job, attempt: 1 }] });
    again.send(returned);
    again.send({ type: 'status', problem: null });
    await soon(() => again.jobs().length).toBe(1);

    laptop.send(returned);
    expect(await laptop.closed).toBe(4002);
    expect(laptop.received).not.toContainEqual({ type: 'saved', job, attempt: 1 });
    expect((await only()).state).toBe('printing');
  });

  it('gives a job back that was taken while the connection closed', async () => {
    const laptop = await connectComputer(app, first, { problem: 'There is no ribbon' });
    await sendLabel();
    await soon(computers).toHaveLength(1);
    const [held, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const busy = app.db.transaction(() => {
      held.resolve();
      return released.promise;
    });
    await held.promise;
    laptop.send({ type: 'status', problem: null });
    await new Promise((resolve) => setTimeout(resolve, 300));
    laptop.socket.terminate();
    await soon(() => first.sockets.clients.size).toBe(0);
    released.resolve();
    await busy;
    await soon(computers).toEqual([]);
    expect(await only()).toMatchObject({ state: 'waiting', attempt: 1 });
  });

  it('makes the job unclear when the page was closed, and a person decides', async () => {
    const laptop = await connectComputer(app, first);
    await sendLabel();
    await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.socket.terminate();
    const reloaded = await connectComputer(app, second, { computer: laptop.computer });
    await soon(async () => (await readJobs(app)).map(({ state }) => state)).toEqual(['waiting', 'unclear']);
    await settle();
    expect(reloaded.jobs()).toEqual([]);
    expect((await computers())[0]!.problem).toBe(`It waits for a decision about ${bin.code}`);

    const unclear = (await readJobs(app))[1]!;
    await answer('print', unclear);
    await answer('print', unclear);
    await soon(() => reloaded.jobs().length).toBe(1);
    expect(reloaded.jobs()[0]).toMatchObject({ job: unclear.id, attempt: 2 });
  });

  it('does not call the printer ready while its computer waits for a decision', async () => {
    const laptop = await connectComputer(app, first);
    const job = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    const printer = async () => (await app.get<PrintOverview>('/api/print')).printers[0];
    expect(await printer()).toMatchObject({ online: true, problem: null });
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'unclear', problem: 'The connection broke' });
    laptop.send({ type: 'status', problem: null });
    await soon(async () => (await only()).state).toBe('unclear');
    expect(await printer()).toMatchObject({ online: true, problem: `It waits for a decision about ${bin.code}` });
    await answer('printed', await only());
    expect(await printer()).toMatchObject({ problem: null });
  });

  it('makes the job unclear when the computer stays away, and still takes a late result', async () => {
    const laptop = await connectComputer(app, first);
    const job = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    await app.db.run('UPDATE print_computers SET last_seen_at = last_seen_at - ?', 2 * MINUTE);
    expect(await only()).toMatchObject({ state: 'unclear', problem: 'The computer went away while it was printing' });
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'printed', problem: null });
    await soon(async () => (await only()).state).toBe('printed');
  });

  it('ignores a late result after someone asked for the label again', async () => {
    const laptop = await connectComputer(app, first);
    const job = await sendLabel();
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'unclear', problem: 'The printer was disconnected' });
    await soon(async () => (await only()).state).toBe('unclear');
    await answer('print', await only());
    laptop.send({ type: 'status', problem: null });
    await soon(() => laptop.jobs().length).toBe(2);
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'printed', problem: null });
    await settle();
    expect(await only()).toMatchObject({ state: 'printing', attempt: 2 });
  });
});

describe('the WebSocket', () => {
  const statusOf = (pod: Pod, headers: Record<string, string>) =>
    new Promise<number | string>((resolve) => {
      const socket = new WebSocket(pod.address.replace('http', 'ws') + SOCKET_PATH, { headers });
      socket.on('open', () => resolve('open'));
      socket.on('unexpected-response', (_, response) => resolve(response.statusCode!));
      socket.on('error', () => undefined);
    });

  it('opens only for signed-in pages of the app itself', async () => {
    const { cookie } = await connectComputer(app, first);
    expect(await statusOf(first, { cookie, origin: first.address })).toBe('open');
    expect(await statusOf(first, { cookie, origin: 'https://evil.example.com' })).toBe(403);
    expect(await statusOf(first, { cookie })).toBe(403);
    expect(await statusOf(first, { origin: first.address })).toBe(401);
    expect((await fetch(first.address + SOCKET_PATH, { headers: { cookie } })).status).toBe(426);
  });

  it('closes after signing out', async () => {
    const laptop = await connectComputer(app, first);
    await app.db.run('DELETE FROM sessions');
    laptop.send({ type: 'status', problem: null });
    expect(await laptop.closed).toBe(SIGNED_OUT);
  });

  it('does not hold up a server that stops', async () => {
    const laptop = await connectComputer(app, first);
    await soon(computers).toHaveLength(1);
    const started = performance.now();
    await first.stop();
    expect(await laptop.closed).toBe(1012);
    expect(performance.now() - started).toBeLessThan(1000);
    await soon(computers).toEqual([]);
  });
});

describe('TSPL2', () => {
  it('puts the picture between the size and the print command', () => {
    const picture = new Uint8Array(30_000).fill(0xaa);
    const commands = Buffer.from(labelCommands(75, picture));
    const start = commands.indexOf('BITMAP 29,5,50,595,0,') + 'BITMAP 29,5,50,595,0,'.length;
    expect(commands.subarray(0, start).toString()).toContain('SIZE 54.8 mm,75 mm\r\nGAP 0 mm,0 mm\r\n');
    expect(commands.subarray(0, start).toString()).toContain('SET REPRINT OFF\r\n');
    expect(commands.subarray(start, start + 595 * 50).equals(picture.subarray(0, 595 * 50))).toBe(true);
    expect(commands.subarray(start + 595 * 50).toString()).toBe('\r\nPRINT 1,1\r\n');
  });

  it('takes black at the first row and the sides of the picture on over the edges of the tape', () => {
    const picture = new Uint8Array(12_000).fill(0xff).fill(0, 0, 42 * 50);
    picture[100 * 50] = 0x7f;
    picture[201 * 50 - 1] = 0xfe;
    const commands = Buffer.from(labelCommands(30, picture)).toString('latin1');
    expect(commands).toContain('CLS\r\nBAR 29,0,400,5\r\nBAR 21,0,8,47\r\nBAR 21,105,8,1\r\nBAR 429,0,8,47\r\nBAR 429,205,8,1\r\nBITMAP 29,5,50,235,0,');
    expect(Buffer.from(labelCommands(30, picture.fill(0xff))).toString('latin1')).not.toContain('BAR');
  });

  it('names every fault in a status byte', () => {
    expect(readStatus(0x00)).toEqual({ isPrinting: false, problem: null });
    expect(readStatus(0x20)).toEqual({ isPrinting: true, problem: null });
    expect(readStatus(0x01).problem).toBe('The print head is open');
    expect(readStatus(0x0c).problem).toBe('There is no label tape and there is no ribbon');
    expect(readStatus(0x80).problem).toBe('The printer reports an error, look at its screen');
  });
});
