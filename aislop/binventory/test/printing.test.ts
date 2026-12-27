import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { SIGNED_OUT, SOCKET_PATH, type PrintJob, type PrintOverview } from '../src/shared/printing.js';
import { labelCommands, readStatus } from '../src/shared/tspl.js';
import type { Thing } from '../src/shared/types.js';
import { NOTHING, SERVER, startApp, type TestApp } from './helpers.js';
import { connectComputer, labelFor, readJobs, startPod, type Pod } from './printing.js';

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
  });

  it('makes one job when the same request comes twice', async () => {
    const label = labelFor(bin.id);
    expect(await sendLabel(label)).toBe(await sendLabel(label));
    await only();
  });

  it('refuses a picture of another size and a thing that does not exist', async () => {
    const wrong = { ...labelFor(bin.id, 100), length: 75 };
    expect((await app.send('POST', '/api/print/jobs', wrong)).status).toBe(400);
    expect((await app.send('POST', '/api/print/jobs', labelFor(NOTHING))).status).toBe(404);
    expect(await readJobs(app)).toEqual([]);
  });
});

describe('a job', () => {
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
    await answer('print', old);
    expect(await only()).toMatchObject({ state: 'unclear', attempt });
  });

  it('keeps the decision that blocks a printer visible behind a large batch', async () => {
    const job = await sendLabel(labelFor(bin.id, 42));
    const laptop = await connectComputer(app, first);
    await soon(() => laptop.jobs().length).toBe(1);
    laptop.send({ type: 'result', job, attempt: 1, outcome: 'unclear', problem: 'Lost contact' });
    await soon(async () => (await only()).state).toBe('unclear');
    await app.db.run(
      `WITH RECURSIVE batch(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM batch WHERE n < 500)
       INSERT INTO print_jobs (request, thing_id, length, picture, sent_by, created_at, asked_at, changed_at)
       SELECT 'batch-' || n, thing_id, length, picture, sent_by, created_at, asked_at, changed_at
       FROM batch CROSS JOIN print_jobs WHERE id = ?`,
      job,
    );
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
    const start = commands.indexOf('BITMAP 3,0,50,600,0,') + 'BITMAP 3,0,50,600,0,'.length;
    expect(commands.subarray(0, start).toString()).toContain('SIZE 50.8 mm,75 mm\r\nGAP 0 mm,0 mm\r\n');
    expect(commands.subarray(0, start).toString()).toContain('SET REPRINT OFF\r\n');
    expect(commands.subarray(start, start + picture.length).equals(picture)).toBe(true);
    expect(commands.subarray(start + picture.length).toString()).toBe('\r\nPRINT 1,1\r\n');
  });

  it('names every fault in a status byte', () => {
    expect(readStatus(0x00)).toEqual({ isPrinting: false, problem: null });
    expect(readStatus(0x20)).toEqual({ isPrinting: true, problem: null });
    expect(readStatus(0x01).problem).toBe('The print head is open');
    expect(readStatus(0x0c).problem).toBe('There is no label tape and there is no ribbon');
    expect(readStatus(0x80).problem).toBe('The printer reports an error, look at its screen');
  });
});
