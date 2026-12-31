import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DaemonApi } from '../src/daemon/api.js';
import { setPrinterAddress } from '../src/server/printers.js';
import type { PrinterInput, PrinterTarget } from '../src/shared/printers.js';
import type { PrintOverview } from '../src/shared/printing.js';
import { zebraBytes } from '../src/shared/zpl.js';
import { startApp, type TestApp } from './helpers.js';
import { labelFor, queue500More } from './printing.js';

let app: TestApp;
const overview = () => app.get<PrintOverview>('/api/print');
const add = (input: PrinterInput) => app.send('POST', '/api/print/printers', input);
const zebra = (daemonId: number): PrinterInput => ({
  daemonId, kind: 'zebra', connection: 'network', name: 'Cart', dpi: 203, address: '192.0.2.55', serialNumber: 'TESTZEBRA001',
});
const picture = (dpi: 203 | 300 = 203) => Buffer.alloc(zebraBytes(dpi), 0xff).toString('base64');
const enqueue = (printerId: number, thing: string, request = randomUUID()) =>
  app.send('POST', '/api/print/jobs', { request, thing, printerId, length: 25, picture: picture() });

it.each([203, 300] as const)('redraws a tape job for a %i dpi Zebra and back without looking up the custom text', async (dpi) => {
  const target = await (await add({ ...zebra((await daemon(app, 'Desk')).id), dpi })).json() as PrinterTarget;
  const input = { custom: { heading: 'Library', text: 'Return books', qr: 'https://example.org' }, printerId: 1, length: 100, copies: 1 };
  const { digest } = await (await app.send('POST', '/api/print/fold', input)).json() as { digest: string };
  const key = randomUUID();
  const send = () => app.request('/api/print/batch', {
    method: 'POST', headers: { 'idempotency-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ ...input, digest }),
  });
  expect(await (await send()).json()).toEqual([1]);
  expect(await (await send()).json()).toEqual([1]);
  const change = (printerId: number, attempt: number) => app.send('POST', '/api/print/answers', {
    answer: 'print', printerId, jobs: [{ id: 1, state: 'waiting', attempt }],
  });
  expect((await change(target.id, 1)).ok).toBe(true);
  const row = await app.db.first<{ picture: string }>('SELECT picture FROM print_jobs');
  expect(Buffer.from(row!.picture, 'base64')).toHaveLength(zebraBytes(dpi));
  expect((await change(1, 2)).ok).toBe(true);
  expect((await overview()).jobs).toMatchObject([{ custom: input.custom, length: 30, printerId: 1 }]);
});

async function daemon(app: TestApp, name: string) {
  const response = await app.send('POST', '/api/print/daemons', { name });
  expect(response.status).toBe(200);
  const { id, key } = await response.json() as { id: number; key: string };
  const server = app.open();
  const send = (path: string, body: unknown, headers: Record<string, string> = {}) => server.request(`/api/daemon/${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-requested-with': 'XMLHttpRequest', ...headers }, body: JSON.stringify(body),
  });
  const api: DaemonApi = async <T>(path: string, body: unknown) => {
    const result = await send(path, body);
    if (!result.ok) throw new Error(`Daemon call ${path}: ${result.status}`);
    return result.json() as Promise<T>;
  };
  return { id, send, api };
}

beforeEach(async () => { app = await startApp(); });
afterEach(async () => app.close());

it('holds a depleted pair on every station claim but lets a bin label through', async () => {
  const home = await daemon(app, 'Office');
  await add({ daemonId: home.id, name: 'Tape', kind: 'signmaker', connection: 'usb', dpi: 203, serialNumber: null, address: null });
  const bin = await app.add({ type: 'bin', name: 'Pads' });
  const item = await app.add({ type: 'consumable', name: 'Foam', parent: bin.id, quantity: 1 });
  const paired = { ...labelFor(bin.id), consumable: item.id, printerId: 2 };
  expect((await app.send('POST', '/api/print/jobs', paired)).status).toBe(201);
  await app.act(item.id, 'pick', { take: 1 });
  const claim = () => home.api<{ job: { job: number } | null }>('status', {
    id: 2, address: null, serialNumber: null, dpi: 203, battery: null, problem: null, take: true,
  });
  expect((await claim()).job?.job ?? null).toBeNull();
  expect((await overview()).jobs).toMatchObject([
    { id: 1, state: 'failed', problem: expect.stringContaining('out of stock') },
  ]);
  expect((await app.send('POST', '/api/print/answers', {
    answer: 'print', jobs: [{ id: 1, attempt: 1, state: 'failed' }],
  })).ok).toBe(true);
  expect((await app.send('POST', '/api/print/jobs', { ...labelFor(bin.id), printerId: 2 })).status).toBe(201);
  expect((await claim()).job?.job).toBe(2);
  expect((await overview()).jobs).toMatchObject([{ state: 'printing' }, { state: 'failed', attempt: 2 }]);
});

it('keeps fold-over labels waiting for a capable station without blocking older lengths', async () => {
  const home = await daemon(app, 'Office');
  await add({ daemonId: home.id, name: 'Tape', kind: 'signmaker', connection: 'usb', dpi: 203, serialNumber: null, address: null });
  const bin = await app.add({ type: 'bin', name: 'Pads' });
  const queue = () => app.send('POST', '/api/print/jobs', { ...labelFor(bin.id), printerId: 2 });
  expect((await queue()).status).toBe(201);
  const bitmap = Buffer.alloc(12000, 255).toString('base64');
  await app.db.run('UPDATE print_jobs SET length = 30, picture = ? WHERE id = 1', bitmap);
  const status = { id: 2, address: null, serialNumber: null, dpi: 203, battery: null, problem: null, take: true };
  expect(await home.api('status', status)).toEqual({ job: null });
  expect((await overview()).printers[1]?.problem).toContain('Update the print station');
  expect((await queue()).status).toBe(201);
  const { job } = await home.api<{ job: { job: number; attempt: number; claim: string; length: number } }>('status', status);
  expect(job.length).toBe(75);
  await home.api('result', { id: 2, job: job.job, attempt: job.attempt, claim: job.claim, outcome: 'printed', problem: null });
  const updated = await home.send('status', status, { 'X-Binventory-Tape-Lengths': '100,75,42,30' });
  expect(await updated.json()).toMatchObject({ job: { job: 1, length: 30, attempt: 1, picture: bitmap } });
});

it('records the operator and station number for each change of access', async ({ onTestFinished }) => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const { id } = await daemon(app, 'Workroom');
  expect((await app.send('POST', '/api/print/daemons', { id, name: 'Workroom' })).ok).toBe(true);
  expect((await app.send('DELETE', `/api/print/daemons/${id}`)).ok).toBe(true);
  expect((await app.send('DELETE', `/api/print/daemons/${id}`)).ok).toBe(true);
  expect(log.mock.calls).toEqual([
    [`security event=station-key-created person=1 station=${id}`],
    [`security event=station-key-replaced person=1 station=${id}`],
    [`security event=station-revoked person=1 station=${id}`],
  ]);
});

it('keeps the label through a retry and drops its picture on confirmation from the station', async () => {
  const home = await daemon(app, 'Office');
  const target = zebra(home.id);
  await add(target);
  await enqueue(2, (await app.add({ name: 'Glue' })).id);
  const status = { id: 2, address: target.address, serialNumber: target.serialNumber, dpi: 203, battery: 86, problem: null, take: true };
  const finish = async (outcome: 'failed' | 'printed') => {
    const { job } = await home.api<{ job: { claim: string; job: number; attempt: number; picture: string } }>('status', status);
    expect(job.picture).toBe(picture());
    await home.api('result', { id: 2, job: job.job, attempt: job.attempt, claim: job.claim, outcome, problem: null });
    return job.job;
  };
  const id = await finish('failed');
  await app.send('POST', '/api/print/answers', { answer: 'print', jobs: [{ id, attempt: 1, state: 'failed' }] });
  await finish('printed');
  expect(await app.db.first('SELECT state, length(picture) AS bytes FROM print_jobs')).toEqual({ state: 'printed', bytes: 0 });
});

it('moves and settles existing jobs even when 500 other labels are waiting', async () => {
  await add(zebra((await daemon(app, 'Home')).id));
  const bin = await app.add({ type: 'bin', name: 'Clips' });
  const { id } = await (await enqueue(2, bin.id)).json() as { id: number };
  await app.db.run("UPDATE print_jobs SET state = 'unclear' WHERE id = ?", id);
  const first = await app.send('POST', '/api/print/jobs', labelFor(bin.id, 42));
  const job = (await first.json() as { id: number }).id;
  await queue500More(app, job);
  await app.db.run("UPDATE print_jobs SET state = 'printed' WHERE id = ?", job);
  expect((await enqueue(2, bin.id)).status).toBe(409);
  const { length, picture } = labelFor(bin.id);
  const moved = await app.send('POST', '/api/print/answers', {
    answer: 'print', jobs: [{ id, attempt: 1, state: 'unclear' }], printerId: 1, length, picture,
  });
  expect(moved.status).toBe(200);
  expect(await app.db.first('SELECT state, printer_id, attempt FROM print_jobs WHERE id = ?', id))
    .toEqual({ state: 'waiting', printer_id: 1, attempt: 2 });
});

it('limits setup and keys to admins, with independent last destinations even on the same device', async () => {
  const owner = await daemon(app, 'House');
  const target = await (await add(zebra(owner.id))).json() as PrinterTarget;
  expect(target).toMatchObject({ id: 2, media: '2x1', port: 9100 });
  const bin = await app.add({ type: 'bin', name: 'Crayons', barcode: 'prn-2' });
  expect(await app.scan('prn-2')).toEqual([]);
  const request = randomUUID();
  expect((await enqueue(2, bin.id, request)).status).toBe(201);
  expect((await overview()).lastPrinterId).toBe(2);
  await app.send('POST', '/api/print/jobs', labelFor(bin.id));
  await enqueue(2, bin.id, request);
  expect((await overview()).lastPrinterId).toBe(1);
  await app.db.run("INSERT INTO users (name, created_at, last_printer_id) VALUES ('Other', 1, 2)");
  await app.db.run("INSERT INTO invites (code_hash,created_by,expires_at,accepted_by) VALUES ('fixture',2,1,1)");
  expect(await overview()).toMatchObject({ isAdmin: false, lastPrinterId: 1, daemons: [] });
  expect((await overview()).printers.every((p) => p.serialNumber === null)).toBe(true);
  expect((await add(zebra(owner.id))).status).toBe(403);
  for (const path of ['daemons', 'daemons/pairing', 'daemons/pair']) {
    expect((await app.send('POST', `/api/print/${path}`, {})).status).toBe(403);
  }
  expect((await app.send('DELETE', '/api/print/daemons/1')).status).toBe(403);
  expect((await enqueue(2, bin.id)).status).toBe(201);
  expect((await overview()).lastPrinterId).toBe(2);
});

it('rejects a wrong raster, a non-printer address and tape-only designs on a Zebra', async () => {
  const input = zebra((await daemon(app, 'House')).id);
  for (const address of ['localhost', '10.0.0.1:80', '010.0.0.1', '::1', '10.2.0.256', '0x01020304']) {
    expect((await add({ ...input, address })).status).toBe(400);
  }
  expect((await add(input)).ok).toBe(true);
  expect((await add({ ...input, name: 'Second' })).status).toBe(409);
  const thing = await app.add({ type: 'asset', name: 'Camera' });
  const label = { ...labelFor(thing.id), printerId: 2 };
  for (const data of [label, { ...label, length: 25, picture: picture(300) }, { ...label, pole: true, length: 25, picture: picture() }]) {
    expect((await app.send('POST', '/api/print/jobs', data)).status).toBe(400);
  }
  expect((await overview()).jobs).toHaveLength(0);
});

it('lets two Zebras trade addresses, and names the printer that holds one', async () => {
  const home = await daemon(app, 'House');
  const other = await daemon(app, 'Workshop');
  const blue = { ...zebra(home.id), name: 'Blue', address: '192.0.2.50', serialNumber: 'BLUE01' };
  const green = { ...blue, name: 'Green', address: '192.0.2.51', serialNumber: 'GREEN01' };
  expect((await add(blue)).ok && (await add(green)).ok).toBe(true);
  const refusal = async (input: PrinterInput) => {
    const response = await add(input);
    expect(response.status).toBe(409);
    return (await response.json() as { error: string }).error;
  };
  expect(await refusal({ ...blue, name: 'Red', serialNumber: 'RED01' })).toContain('192.0.2.50 is still listed for Blue');
  expect(await refusal({ ...blue, name: 'Red', address: '192.0.2.52' })).toContain('already listed as Blue');
  await enqueue(2, 'prn-1');
  expect((await add({ ...blue, id: 2, address: green.address })).ok).toBe(true);
  const addresses = async () => (await overview()).printers.slice(1).map(({ name, address }) => [name, address]);
  expect(await addresses()).toEqual([['Blue', '192.0.2.51'], ['Green', '192.0.2.50']]);
  const visit = (id: number, address: string, serialNumber: string) => home.api<{ job: object | null }>('status', {
    id, address, serialNumber, dpi: 203, battery: null, problem: null, take: true,
  });
  expect((await visit(3, '192.0.2.50', 'GREEN01')).job).toBeNull();
  expect((await visit(2, '192.0.2.51', 'BLUE01')).job).not.toBeNull();
  await add({ ...blue, name: 'Shed', daemonId: other.id, address: '192.0.2.60', serialNumber: 'SHED01' });
  expect(await refusal({ ...blue, id: 2, address: '192.0.2.60' })).toContain('still listed for Shed');
  expect(await addresses()).toEqual([['Blue', '192.0.2.51'], ['Green', '192.0.2.50'], ['Shed', '192.0.2.60']]);
});

it('says at the printer that an unclear label holds up its queue', async () => {
  const home = await daemon(app, 'House');
  await add(zebra(home.id));
  const bin = await app.add({ type: 'bin', name: 'Paper' });
  await enqueue(2, bin.id);
  const status = { id: 2, address: '192.0.2.55', serialNumber: 'TESTZEBRA001', dpi: 203, battery: null, problem: null, take: true };
  const { job } = await home.api<{ job: { job: number; attempt: number; claim: string } }>('status', status);
  expect((await overview()).printers[1]?.problem).toBeNull();
  const { job: id, attempt, claim } = job;
  await home.api('result', { id: 2, job: id, attempt, claim, outcome: 'unclear', problem: 'The paper ran out' });
  await home.api('status', { ...status, take: false });
  expect((await overview()).printers[1]?.problem).toBe(`It waits for a decision about ${bin.code}`);
  await app.send('POST', '/api/print/answers', { answer: 'printed', jobs: [{ id, attempt, state: 'unclear' }] });
  expect((await overview()).printers[1]?.problem).toBeNull();
});

it('never claims across daemons, old addresses, mismatched serials, or a revoked session', async () => {
  const home = await daemon(app, 'House');
  const other = await daemon(app, 'Workshop');
  const target = zebra(home.id);
  await add(target);
  expect((await enqueue(2, 'prn-1')).status).toBe(201);
  const status = { id: 2, address: target.address, serialNumber: target.serialNumber, dpi: 203, battery: 86, problem: null, take: true };
  expect(await other.api('poll', {})).toEqual([]);
  expect((await other.send('status', status)).status).toBe(409);
  expect(await home.api('status', { ...status, serialNumber: 'NOTTHISONE' })).toEqual({ job: null });
  expect((await overview()).printers[1]?.problem).toContain('different Zebra');
  const address = '192.0.2.56';
  await setPrinterAddress(app.db, home.id, 2, target.serialNumber!, address);
  expect((await home.send('status', status)).status).toBe(409);
  const offer = () => home.api<{ job: { job: number; attempt: number; claim: string } | null }>('status', { ...status, address });
  const jobs = (await Promise.all([offer(), offer()])).flatMap(({ job }) => job ?? []);
  expect(jobs).toHaveLength(1);
  const { job, attempt, claim } = jobs[0]!;
  const result = { id: 2, job, attempt, claim, outcome: 'printed', problem: null };
  expect((await other.send('result', result)).status).toBe(404);
  await home.api('result', { ...result, claim: randomUUID() });
  expect((await overview()).jobs[0]).toMatchObject({ state: 'printing', printerId: 2, stickerId: 1 });
  await app.send('DELETE', `/api/print/daemons/${home.id}`);
  expect((await home.send('result', result)).status).toBe(401);
  expect((await home.send('poll', {})).status).toBe(401);
});

it('holds stale and uncertain jobs, supports a manual reroute, and ignores a late completion', async () => {
  const home = await daemon(app, 'Home');
  const target = zebra(home.id);
  await add(target);
  const bin = await app.add({ type: 'bin', name: 'Crayons' });
  await enqueue(2, bin.id);
  const status = { id: 2, address: target.address, serialNumber: target.serialNumber, dpi: 203, battery: 86, problem: null, take: true };
  await app.db.run('UPDATE print_jobs SET asked_at = 1');
  expect(await home.api('status', status)).toEqual({ job: null });
  const answer = (attempt: number, state: string, options = {}) =>
    app.send('POST', '/api/print/answers', { answer: 'print', jobs: [{ id: 1, state, attempt }], ...options });
  expect((await answer(1, 'waiting')).ok).toBe(true);
  const result = await home.api<{ job: { claim: string } }>('status', status);
  expect((await answer(2, 'waiting', { printerId: 1 })).status).toBe(409);
  await app.db.run('UPDATE print_jobs SET changed_at = 1');
  await enqueue(2, bin.id);
  expect(await home.api('poll', {})).toMatchObject([{ pending: false }]);
  expect(await home.api('status', status)).toEqual({ job: null });
  expect((await answer(2, 'unclear', { printerId: 1 })).status).toBe(400);
  const { length, picture } = labelFor(bin.id);
  expect((await answer(2, 'unclear', { printerId: 1, length, picture })).ok).toBe(true);
  await home.api('result', { id: 2, job: 1, attempt: 2, claim: result.job.claim, outcome: 'printed', problem: null });
  expect((await overview()).jobs[1]).toMatchObject({ printerId: 1, state: 'waiting', attempt: 3 });
  expect(await app.db.first('SELECT picture FROM print_jobs WHERE id = 1')).toEqual({ picture });
  expect((await overview()).lastPrinterId).toBe(1);
});
